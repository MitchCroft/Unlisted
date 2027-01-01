import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, type Socket, type SocketConstructorOpts } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { FakeClock, FakeTimers, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as App from './app.js';
import { jobAdaptersFor } from './compose.js';
import { loadConfig, type AppConfig } from './config.js';
import { fakeRepositories } from './fake-repositories.test-helper.js';
import type { RunningServer, StopLimits } from './start-server.js';

/** Longer than a test may take, so a stop that waits for the limit fails the test. */
const FAR_AWAY: StopLimits = { requestsMs: 600_000, closeMs: 600_000 };
/** What the connections between two programs on one machine can hold is a few megabytes at most. */
const LARGE = 48 * 1024 * 1024;
const KEPT_OPEN = 'Host: localhost\r\nConnection: keep-alive\r\n';
const get = (path: string): string => `GET ${path} HTTP/1.1\r\n${KEPT_OPEN}\r\n`;
const CUT = {
  level: 'warn',
  message: 'Cut the connections that were still open when the server had to stop',
  fields: { problemCode: 'APP-02' },
};

let folder: string;
let logger: RecordingLogger;
let running: RunningServer | undefined;
let clients: Client[];
/** Lets the routes below go on. */
let release: () => void;
let released: Promise<void>;
/** How many requests have reached one of them. */
let reached: number;
let stream: PassThrough;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-stop-'));
  logger = new RecordingLogger();
  clients = [];
  reached = 0;
  stream = new PassThrough();
  released = new Promise((resolve) => (release = resolve));
});

afterEach(async () => {
  for (const { socket } of clients) socket.destroy();
  release();
  stream.destroy();
  await running?.stop().catch(() => undefined);
  running = undefined;
  await rm(folder, { recursive: true, force: true });
});

/** A connection as a browser or a reverse proxy has it: it stays open until the server closes it. */
class Client {
  readonly socket: Socket;
  readonly closed: Promise<unknown>;
  /** Also of an answer that is too large to keep as text. */
  bytes = 0;
  text = '';
  error: Error | undefined;

  constructor(port: number, options: SocketConstructorOpts = {}) {
    this.socket = connect({ port, host: '127.0.0.1', ...options });
    this.closed = new Promise((resolve) => this.socket.once('close', resolve));
    this.socket.on('error', (error) => (this.error = error));
    this.socket.on('data', (data) => {
      this.bytes += data.length;
      if (this.text.length < 100_000) this.text += data.toString('latin1');
    });
  }

  async has(text: string): Promise<void> {
    while (!this.text.includes(text)) {
      if (this.socket.destroyed) throw new Error(`closed after: ${this.text}`);
      await Promise.race([once(this.socket, 'data'), this.closed]);
    }
  }
}

/** All answers in a text, and only if each of them is there to its end. */
function wholeAnswers(text: string): { status: number; body: string; closes: boolean }[] {
  const answers = [];
  for (let rest = text; rest !== '';) {
    const end = rest.indexOf('\r\n\r\n');
    const head = rest.slice(0, end);
    const length = Number(/^content-length: (\d+)$/im.exec(head)?.[1]);
    const body = rest.slice(end + 4, end + 4 + length);
    if (end < 0 || body.length !== length) throw new Error(`not a whole answer: ${rest}`);
    answers.push({
      status: Number(head.split(' ')[1]),
      body,
      closes: /^connection: close$/im.test(head),
    });
    rest = rest.slice(end + 4 + length);
  }
  return answers;
}

function addRoutes(app: FastifyInstance): void {
  const config = { access: 'public' } as const;
  app.get('/slow/:name', { config }, async (request) => {
    reached += 1;
    await released;
    return (request.params as { name: string }).name;
  });
  app.get('/large', { config }, () => 'x'.repeat(LARGE));
  app.get('/in-parts', { config }, (_request, reply) => {
    stream.write('first');
    return reply.header('content-length', '11').send(stream);
  });
  // Answered before the rest of the request is there, as a file that is too large.
  const schema = { body: { type: 'object', properties: {}, additionalProperties: false } };
  app.post('/early', {
    config,
    schema,
    onRequest: async (_request, reply) => {
      reached += 1;
      await released;
      return reply.code(413).send('too large');
    },
    handler: () => 'never',
  });
  app.post('/early-in-parts', {
    config,
    schema,
    onRequest: (_request, reply, _done) => {
      stream.write('first');
      void reply.code(413).header('content-length', '11').send(stream);
    },
    handler: () => 'never',
  });
}

function config(): AppConfig {
  return {
    ...loadConfig({
      BASE_URL: 'http://localhost:3000',
      DATA_ROOT: folder,
      SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
      DATABASE_URL: 'sqlite::memory:',
    }),
    port: 0,
  };
}

async function start(stopLimits = FAR_AWAY): Promise<(options?: SocketConstructorOpts) => Client> {
  vi.doMock('./app.js', async (original) => {
    const real = await original<typeof App>();
    const buildApp: typeof real.buildApp = (...given) => {
      const app = real.buildApp(...given);
      addRoutes(app);
      return app;
    };
    return { ...real, buildApp };
  });
  vi.resetModules();
  try {
    const { startServer } = await import('./start-server.js');
    running = await startServer(config(), {
      ...jobAdaptersFor(config()),
      clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
      timers: new FakeTimers(),
      logger,
      alwaysLogger: logger,
      ids: new SequentialIdGenerator(),
      appVersion: '0.0.0-test',
      openDatabase: () => Promise.resolve(fakeRepositories(() => Promise.resolve())),
      findJobLimits: () => Promise.resolve({ kind: 'full' }),
      showSetupCode: () => undefined,
      stopLimits,
    });
  } finally {
    vi.doUnmock('./app.js');
  }
  logger.entries.length = 0;
  const port = Number(new URL(running.address).port);
  return (options) => {
    const client = new Client(port, options);
    clients.push(client);
    return client;
  };
}

/** Call it once in a test. */
function stop(): Promise<void> {
  const server = running;
  running = undefined;
  if (server === undefined) throw new Error('no server is running');
  return server.stop();
}

/** Until the server takes no new connection, and so has begun to close the ones it has. */
async function isStopping(open: () => Client): Promise<void> {
  await expect
    .poll(
      async () => {
        const client = open();
        await Promise.race([once(client.socket, 'connect').catch(() => undefined), client.closed]);
        const isRefused = client.error !== undefined;
        client.socket.destroy();
        return isRefused;
      },
      { timeout: 20_000 },
    )
    .toBe(true);
}

describe('[deployment] a stop while the server still answers', { timeout: 30_000 }, () => {
  it('ends right after the last answer, also on a connection that is kept open', async () => {
    const open = await start();
    const client = open();
    client.socket.write(get('/slow/one'));
    await expect.poll(() => reached).toBe(1);
    const stopped = stop();
    await isStopping(open);
    release();
    await client.closed;
    await stopped;
    expect(wholeAnswers(client.text)).toEqual([{ status: 200, body: 'one', closes: true }]);
    expect(client.error).toBeUndefined();
    expect(logger.entries).toEqual([]);
  });

  it('ends right after an answer that had begun before', async () => {
    const open = await start();
    const client = open();
    client.socket.write(get('/in-parts'));
    await client.has('first');
    const stopped = stop();
    await isStopping(open);
    stream.end(' later');
    await client.closed;
    await stopped;
    expect(wholeAnswers(client.text)).toMatchObject([{ status: 200, body: 'first later' }]);
    expect(client.error).toBeUndefined();
    expect(logger.entries).toEqual([]);
  });

  it('sends a large answer to its end, also to somebody who reads it slowly', async () => {
    const open = await start();
    const client = open();
    client.socket.write(get('/large'));
    await client.has('xxx');
    client.socket.pause();
    const stopped = stop();
    await isStopping(open);
    client.socket.resume();
    await client.closed;
    await stopped;
    expect(client.bytes - client.text.indexOf('\r\n\r\n') - 4).toBe(LARGE);
    expect(client.error).toBeUndefined();
    expect(logger.entries).toEqual([]);
  });

  it.each([
    ['a connection that is kept open', true],
    ['a new connection', false],
  ])('answers a request that came over %s just as the stop began', async (_what, isKept) => {
    const open = await start();
    const client = open();
    await once(client.socket, 'connect');
    if (isKept) {
      client.socket.write(get('/healthz'));
      await client.has('"ok"');
      client.text = '';
    }
    client.socket.write(get('/healthz'));
    await stop();
    await client.closed;
    expect(client.error).toBeUndefined();
    // 503 if the server had begun to stop when it read the request, and had done nothing for it.
    expect(wholeAnswers(client.text)).toHaveLength(1);
    expect(logger.entries).toEqual([]);
  });

  it('waits for a request that is only half there on a connection that is kept open', async () => {
    const open = await start();
    const client = open();
    const other = open();
    client.socket.write(get('/healthz'));
    await client.has('"ok"');
    client.text = '';
    client.socket.write('GET /healthz HTTP/1.1\r\nHo');
    // Its answer shows that the server has read the half as well.
    other.socket.write(get('/healthz'));
    await other.has('"ok"');
    const stopped = stop();
    // Idle, so it is closed once the server has looked through all of them.
    await other.closed;
    client.socket.write('st: localhost\r\n\r\n');
    await client.closed;
    await stopped;
    expect(wholeAnswers(client.text)).toMatchObject([{ status: 503, closes: true }]);
    expect(logger.entries).toEqual([]);
  });

  it('sends each answer when several requests came at once over one connection', async () => {
    const open = await start();
    const client = open();
    client.socket.write(get('/slow/one') + get('/slow/two'));
    await expect.poll(() => reached).toBe(2);
    const stopped = stop();
    await isStopping(open);
    release();
    await client.closed;
    await stopped;
    expect(wholeAnswers(client.text)).toMatchObject([
      { body: 'one', closes: false },
      { body: 'two', closes: true },
    ]);
    expect(logger.entries).toEqual([]);
  });

  it.each(['/early', '/early-in-parts'])(
    'lets somebody finish sending and read the answer that came before the end: %s',
    async (path) => {
      const open = await start();
      const client = open();
      client.socket.write(
        `POST ${path} HTTP/1.1\r\n${KEPT_OPEN}Origin: http://localhost:3000\r\nContent-Length: ${String(LARGE)}\r\n`,
      );
      client.socket.write('Content-Type: application/json\r\n\r\n');
      if (path === '/early') await expect.poll(() => reached).toBe(1);
      else await client.has('first');
      const stopped = stop();
      await isStopping(open);
      client.socket.pause();
      release();
      stream.end(' later');
      // Without an error only if the server reads on until all of it is there.
      await new Promise((resolve) => client.socket.write(Buffer.alloc(LARGE), resolve));
      client.socket.resume();
      await client.closed;
      await stopped;
      expect(client.error).toBeUndefined();
      expect(wholeAnswers(client.text)).toMatchObject([{ status: 413 }]);
      expect(logger.entries).toEqual([]);
    },
  );
});

describe('[deployment] a stop that somebody holds up', { timeout: 30_000 }, () => {
  const stopLimits = { requestsMs: 300, closeMs: 20_000 };

  it.each([
    ['does not read a large answer', '/large'],
    ['waits for an answer that never comes', '/slow/one'],
  ])('cuts the connection of whoever %s, and says so', async (_who, path) => {
    const open = await start(stopLimits);
    const client = open();
    client.socket.write(get(path));
    if (path === '/large') await client.has('xxx');
    else await expect.poll(() => reached).toBe(1);
    client.socket.pause();
    await stop();
    expect(logger.entries).toEqual([CUT]);
  });

  it('says nothing about a connection whose answer is out, and that the other side keeps', async () => {
    // Enough for the answer, also on a slow machine.
    const open = await start({ ...stopLimits, requestsMs: 2_000 });
    const client = open({ allowHalfOpen: true });
    client.socket.write(get('/slow/one'));
    await expect.poll(() => reached).toBe(1);
    const stopped = stop();
    await isStopping(open);
    release();
    await stopped;
    await client.has('one');
    expect(wholeAnswers(client.text)).toMatchObject([{ body: 'one' }]);
    expect(logger.entries).toEqual([]);
  });
});
