import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asAccountId, asPersonId, type AccountId } from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import {
  FakeAccessRepository,
  FakeClock,
  FakeUpstreamGateway,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type AppConfig } from './config.js';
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
  for (const server of running) await server.stop();
  await rm(folder, { recursive: true, force: true });
});

function configFor(databaseUrl: string, port = 0): AppConfig {
  return loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: databaseUrl,
    PORT: String(port),
  });
}

function parts(open: ServerParts['openDatabase'] = openDatabase): ServerParts {
  return {
    clock: new FakeClock(NOW),
    logger,
    ids: new SequentialIdGenerator(),
    upstream: new FakeUpstreamGateway(),
    appVersion: '0.0.0-test',
    openDatabase: open,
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
  const { clock, appVersion } = parts();
  const database = await openDatabase({ url, clock, appVersion, logger });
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
  it('gives the database its address, the app version, the clock and the log', async () => {
    let given: unknown;
    const using = parts((options) => {
      given = options;
      return openDatabase(options);
    });
    await start(configFor('sqlite::memory:'), using);
    expect(given).toEqual({
      url: 'sqlite::memory:',
      appVersion: '0.0.0-test',
      clock: using.clock,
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
        Promise.resolve({
          accessRepository: new FakeAccessRepository(),
          close: async () => {
            answers.push(await ask());
          },
        }),
      ),
    );
    address = server.address;
    answers.push(await ask());
    await server.stop();
    expect(answers).toEqual(['200', 'no answer']);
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
          Promise.resolve({
            accessRepository: new FakeAccessRepository(),
            close: () => {
              closed += 1;
              return Promise.reject(new Error('closing failed too'));
            },
          }),
        ),
      );
      expect(error).toMatchObject({ code: 'EADDRINUSE' });
      expect(closed).toBe(1);
    } finally {
      await new Promise((resolve) => other.close(resolve));
    }
  });
});

describe('[deployment] a stop finishes within a fixed time', () => {
  const stopLimits = { requestsMs: 100, closeMs: 100 };

  it.each([
    ['silent', ''],
    ['half-finished', 'POST /healthz HTTP/1.1\r\nHost: localhost\r\nContent-Le'],
  ])('cuts a %s connection, then closes the database', async (_kind, sent) => {
    let closed = false;
    const accessRepository = new FakeAccessRepository();
    const close = (): Promise<void> => {
      closed = true;
      return Promise.resolve();
    };
    const server = await startServer(configFor('sqlite::memory:'), {
      ...parts(() => Promise.resolve({ accessRepository, close })),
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
    const accessRepository = new FakeAccessRepository();
    const close = (): Promise<void> => new Promise(() => undefined);
    const server = await startServer(configFor('sqlite::memory:'), {
      ...parts(() => Promise.resolve({ accessRepository, close })),
      stopLimits,
    });
    const outcome = server.stop().catch((error: unknown) => String(error));
    expect(await finishes(outcome)).toBe(true);
    expect(await outcome).toContain('did not close in time');
  });
});

describe('[deployment] a start that may have to wait', () => {
  it('says so before it opens the database, without the address', async () => {
    let said: string | undefined;
    await start(
      configFor('sqlite::memory:'),
      parts((options) => {
        said = JSON.stringify(logger.entries);
        return openDatabase(options);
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
    expect(error.message).toMatch(/^The database cannot be opened\. Check DATABASE_URL/);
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

  it('finds the code of an error that another one wraps', async () => {
    const cause = Object.assign(new Error('made-up'), { code: '28P01' });
    class QueryError extends Error {}
    const error = await failedStart(
      configFor('sqlite::memory:'),
      parts(() => Promise.reject(new QueryError('made-up', { cause }))),
    );
    expect(error.message).toContain('The database cannot be opened (28P01)');
    expect(everythingSaid(error)).not.toContain('made-up');
  });
});
