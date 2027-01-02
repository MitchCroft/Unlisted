import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Server as HttpServer } from 'node:http';
import { connect, createServer, Server, type AddressInfo, type Socket } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ProblemError,
  Secret,
  asAccountId,
  asPersonId,
  problemCodeOf,
  type AccountId,
} from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import { FakeClock, FakeTimers, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as App from './app.js';
import { jobAdaptersFor, openRepositories } from './compose.js';
import { loadConfig, type AppConfig } from './config.js';
import { fakeRepositories } from './fake-repositories.test-helper.js';
import type { JobLimits } from './job-isolation/find-job-limits.js';
import { startServer, type RunningServer, type ServerParts } from './start-server.js';

/** All data is synthetic. */
const NOW = new Date('2026-12-29T01:02:03Z');
const OWNER = asAccountId('11111111-1111-4111-8111-111111111111');
const STRANGER = asAccountId('22222222-2222-4222-8222-222222222222');
const PERSON = asPersonId('33333333-3333-4333-8333-333333333333');

let folder: string;
let logger: RecordingLogger;
let running: RunningServer[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-server-'));
  logger = new RecordingLogger();
  running = [];
});

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of running) await server.stop();
  await rm(folder, { recursive: true, force: true });
});

/** Port 0 is any free port. Only tests can ask for that: the setting does not take it. */
function configFor(
  databaseUrl: string,
  port = 0,
  listenAddress?: string,
  more: Readonly<Record<string, string>> = {},
): AppConfig {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: databaseUrl,
    LISTEN_ADDRESS: listenAddress,
    ...more,
  });
  return { ...config, port };
}

/** The real folders and the real upstream, which has nothing to do as long as there is no job. */
function parts(open: ServerParts['openDatabase'] = openRepositories): ServerParts {
  return {
    ...jobAdaptersFor(configFor('sqlite::memory:')),
    clock: new FakeClock(NOW),
    timers: new FakeTimers(),
    logger,
    alwaysLogger: logger,
    ids: new SequentialIdGenerator(),
    appVersion: '0.0.0-test',
    openDatabase: open,
    findJobLimits: () => Promise.resolve({ kind: 'full' }),
    showSetupCode: () => undefined,
  };
}

/** Starts a server that the test does not stop itself. */
async function start(config: AppConfig, using = parts()): Promise<RunningServer> {
  const server = await startServer(config, using);
  running.push(server);
  return server;
}

/** The error of a start that must fail. */
async function failedStart(config: AppConfig, using = parts()): Promise<Error> {
  const outcome: unknown = await start(config, using).catch((error: unknown) => error);
  if (!(outcome instanceof Error)) throw new Error('expected the server not to start');
  return outcome;
}

/** Everything that printing the error could show, and everything that was logged. */
function everythingSaid(error: Error): string {
  return [
    error.message,
    error.stack,
    JSON.stringify(error),
    String(error.cause),
    JSON.stringify(logger.entries),
  ].join('\n');
}

async function finishes(work: Promise<unknown>): Promise<boolean> {
  const late = new Promise<boolean>((resolve) => setTimeout(resolve, 2_000, false));
  return Promise.race([work.then(() => true), late]);
}

async function storePerson(url: string, ownerAccountId: AccountId): Promise<void> {
  const { clock, timers, appVersion } = parts();
  const database = await openDatabase({ url, clock, timers, appVersion, logger });
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  const { db, schema } = database;
  db.insert(schema.account)
    .values(
      [OWNER, STRANGER].map((id) => ({
        id,
        displayName: 'Test account',
        email: `${id}@example.org`,
        role: 'user' as const,
        status: 'active',
        createdAt: NOW,
        updatedAt: NOW,
      })),
    )
    .run();
  db.insert(schema.person)
    .values({
      id: PERSON,
      ownerAccountId,
      displayName: 'Test person',
      reviewMode: 'every_batch',
      status: 'active',
    })
    .run();
  await database.close();
}

describe('[isolation-rule-2] the server decides access from the stored data', () => {
  it('allows the owner in the database and refuses another account', async () => {
    const url = `sqlite:${join(folder, 'unlisted.db')}`;
    await storePerson(url, OWNER);

    const { container } = await start(configFor(url));

    const ask = (accountId: AccountId) =>
      container.access.authorise({ accountId, role: 'user' }, PERSON, 'view');
    expect(await ask(OWNER)).toMatchObject({ allowed: true });
    expect(await ask(STRANGER)).toMatchObject({ allowed: false });
  });
});

describe('[deployment] the server and its database', () => {
  it('gives the database its address, the app version, the clock, the timers and the log', async () => {
    let given: unknown;
    const using = parts((options) => {
      given = options;
      return openRepositories(options);
    });
    await start(configFor('sqlite::memory:'), using);
    expect(given).toEqual({
      url: 'sqlite::memory:',
      appVersion: '0.0.0-test',
      clock: using.clock,
      timers: using.timers,
      logger,
    });
  });

  it('stops answering before it closes the database', async () => {
    const answers: string[] = [];
    let address = '';
    const ask = () =>
      fetch(`${address}/healthz`).then(
        (response) => String(response.status),
        () => 'no answer',
      );
    const server = await startServer(
      configFor('sqlite::memory:'),
      parts(() =>
        Promise.resolve(
          fakeRepositories(async () => {
            answers.push(await ask());
          }),
        ),
      ),
    );
    address = server.address;
    answers.push(await ask());
    await server.stop();
    expect(answers).toEqual(['200', 'no answer']);
  });

  it('[oidc-sign-out] forgets what it has for signing out at the service before it closes the database', async () => {
    const steps: string[] = [];
    const service = {
      OIDC_ISSUER: 'https://id.example.org/',
      OIDC_CLIENT_ID: 'unlisted',
      OIDC_CLIENT_SECRET: 'made-up',
    };
    const close = (): Promise<void> => {
      steps.push('closed');
      return Promise.resolve();
    };
    const server = await startServer(
      configFor('sqlite::memory:', 0, undefined, service),
      parts(() => Promise.resolve(fakeRepositories(close))),
    );
    const { signOutProofs } = server.container;
    if (signOutProofs === undefined) throw new Error('There is no service');
    const stop = signOutProofs.stop.bind(signOutProofs);
    vi.spyOn(signOutProofs, 'stop').mockImplementation(async () => {
      await stop();
      steps.push('forgotten');
    });
    await signOutProofs.keep(new Secret('made-up'), OWNER, new Secret('proof'));
    await server.stop();
    expect(steps).toEqual(['forgotten', 'closed']);
    expect(signOutProofs.size).toBe(0);
  });

  it('leaves the database complete in one file when it stops', async () => {
    const path = join(folder, 'unlisted.db');
    const server = await startServer(configFor(`sqlite:${path}`), parts());
    expect(existsSync(path)).toBe(true);
    await server.stop();
    // SQLite removes this file only when the last connection closes properly.
    expect(existsSync(`${path}-wal`)).toBe(false);
  });

  it('closes the database when the server cannot listen', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '0.0.0.0', resolve));
    const { port } = other.address() as AddressInfo;
    let closed = 0;
    try {
      const error = await failedStart(
        configFor('sqlite::memory:', port),
        parts(() =>
          Promise.resolve(
            fakeRepositories(() => {
              closed += 1;
              return Promise.reject(new Error('closing failed too'));
            }),
          ),
        ),
      );
      expect(error).toMatchObject({ origin: { error: 'Error', code: 'EADDRINUSE' } });
      expect(closed).toBe(1);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});

describe('[isolation-rule-5] the start says what limits the jobs', () => {
  const reason = 'Landlock, which limits files, is not part of this kernel';
  const PAGE = 'The troubleshooting page says more, under';

  /** Starts with a system that has these limits, and gives what the log says about the jobs. */
  async function startOn(
    found: JobLimits,
    jobIsolation: AppConfig['jobIsolation'],
    isContainer = false,
  ): Promise<{ status: number; entry: unknown }> {
    const asked: unknown[] = [];
    const server = await start(
      { ...configFor('sqlite::memory:'), jobIsolation, isContainer },
      {
        ...parts(),
        findJobLimits: ({ jobIsolation, jobPython }) => {
          asked.push({ jobIsolation, jobPython });
          return Promise.resolve(found);
        },
      },
    );
    // With the same Python as for the jobs, or the answer says nothing about them.
    expect(asked).toEqual([{ jobIsolation, jobPython: '/usr/bin/python3' }]);
    expect(logger.entries.map(({ message }) => message)).toEqual([
      expect.stringContaining('Opening the database'),
      expect.stringMatching(/^(Jobs|No job|The check of the limits for jobs) /),
      'Unlisted server started',
    ]);
    const { status } = await fetch(`${server.address}/healthz`);
    return { status, entry: logger.entries[1] };
  }

  it('answers only once the log has said it', async () => {
    let found: (limits: JobLimits) => void = () => undefined;
    let isAsked = false;
    const findJobLimits = () => {
      isAsked = true;
      return new Promise<JobLimits>((resolve) => (found = resolve));
    };
    let hasStarted = false;
    const starting = start(configFor('sqlite::memory:'), { ...parts(), findJobLimits }).then(() => {
      hasStarted = true;
    });
    await vi.waitFor(() => {
      expect(isAsked).toBe(true);
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(hasStarted).toBe(false);
    expect(logger.entries).toHaveLength(1);
    found({ kind: 'none', reason });
    await starting;
    expect(logger.entries).toHaveLength(3);
  });

  it('starts all the same without any, and says what is missing and where to read on', async () => {
    expect(await startOn({ kind: 'none', reason }, 'required')).toEqual({
      status: 200,
      entry: {
        level: 'error',
        message: expect.stringMatching(/^No job can start, .*under JOB-01$/) as unknown,
        fields: { reason, problemCode: 'JOB-01' },
      },
    });
  });

  it('starts all the same when the check fails', async () => {
    const failed = { kind: 'check-failed', reason: 'Python could not be started' } as const;
    expect(await startOn(failed, 'required')).toMatchObject({
      status: 200,
      entry: { level: 'error', fields: { reason: failed.reason, problemCode: 'JOB-02' } },
    });
  });

  it('warns at every start with weaker protection', async () => {
    const found = { kind: 'weaker', reason, isKeyOpen: true } as const;
    for (const _start of ['the first', 'the second']) {
      logger.entries.length = 0;
      expect(await startOn(found, 'weaker')).toEqual({
        status: 200,
        entry: {
          level: 'warn',
          message: expect.stringMatching(
            /^Jobs run with weaker protection, .*It can also read SECRET_KEY.*under JOB-03$/,
          ) as unknown,
          fields: { reason, problemCode: 'JOB-03' },
        },
      });
    }
  });

  it('does not start in the container when a job could read the key, and leaves nothing open', async () => {
    let closed = 0;
    const error = await failedStart(
      { ...configFor('sqlite::memory:'), jobIsolation: 'weaker', isContainer: true },
      {
        ...parts(() =>
          Promise.resolve(
            fakeRepositories(() => {
              closed += 1;
              return Promise.resolve();
            }),
          ),
        ),
        findJobLimits: () => Promise.resolve({ kind: 'weaker', reason, isKeyOpen: true }),
      },
    );
    expect(error).toMatchObject({ problemCode: 'START-31' });
    expect(closed).toBe(1);
  });

  it('starts in the container with weaker protection when the key is out of reach', async () => {
    const found = { kind: 'weaker', reason, isKeyOpen: false } as const;
    expect(await startOn(found, 'weaker', true)).toMatchObject({
      status: 200,
      entry: { level: 'warn', fields: { problemCode: 'JOB-03' } },
    });
  });

  it('says that the limits on ports are missing, with the page to read', async () => {
    const { entry } = await startOn({ kind: 'no-port-limits' }, 'required');
    expect(entry).toMatchObject({ level: 'info', fields: { problemCode: 'JOB-04' } });
    expect(entry).toHaveProperty('message', expect.stringContaining(`${PAGE} JOB-04`));
  });

  it('names no page when there is nothing to do', async () => {
    const { entry } = await startOn({ kind: 'full' }, 'required');
    expect(entry).toMatchObject({ level: 'info', fields: {} });
    expect(entry).toHaveProperty('message', expect.not.stringContaining(PAGE));
  });
});

describe('[network-exposure] the server listens where LISTEN_ADDRESS says', () => {
  const answers = (host: string, server: RunningServer): Promise<unknown> =>
    fetch(`http://${host}:${new URL(server.address).port}/healthz`).then(
      (response) => response.status,
      (error: unknown) => ((error as Error).cause as NodeJS.ErrnoException).code,
    );

  // On Linux every address that starts with 127 is this machine, so one can stand for another
  // interface. Elsewhere only 127.0.0.1 is.
  it.skipIf(process.platform !== 'linux')('on that address and on no other', async () => {
    const one = await start(configFor('sqlite::memory:', 0, '127.0.0.1'));
    expect(await answers('127.0.0.1', one)).toBe(200);
    expect(await answers('127.0.0.2', one)).toBe('ECONNREFUSED');

    const every = await start(configFor('sqlite::memory:'));
    expect(await answers('127.0.0.1', every)).toBe(200);
    expect(await answers('127.0.0.2', every)).toBe(200);
  });

  const hasIpv6 = Object.values(networkInterfaces())
    .flat()
    .some((found) => found?.address === '::1');

  it.skipIf(!hasIpv6)('also on an IPv6 address', async () => {
    const one = await start(configFor('sqlite::memory:', 0, '::1'));
    expect(await answers('[::1]', one)).toBe(200);
    expect(await answers('127.0.0.1', one)).toBe('ECONNREFUSED');

    const every = await start(configFor('sqlite::memory:', 0, '::'));
    expect(await answers('[::1]', every)).toBe(200);
    expect(await answers('127.0.0.1', every)).toBe(200);
  });

  it.each([
    [undefined, 'every interface'],
    ['0.0.0.0', 'every interface'],
    ['127.0.0.1', 'this machine only'],
  ])('and says so without the address when it is %s', async (address, listensOn) => {
    await start(configFor('sqlite::memory:', 0, address));
    expect(logger.entries.at(-1)).toEqual({
      level: 'info',
      message: 'Unlisted server started',
      fields: { port: 0, listensOn },
    });
  });

  it.each([
    ['192.0.2.10', 'the interface in LISTEN_ADDRESS'],
    ['2001:db8::10', 'the interface in LISTEN_ADDRESS'],
    ['fe80::10%eth0', 'the interface in LISTEN_ADDRESS'],
    ['::ffff:192.0.2.10', 'the interface in LISTEN_ADDRESS'],
    ['::', 'every interface'],
    ['0:0:0:0:0:0:0:0', 'every interface'],
    ['::ffff:0.0.0.0', 'every interface'],
    ['127.0.0.2', 'this machine only'],
    ['::1', 'this machine only'],
    ['::ffff:127.0.0.1', 'this machine only'],
  ])('and says the same for %s, which not every machine has', async (address, listensOn) => {
    // Listens on this machine instead, so that the start succeeds.
    const listen = Reflect.get(Server.prototype, 'listen') as (options: object) => Server;
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, options) {
      expect(options).toMatchObject({ host: address });
      return listen.call(this, { port: 0, host: '127.0.0.1' });
    });
    await start(configFor('sqlite::memory:', 0, address));
    expect(logger.entries.at(-1)?.fields).toEqual({ port: 0, listensOn });
    expect(logger.contains(address)).toBe(false);
  });
});

describe('[deployment] a server that cannot listen says what to check', () => {
  /** What the system answers. Its own error repeats the address. */
  function refuseToListen(code: string): void {
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
      const error = new Error(`listen ${code}: made-up text 192.0.2.10:3000`);
      const details = { code, syscall: 'listen', address: '192.0.2.10', port: 3000 };
      process.nextTick(() => this.emit('error', Object.assign(error, details)));
      return this;
    });
  }

  const ADDRESS =
    'The server cannot listen on the address in LISTEN_ADDRESS (CODE), because this machine does ' +
    'not have it. Inside a container, use an address of the container, or 0.0.0.0 for all of them';

  it.each([
    [
      'EADDRINUSE',
      'The server cannot listen on the port in PORT (EADDRINUSE), because another program uses ' +
        'it. Stop that program, or choose another port',
      'START-11',
    ],
    [
      'EACCES',
      'The server is not allowed to listen on the port in PORT (EACCES). Ports below 1024 often ' +
        'need special rights: choose a higher one, such as 3000',
      'START-12',
    ],
    ['EADDRNOTAVAIL', ADDRESS.replace('CODE', 'EADDRNOTAVAIL'), 'START-13'],
    // IPv6 is turned off.
    ['EAFNOSUPPORT', ADDRESS.replace('CODE', 'EAFNOSUPPORT'), 'START-13'],
    // An address that starts with fe80, without the name of its interface.
    ['EINVAL', 'The server cannot listen (EINVAL). Check LISTEN_ADDRESS and PORT', 'START-14'],
    ['EMFILE', 'The server cannot listen (EMFILE). Check LISTEN_ADDRESS and PORT', 'START-14'],
    ['made-up code', 'The server cannot listen. Check LISTEN_ADDRESS and PORT', 'START-14'],
  ])('for %s, without the address', async (code, message, problemCode) => {
    refuseToListen(code);
    const error = await failedStart(configFor('sqlite::memory:', 3000, '192.0.2.10'));
    expect(error.message).toBe(message);
    expect(error).toMatchObject({ problemCode });
    // What the log knows about the system's own error.
    expect(error).toHaveProperty(
      'origin',
      code === 'made-up code' ? { error: 'Error' } : { error: 'Error', code },
    );
    expect(everythingSaid(error)).not.toMatch(/made-up|192\.0\.2/);
    expect(logger.entries.map((entry) => entry.message)).not.toContain('Unlisted server started');
  });

  it('for a port that another program really uses', async () => {
    const other = createServer();
    await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
    const { port } = other.address() as AddressInfo;
    try {
      const error = await failedStart(configFor('sqlite::memory:', port, '127.0.0.1'));
      expect(error.message).toContain('port in PORT (EADDRINUSE)');
      expect(everythingSaid(error)).not.toMatch(new RegExp(`127\\.0|${String(port)}`));
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });

  it('for an address that this machine really does not have', async () => {
    const error = await failedStart(configFor('sqlite::memory:', 0, '203.0.113.77'));
    expect(error.message).toContain('address in LISTEN_ADDRESS (EADDRNOTAVAIL)');
    expect(everythingSaid(error)).not.toContain('203.0');
  });

  it('but does not blame the settings for a problem that has nothing to do with them', async () => {
    const other = new Error('another problem');
    vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server) {
      process.nextTick(() => this.emit('error', other));
      return this;
    });
    expect(await failedStart(configFor('sqlite::memory:'))).toBe(other);
    expect(other).not.toHaveProperty('problemCode');
  });
});

describe('[deployment] a stop finishes within a fixed time', () => {
  const stopLimits = { requestsMs: 100, closeMs: 100 };

  it.each([
    ['silent', ''],
    ['half-finished', 'POST /healthz HTTP/1.1\r\nHost: localhost\r\nContent-Le'],
  ])('cuts a %s connection, then closes the database', async (_kind, sent) => {
    let closed = false;
    const close = (): Promise<void> => {
      closed = true;
      return Promise.resolve();
    };
    const server = await startServer(configFor('sqlite::memory:'), {
      ...withDatabase(close),
      stopLimits,
    });
    const socket = connect(Number(new URL(server.address).port), '127.0.0.1');
    socket.on('error', () => undefined);
    const ended = new Promise((resolve) => socket.once('close', resolve));
    await new Promise<void>((resolve) => socket.once('connect', resolve));
    socket.write(sent);
    // An answer on a second connection shows that the server has accepted the first one.
    await fetch(`${server.address}/healthz`);

    try {
      expect(await finishes(server.stop())).toBe(true);
      expect(closed).toBe(true);
      await ended;
    } finally {
      socket.destroy();
    }
  });

  it('gives up on a database that does not close, and says so', async () => {
    const close = (): Promise<void> => new Promise(() => undefined);
    const server = await startServer(configFor('sqlite::memory:'), {
      ...withDatabase(close),
      stopLimits,
    });
    const outcome = server.stop().catch((error: unknown) => error);
    expect(await finishes(outcome)).toBe(true);
    expect(await outcome).toMatchObject({
      message: 'The database did not close in time',
      problemCode: 'APP-02',
    });
  });
});

/** A server with a database that closes in this way. */
function withDatabase(close: () => Promise<void>): ServerParts {
  return parts(() => Promise.resolve(fakeRepositories(close)));
}

describe('[logging] a server that does not end cleanly', () => {
  const MARKER = 'made-up-marker';
  const stopLimits = { requestsMs: 100, closeMs: 100 };
  const broken = (code: string): Error =>
    Object.assign(new RangeError(MARKER, { cause: new Error(MARKER) }), { code, path: MARKER });
  const failsToClose = (): Promise<void> => Promise.reject(broken('EMADEUP'));

  async function failedStop(server: RunningServer): Promise<Error> {
    const outcome: unknown = await server.stop().catch((error: unknown) => error);
    if (!(outcome instanceof Error)) throw new Error('expected the stop to fail');
    return outcome;
  }

  it('says which part did not close, and the kind of error, when the database fails', async () => {
    const server = await startServer(configFor('sqlite::memory:'), withDatabase(failsToClose));
    const error = await failedStop(server);
    expect(error).toMatchObject({
      message: 'The database could not be closed',
      problemCode: 'APP-02',
      origin: { error: 'RangeError', code: 'EMADEUP' },
    });
    expect(everythingSaid(error)).not.toContain(MARKER);
  });

  it('says so when the server fails to close, and closes the database all the same', async () => {
    let closed = false;
    const close = (): Promise<void> => {
      closed = true;
      return Promise.resolve();
    };
    const server = await startWithFailingHook(broken('EMADEUP'), withDatabase(close));
    const error = await failedStop(server);
    expect(error).toMatchObject({
      message: 'The server could not finish its requests and close',
      problemCode: 'APP-02',
      origin: { error: 'RangeError', code: 'EMADEUP' },
    });
    expect(closed).toBe(true);
    expect(everythingSaid(error)).not.toContain(MARKER);
  });

  it('loses neither of the two when both fail', async () => {
    const server = await startWithFailingHook(broken('EOTHER'), withDatabase(failsToClose));
    logger.entries.length = 0;
    const error = await failedStop(server);
    expect(error).toMatchObject({ origin: { code: 'EOTHER' } });
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'Could not close the database when the server stopped',
        fields: {
          error: 'RangeError',
          code: 'EMADEUP',
          reason: 'The database could not be closed',
          problemCode: 'APP-02',
        },
      },
    ]);
    expect(everythingSaid(error)).not.toContain(MARKER);
  });

  const cut = 'Cut the connections that were still open when the server had to stop';
  const stillOpen = 'The server did not close in time, although its connections were cut';
  it.each([
    ['only once when that was enough', true, [cut]],
    ['and again when the server is still open', false, [cut, stillOpen]],
  ])('warns about connections that it had to cut, %s', async (_when, isEnough, messages) => {
    const cutAll = vi.spyOn(HttpServer.prototype, 'closeAllConnections');
    if (!isEnough) cutAll.mockReturnValue(undefined);
    const server = await startServer(configFor('sqlite::memory:'), {
      ...withDatabase(() => Promise.resolve()),
      stopLimits,
    });
    const socket = connect(Number(new URL(server.address).port), '127.0.0.1');
    socket.on('error', () => undefined);
    try {
      await new Promise<void>((resolve) => socket.once('connect', resolve));
      socket.write('POST /healthz HTTP/1.1\r\nHost: localhost\r\nContent-Le');
      await fetch(`${server.address}/healthz`);
      logger.entries.length = 0;
      expect(await finishes(server.stop())).toBe(true);
      expect(logger.entries).toEqual(
        messages.map((message) => ({
          level: 'warn',
          message,
          fields: { problemCode: 'APP-02' },
        })),
      );
    } finally {
      socket.destroy();
    }
  });

  it('gives the kind of error when a failed start cannot close the database either', async () => {
    const taken = await start(configFor('sqlite::memory:'));
    const port = Number(new URL(taken.address).port);
    logger.entries.length = 0;
    const error = await failedStart(configFor('sqlite::memory:', port), withDatabase(failsToClose));
    expect(error).toMatchObject({ problemCode: 'START-11' });
    expect(logger.entries.filter(({ level }) => level !== 'info')).toEqual([
      {
        level: 'warn',
        message: 'Could not close the database after a failed start',
        fields: { error: 'RangeError', code: 'EMADEUP', problemCode: 'APP-02' },
      },
    ]);
    expect(everythingSaid(error)).not.toContain(MARKER);
  });
});

/** A server with a hook of the web framework that fails with this error when the server stops. */
async function startWithFailingHook(error: Error, using: ServerParts): Promise<RunningServer> {
  vi.doMock('./app.js', async (original) => {
    const real = await original<typeof App>();
    const buildApp: typeof real.buildApp = (container) => {
      const app = real.buildApp(container);
      app.addHook('onClose', () => Promise.reject(error));
      return app;
    };
    return { ...real, buildApp };
  });
  vi.resetModules();
  try {
    const { startServer: startOther } = await import('./start-server.js');
    return await startOther(configFor('sqlite::memory:'), using);
  } finally {
    vi.doUnmock('./app.js');
  }
}

describe('[deployment] a start that may have to wait', () => {
  it('says so before it opens the database, without the address', async () => {
    let said: string | undefined;
    await start(
      configFor('sqlite::memory:'),
      parts((options) => {
        said = JSON.stringify(logger.entries);
        return openRepositories(options);
      }),
    );
    expect(said).toContain('Opening the database');
    expect(said).not.toContain('memory');
  });
});

describe('[deployment] a database that cannot be opened stops the start', () => {
  it('names the system error, but not the path, when SQLite cannot use the file', async () => {
    const error = await failedStart(configFor(`sqlite:${folder}`));
    expect(error.message).toMatch(/^The database cannot be opened \(EISDIR\).*DATABASE_URL/);
    expect(everythingSaid(error)).not.toContain(folder);
  });

  it('says so when the file is not a database', async () => {
    const path = join(folder, 'letter.txt');
    await writeFile(path, 'This is not a database. '.repeat(100));
    const error = await failedStart(configFor(`sqlite:${path}`));
    expect(error.message).toContain('The database cannot be opened (SQLITE_NOTADB)');
    expect(everythingSaid(error)).not.toContain(folder);
  });

  it('names the system error, but no part of the address, when Postgres does not answer', async () => {
    const error = await failedStart(
      configFor('postgres://made-up-user:made-up-password@127.0.0.1:1/made-up-name'),
    );
    expect(error.message).toContain('The database cannot be opened (ECONNREFUSED)');
    expect(everythingSaid(error)).not.toMatch(/made-up|127\.0\.0\.1/);
  });

  it('repeats what the database layer itself says is wrong', async () => {
    const error = await failedStart(configFor('mysql://made-up-password@db.example.org/x'));
    expect(error.message).toBe(
      'The database cannot be opened: DATABASE_URL must be sqlite:<path> or postgres://<host>/<database>',
    );
    expect(everythingSaid(error)).not.toMatch(/made-up|example\.org/);
  });

  it.each([
    ['a path', new Error('The backup /srv/made-up/backups/x.db already exists')],
    ['a Windows path', new Error('The backup C:\\made-up\\x.db already exists')],
    ['the address', new Error('Cannot use sqlite:made-up.db')],
    ['a value in a query', new (class QueryError extends Error {})('Failed query: made-up')],
    // It could be of a library, however much it looks like the app's own.
    ['words that nobody marked as the app’s own', new Error('This database is made-up')],
  ])('does not repeat a message that holds %s', async (_what, thrown) => {
    const error = await failedStart(
      configFor('sqlite:made-up.db'),
      parts(() => Promise.reject(thrown)),
    );
    expect(error.message).toMatch(/^The database cannot be opened\. Check DATABASE_URL/);
    expect(everythingSaid(error)).not.toContain('made-up');
  });

  it('does not repeat a mistyped option of the address', async () => {
    const error = await failedStart(
      configFor('postgres://user@127.0.0.1:1/x?sslnegotiation=made-up'),
    );
    expect(error.message).toMatch(/^The database cannot be opened: DATABASE_URL begins as it/);
    expect(everythingSaid(error)).not.toContain('made-up');
  });

  it('does not repeat a code that is not just a code', async () => {
    const thrown = Object.assign(new Error('made-up'), { code: 'made-up value' });
    const error = await failedStart(
      configFor('sqlite::memory:'),
      parts(() => Promise.reject(thrown)),
    );
    expect(everythingSaid(error)).not.toContain('made-up');
  });
});

describe('[logging] a start that fails on an error that is not the app’s own', () => {
  it.each([
    ['a system', Object.assign(new Error('made-up'), { code: 'EACCES' }), 'Error', 'EACCES'],
    ['a mistake in the code', new TypeError('made-up'), 'TypeError', undefined],
    ['something that is no error', 'made-up' as unknown as Error, 'string', undefined],
  ])('keeps the class and the code of an error of %s', async (_what, thrown, error, code) => {
    const failure = await failedStart(
      configFor('sqlite::memory:'),
      parts(() => Promise.reject(thrown)),
    );
    expect(failure).toHaveProperty('origin', code === undefined ? { error } : { error, code });
    expect(everythingSaid(failure)).not.toContain('made-up');
  });

  it('finds the code of an error that another one wraps', async () => {
    const cause = Object.assign(new Error('made-up'), { code: '28P01' });
    class QueryError extends Error {}
    const error = await failedStart(
      configFor('sqlite::memory:'),
      parts(() => Promise.reject(new QueryError('made-up', { cause }))),
    );
    expect(error.message).toContain('The database cannot be opened (28P01)');
    expect(error).toHaveProperty('origin', { error: 'QueryError', code: '28P01' });
    expect(everythingSaid(error)).not.toContain('made-up');
  });
});

describe('[error-codes] a database that stops the start', () => {
  const codeOf = async (databaseUrl: string, using = parts()) =>
    problemCodeOf(await failedStart(configFor(databaseUrl), using));
  const codeWhenOpeningGives = (thrown: Error) =>
    codeOf(
      'sqlite::memory:',
      parts(() => Promise.reject(thrown)),
    );

  it.each([
    ['a reason of the system', Object.assign(new Error('x'), { code: 'EACCES' })],
    ['words of a library', new Error('made-up words')],
    ['no connection in time', new ProblemError('START-09', 'no connection to Postgres')],
  ])('is one that cannot be opened, for %s', async (_what, thrown) => {
    expect(await codeWhenOpeningGives(thrown)).toBe('START-09');
  });

  it('has the code and the words that the app itself gives the reason, and what is behind it', async () => {
    const origin = { error: 'SqliteError', code: 'SQLITE_BUSY' };
    const error = await failedStart(
      configFor('sqlite::memory:'),
      parts(() => Promise.reject(new ProblemError('START-17', 'Try again', origin))),
    );
    expect(error).toEqual(
      new ProblemError('START-17', 'The database cannot be opened: Try again', origin),
    );
  });

  it.each([
    '',
    'sqlite:',
    'unlisted.db',
    '/data/unlisted.db',
    'mysql://db.example.org/x',
    // A password that is not written for an address, and a port that cannot be one.
    'postgres://app:made/up@db.example.org/x',
    'postgres://app:made#up@db.example.org/x',
    'postgres://app:made@up/word@db.example.org/x',
    'postgres://app@db.example.org:99999/x',
    'postgres://app@db.example.org/x?port=99999',
  ])('has an address in a wrong form: %j', async (databaseUrl) => {
    expect(await codeOf(databaseUrl)).toBe('START-15');
  });

  describe('when Postgres is not what the address says', () => {
    let server: Server;
    let sockets: Socket[];
    /** What to send for each thing that the driver sends. */
    let answers: (Buffer | 'hang up')[];
    let url: string;

    beforeEach(async () => {
      sockets = [];
      server = createServer((socket) => {
        sockets.push(socket);
        const left = answers.values();
        socket.on('error', () => undefined);
        socket.on('data', () => {
          const answer = left.next().value ?? 'hang up';
          if (answer === 'hang up') socket.end();
          else socket.write(answer);
        });
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      url = `postgres://app@127.0.0.1:${String((server.address() as AddressInfo).port)}/x`;
      // The driver would take a password from here.
      vi.stubEnv('PGPASSWORD', undefined);
    });

    afterEach(async () => {
      vi.unstubAllEnvs();
      const closed = new Promise((resolve) => server.close(resolve));
      // The driver leaves some of them open.
      for (const socket of sockets) socket.destroy();
      await closed;
    });

    /** Not a word of the driver: they are the words of a library, which can change or quote things. */
    async function reasonOf(databaseUrl: string): Promise<string> {
      const error = await failedStart(configFor(databaseUrl));
      expect(problemCodeOf(error)).toBe('START-09');
      expect(everythingSaid(error)).not.toMatch(/SASL|SSL|terminated|127\.0\.0\.1/);
      return error.message;
    }
    const NOT_LIKE_POSTGRES =
      'The database cannot be opened: Something answers at the address in DATABASE_URL, but not as ' +
      'Postgres does. Another program may use that port, such as a web server, or Postgres may ' +
      'not be ready yet';
    const NO_PASSWORD =
      'The database cannot be opened: Postgres asks for a password, but DATABASE_URL has none, or ' +
      'an empty one';

    /** Asks for a password (`R`), as step 10 or 11 of SCRAM. */
    const askForPassword = (step: number, text: string): Buffer => {
      const message = Buffer.alloc(9 + text.length);
      message.write('R');
      message.writeInt32BE(8 + text.length, 1);
      message.writeInt32BE(step, 5);
      message.write(text, 9);
      return message;
    };

    it('is one that cannot be opened: something else answers', async () => {
      answers = ['hang up'];
      expect(await reasonOf(url)).toBe(NOT_LIKE_POSTGRES);
    });

    it('is one that cannot be opened: something else answers when asked for TLS', async () => {
      answers = [Buffer.from('HTTP/1.1 400 Bad Request\r\n\r\n')];
      expect(await reasonOf(`${url}?sslmode=verify-full`)).toBe(NOT_LIKE_POSTGRES);
    });

    it('is one that cannot be opened: the server has no TLS', async () => {
      answers = [Buffer.from('N')];
      expect(await reasonOf(`${url}?sslmode=require`)).toBe(
        'The database cannot be opened: DATABASE_URL asks for TLS, but the Postgres server does ' +
          'not offer it',
      );
    });

    // If the server has TLS, the driver would throw where nothing can catch it.
    it.each([
      ['has TLS', 'S'],
      ['has no TLS', 'N'],
    ])('is not asked for TLS with a word that is wrong, when it %s', async (_what, tls) => {
      answers = [Buffer.from(tls)];
      const error = await failedStart(configFor(`${url}?ssl=require`));
      expect(problemCodeOf(error)).toBe('START-15');
      expect(everythingSaid(error)).not.toMatch(/require|127\.0\.0\.1/);
      expect(sockets).toHaveLength(0);
    });

    it.each([
      ['no password', undefined],
      ['an empty password', ''],
    ])('is one that cannot be opened: the address has %s', async (_what, password) => {
      // The address itself cannot tell an empty password from none.
      vi.stubEnv('PGPASSWORD', password);
      answers = [askForPassword(10, 'SCRAM-SHA-256\0\0'), askForPassword(11, 'r=x,s=eA==,i=4096')];
      expect(await reasonOf(url)).toBe(NO_PASSWORD);
    });
  });
});
