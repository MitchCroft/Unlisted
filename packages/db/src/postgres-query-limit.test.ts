import { createServer, type AddressInfo, type Socket } from 'node:net';
import { inspect } from 'node:util';
import { asAccountId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgresQueryError, keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, type PostgresConnection } from './postgres.js';
import * as schema from './schema/postgres.js';
import { seedAccounts } from './test-support.js';

const LIMIT_MS = 200;
const marker = 'marker-7d2e';
const marked = seedAccounts([asAccountId(marker)]);

/** One message of the Postgres protocol. */
function message(type: string, body: Buffer = Buffer.alloc(0)): Buffer {
  const head = Buffer.alloc(5);
  head.write(type);
  head.writeInt32BE(body.length + 4, 1);
  return Buffer.concat([head, body]);
}

const READY = message('Z', Buffer.from('I'));
const DONE = Buffer.concat([message('C', Buffer.from('SELECT 0\0')), READY]);
/** What a request to end a query starts with: its length, and the number that stands for it. */
const CANCEL = Buffer.from([0, 0, 0, 16, 4, 210, 22, 46]);

/** Locks and long migrations need a real server: see `postgres-server.test.ts`. */
describe('[query-limit] a Postgres server that takes queries and never answers', () => {
  const sockets = new Set<Socket>();
  /** What holds one of these gets no answer. */
  let unanswered: readonly string[] = [];
  let connections = 0;
  let queries: string[] = [];
  let cancelled: number[] = [];
  let cancelRequests: Buffer[] = [];
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', (first) => {
      if (first.subarray(0, 8).equals(CANCEL)) {
        cancelRequests.push(first);
        cancelled.push(first.readInt32BE(8));
        socket.end();
        return;
      }
      connections += 1;
      const key = Buffer.alloc(8);
      key.writeInt32BE(connections, 0);
      key.writeInt32BE(-connections, 4);
      socket.write(Buffer.concat([message('R', Buffer.alloc(4)), message('K', key), READY]));
      socket.on('data', (data) => {
        const text = data.toString('latin1');
        if (text.startsWith('X')) return;
        queries.push(text);
        if (!unanswered.some((part) => text.includes(part))) socket.write(DONE);
      });
    });
  });
  let logger = new RecordingLogger();
  let url = '';

  beforeEach(async () => {
    unanswered = [];
    connections = 0;
    queries = [];
    cancelled = [];
    cancelRequests = [];
    logger = new RecordingLogger();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    url = `postgres://made-up-user:made-up-password@127.0.0.1:${String(port)}/made-up-name`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    const stopped = new Promise((resolve) => server.close(resolve));
    for (const socket of sockets) socket.destroy();
    await stopped;
  });

  async function withConnection(
    run: (one: PostgresConnection) => Promise<void>,
    queryLimitMs: number | undefined = LIMIT_MS,
  ): Promise<void> {
    const connection = connectPostgres(url, logger, undefined, queryLimitMs);
    keepValuesOutOfErrors(connection.db);
    try {
      await run(connection);
    } finally {
      for (const socket of sockets) socket.destroy();
      await connection.close();
    }
    expect(inspect(logger.entries, { depth: null })).not.toMatch(/made-up|127\.0\.0\.1|marker/);
  }

  async function failureOf(work: PromiseLike<unknown>): Promise<PostgresQueryError> {
    const error: unknown = await Promise.resolve(work).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    const printed = inspect(error, { depth: null, showHidden: true });
    expect(printed).not.toMatch(/made-up|127\.0\.0\.1|marker/);
    if (!(error instanceof PostgresQueryError)) throw new Error(`not a clean error: ${printed}`);
    return error;
  }

  const entry = (query: string, limitMs = LIMIT_MS): unknown => ({
    level: 'warn',
    message: expect.stringContaining('did not answer a query in time') as string,
    fields: { query, limitMs },
  });

  it('fails the query, says that a change may have been saved, and leaves one entry', async () => {
    unanswered = ['insert into'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(db.insert(schema.account).values(marked));
      expect(error.message).toContain(
        'No clear answer from Postgres (no answer within 0.2 seconds), so any changes may or may ' +
          'not have been saved: insert into "account"',
      );
      expect(error).toMatchObject({ code: undefined, outcomeUnknown: true });
      await expect.poll(() => sockets.size).toBe(0);
      expect(logger.entries).toEqual([entry('insert into "account"')]);
    });
  });

  it('answers the next query, also after more lost answers than there are connections', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ db }) => {
      const work = Array.from({ length: 12 }, (_, index) =>
        index % 2 === 0 ? db.execute('lost') : db.transaction((own) => own.execute('lost')),
      );
      const errors = await Promise.all(work.map(failureOf));
      expect(errors).toHaveLength(12);
      await db.execute('select 1');
      expect(connections).toBe(13);
    });
  });

  it('gives up a transaction after one limit, not after another one for its rollback', async () => {
    unanswered = ['lost', 'rollback'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(
        db.transaction((outer) => outer.transaction((inner) => inner.execute('lost'))),
      );
      expect(error).toMatchObject({ query: 'lost', outcomeUnknown: false });
      expect(error.message).toContain('Postgres query failed (no answer within 0.2 seconds)');
      expect(queries.join()).not.toContain('rollback');
      expect(logger.entries).toEqual([entry('lost')]);
    });
  });

  it('does not say what happened to a commit without an answer', async () => {
    unanswered = ['commit'];
    await withConnection(async ({ db }) => {
      const error = await failureOf(db.transaction((own) => own.execute('select 1')));
      expect(error).toMatchObject({ query: 'commit', outcomeUnknown: true });
    });
  });

  it('asks the server to end the query, because it would go on without the app', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ db }) => {
      await db.execute('select 1');
      await failureOf(db.execute('lost'));
      await expect.poll(() => cancelRequests).toHaveLength(1);
      const key = Buffer.alloc(8);
      key.writeInt32BE(1, 0);
      key.writeInt32BE(-1, 4);
      expect(cancelRequests).toEqual([Buffer.concat([CANCEL, key])]);
    });
  });

  it('logs the same kind of query once until it is answered again, and another kind too', async () => {
    unanswered = ['insert into', 'delete from'];
    await withConnection(async ({ db }) => {
      const insert = (): PromiseLike<unknown> => db.insert(schema.account).values(marked);
      await failureOf(insert());
      // An answer to something else says nothing about it.
      await db.execute('select 1');
      await failureOf(insert());
      await failureOf(db.delete(schema.account));
      const both = [entry('insert into "account"'), entry('delete from "account"')];
      expect(logger.entries).toEqual(both);
      unanswered = [];
      await insert();
      unanswered = ['insert into'];
      await failureOf(insert());
      expect(logger.entries).toEqual([...both, entry('insert into "account"')]);
    });
  });

  it('counts the time of each query, not of a transaction or of its connection', async () => {
    await withConnection(async ({ db }) => {
      await db.transaction(async (own) => {
        for (let step = 0; step < 4; step += 1) {
          await own.execute('select 1');
          await new Promise((resolve) => setTimeout(resolve, LIMIT_MS / 2));
        }
        await new Promise((resolve) => setTimeout(resolve, 1.5 * LIMIT_MS));
        await own.execute('select 1');
      });
      expect(connections).toBe(1);
      expect(logger.entries).toEqual([]);
    });
  });

  it('has no limit for the work of a start', async () => {
    unanswered = ['lost'];
    await withConnection(async ({ exclusively }) => {
      let isOver = false;
      const work = exclusively(({ db }) => db.transaction((own) => own.execute('lost')));
      const over = work.catch(() => {
        isOver = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 3 * LIMIT_MS));
      expect(isOver).toBe(false);
      for (const socket of sockets) socket.destroy();
      await over;
      expect(cancelled).toEqual([]);
    });
  });

  it('gives up after 60 seconds in the app', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    unanswered = ['lost'];
    const connection = connectPostgres(url, logger);
    keepValuesOutOfErrors(connection.db);
    let isOver = false;
    const failure = failureOf(connection.db.execute('lost')).finally(() => {
      isOver = true;
    });
    await vi.waitUntil(() => queries.length > 0);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(isOver).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await failure).message).toContain('no answer within 60 seconds');
    expect(logger.entries).toEqual([entry('lost', 60_000)]);
    await connection.close();
  });
});
