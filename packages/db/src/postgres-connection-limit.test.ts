import { createServer, Socket, type AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { asAccountId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from './open-database.js';
import { PostgresQueryError, keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, preparePostgres, type PostgresConnection } from './postgres.js';
import * as schema from './schema/postgres.js';
import { APP, seedAccounts } from './test-support.js';

/** What a server that lets the user in sends first. More has to follow before it takes a query. */
const LOGGED_IN = Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 0]);

const LIMIT_MS = 200;

/** Full pools, long queries and long migrations need a real server: see `postgres-server.test.ts`. */
describe('[connection-limit] a Postgres server that accepts a connection and never answers', () => {
  const sockets = new Set<Socket>();
  let firstAnswer: Buffer | undefined;
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.once('data', () => {
      if (firstAnswer !== undefined) socket.write(firstAnswer);
    });
  });
  let url = '';

  beforeEach(async () => {
    firstAnswer = undefined;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `postgres://made-up-user:made-up-password@127.0.0.1:${String(port)}/made-up-name`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    const stopped = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await stopped;
  });

  /** Also checks that nothing the error holds shows the address, the login or a value. */
  async function failureOf(work: PromiseLike<unknown>): Promise<Error> {
    const error: unknown = await Promise.resolve(work).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    if (!(error instanceof Error)) throw new Error('expected a failure');
    expect(inspect(error, { depth: null, showHidden: true })).not.toMatch(/made-up|127\.0\.0\.1/);
    return error;
  }

  async function withConnection(run: (one: PostgresConnection) => Promise<void>): Promise<void> {
    const connection = connectPostgres(url, new RecordingLogger(), LIMIT_MS);
    try {
      await run(connection);
    } finally {
      for (const socket of sockets) socket.destroy();
      await connection.close();
    }
  }

  it.each([
    ['at all', undefined],
    ['after the login', LOGGED_IN],
  ])('fails the start when nothing comes %s', async (_when, answer) => {
    firstAnswer = answer;
    await withConnection(async (connection) => {
      const error = await failureOf(preparePostgres(connection, APP));
      expect(error.message).toBe('no connection to Postgres within 0.2 seconds');
      // The server repeats only errors of this kind to the operator. See `start-server.ts`.
      expect(error.constructor).toBe(Error);
      expect(error).not.toHaveProperty('code');
    });
  });

  it('gives up after 30 seconds when the app opens the database', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let settled = false;
    const failure = failureOf(
      openDatabase({ url, ...APP, logger: new RecordingLogger() }).finally(() => {
        settled = true;
      }),
    );
    await vi.waitUntil(() => sockets.size > 0);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await failure).message).toBe('no connection to Postgres within 30 seconds');
  });

  it('has the system check after 30 quiet seconds whether a connection still works', async () => {
    const keepAlive = vi.spyOn(Socket.prototype, 'setKeepAlive');
    try {
      await withConnection(async (connection) => {
        await failureOf(connection.db.execute('select 1'));
      });
      expect(keepAlive.mock.calls).toEqual([[true, 30_000]]);
    } finally {
      keepAlive.mockRestore();
    }
  });

  it('says that a query and a transaction failed, because neither was sent', async () => {
    await withConnection(async ({ db }) => {
      keepValuesOutOfErrors(db);
      const accounts = seedAccounts([asAccountId('made-up-account')]);
      const query = await failureOf(db.insert(schema.account).values(accounts));
      const transaction = await failureOf(
        db.transaction((own) => own.insert(schema.account).values(accounts)),
      );
      for (const error of [query, transaction]) {
        expect(error).toBeInstanceOf(PostgresQueryError);
        expect(error).toMatchObject({ code: undefined, outcomeUnknown: false });
        expect(error.message).toContain(
          'Postgres query failed (no connection to Postgres within 0.2 seconds)',
        );
      }
      expect(query.message).toContain('insert into "account"');
      expect(transaction).toMatchObject({ query: 'begin' });
    });
  });
});
