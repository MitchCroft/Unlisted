import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { ProblemError } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { openDatabase } from './open-database.js';
import { pgliteSession, refusal, withPoolers } from './pooler-test-support.js';
import { checkSessions } from './postgres-sessions.js';
import { connectPostgres, preparePostgres } from './postgres.js';
import { APP, sharedPostgres, wholeDatabase } from './test-support.js';

const emptyPostgres = sharedPostgres();

const REFUSAL = new ProblemError(
  'START-21',
  'A pooler between Unlisted and Postgres, such as PgBouncer, gives the connections of Unlisted ' +
    'another session of the server after each transaction. Unlisted cannot work with that. Set ' +
    'pool_mode = session for its database, or connect to Postgres directly',
);

/** What the log says when a start could not compare all four connections. */
const tooFew = (opened: number, why: Record<string, unknown>): unknown => ({
  level: 'warn',
  message:
    'A start compares 4 connections to Postgres, to notice a pooler in the wrong mode. It did not ' +
    'get all of them, so it may have waited for them, and may have missed such a pooler. Unlisted ' +
    'uses up to 10 at the same time: check how many Postgres, or a pooler such as PgBouncer, ' +
    'allows for it',
  fields: { problemCode: 'DATABASE-02', opened, ...why },
});

/** What the log says instead of the words of Postgres or of a pooler. */
const noFreePlace = (code: string): string =>
  'Postgres, or a pooler in front of it such as PgBouncer, has no free place for another ' +
  `connection (${code})`;

/** A whole start, with a limit for a connection that is not the usual one. */
async function start(url: string, logger: RecordingLogger, limitMs?: number): Promise<void> {
  const connection = connectPostgres(url, logger, limitMs);
  try {
    await preparePostgres(connection, APP);
  } finally {
    await connection.close();
  }
}

/** With several sessions on a real server: see `postgres-server.test.ts`. */
describe('[migrations] a pooler with one session of the server', () => {
  it('stops the start before it takes its lock or changes anything, if it shares the session', async () => {
    const client = await emptyPostgres();
    const before = await wholeDatabase(client);
    const options = { mode: 'transaction', next: 'last used' } as const;
    await withPoolers([[pgliteSession(client)]], options, async (url) => {
      await expect(openDatabase({ url, ...APP, logger: new RecordingLogger() })).rejects.toEqual(
        REFUSAL,
      );
    });
    expect(await wholeDatabase(client)).toEqual(before);
    const locks = await client.query(`SELECT * FROM pg_locks WHERE locktype = 'advisory'`);
    expect(locks.rows).toEqual([]);
  });

  it('makes a start wait, but refuses none of several at once, if a connection keeps it', async () => {
    const options = { mode: 'session', next: 'last used' } as const;
    const logger = new RecordingLogger();
    await withPoolers([[pgliteSession(await emptyPostgres())]], options, async (url) => {
      // One after another, because there is only one session.
      await Promise.all(Array.from({ length: 3 }, () => start(url, logger, 6_000)));
    });
    const waited = tooFew(1, { reason: 'no connection to Postgres within 1 seconds' });
    expect(logger.entries).toEqual([waited, waited, waited]);
  }, 20_000);

  describe('that takes only one connection, and refuses others at once', () => {
    const options = { mode: 'session', next: 'last used', places: 1 } as const;
    const refused = tooFew(1, {
      error: 'DatabaseError',
      code: '08P01',
      reason: noFreePlace('08P01'),
    });

    it('lets several starts at once go on, one after another', async () => {
      const logger = new RecordingLogger();
      await withPoolers([[pgliteSession(await emptyPostgres())]], options, async (url) => {
        await Promise.all([start(url, logger), start(url, logger)]);
      });
      expect(logger.entries).toEqual([refused, refused]);
    }, 20_000);

    it('lets a start wait for its place for longer than another start can keep it', async () => {
      const logger = new RecordingLogger();
      await withPoolers([[pgliteSession(await emptyPostgres())]], options, async (url) => {
        const holder = new pg.Client(url);
        await holder.connect();
        // Another start would wait for 2 seconds for the connections that it only compares.
        await Promise.all([start(url, logger, 12_000), wait(3_000).then(() => holder.end())]);
      });
      expect(logger.entries).toEqual([refused]);
    }, 20_000);
  });
});

describe('[migrations] a server or a pooler that lets nobody in', () => {
  /** What a start says in the end, and how often it asked for its first connection. */
  async function startWith(
    answer: Buffer,
    limitMs: number,
    afterMs = 0,
  ): Promise<{ readonly asked: number; readonly error: unknown }> {
    let asked = 0;
    const server = createServer((socket) => {
      asked += 1;
      socket.on('error', () => undefined);
      socket.once('data', () => void wait(afterMs).then(() => socket.end(answer)));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const { port } = server.address() as AddressInfo;
    try {
      const url = `postgres://app@127.0.0.1:${String(port)}/x`;
      const error: unknown = await start(url, new RecordingLogger(), limitMs).catch(
        (reason: unknown) => reason,
      );
      return { asked, error };
    } finally {
      server.close();
      await once(server, 'close');
    }
  }

  // The last two settings are in PgBouncer since 1.24.
  it.each([
    ['53300', 'sorry, too many clients already'],
    ['08P01', 'no more connections allowed (max_client_conn)'],
    ['08P01', 'client connections exceeded (max_db_client_connections)'],
    ['08P01', 'client connections exceeded (max_user_client_connections)'],
  ])(
    'is asked again when it has no free place, and the log says so in words: %s, %s',
    async (code, words) => {
      const { asked, error } = await startWith(refusal(code, words), 1_200);
      expect(asked).toBeGreaterThan(1);
      // With a pause in between, so that it does not use up everything the other side can do.
      expect(asked).toBeLessThanOrEqual(41);
      expect(error).toBeInstanceOf(ProblemError);
      expect(error).toMatchObject({
        problemCode: 'START-09',
        message: noFreePlace(code),
        origin: { error: 'DatabaseError', code },
      });
    },
  );

  it.each([
    ['08P01', 'password authentication failed'],
    ['08P01', 'no such database: made-up (max_client_conn) name'],
    ['28P01', 'made-up words (max_client_conn)'],
  ])('is asked only once when that is for another reason: %s, %s', async (code, words) => {
    const { asked, error } = await startWith(refusal(code, words), 1_200);
    expect(asked).toBe(1);
    expect(error).not.toBeInstanceOf(ProblemError);
    expect(error).toMatchObject({ code });
  });

  it('is asked for a limited time, also when it takes long to say that it is full', async () => {
    const full = refusal('53300', 'sorry, too many clients already');
    // A third of the limit is for asking again.
    const { asked, error } = await startWith(full, 1_200, 300);
    expect(asked).toBeLessThanOrEqual(3);
    expect(error).toMatchObject({ message: noFreePlace('53300') });
  }, 20_000);
});

describe('[migrations] the processes of the server that the connections talk to', () => {
  /** What became of the connections: whether each was closed instead of kept. */
  type Connections = { closed: boolean | undefined }[];

  /** Makes a connection that gets its answers from a function, and notes what becomes of it. */
  function connected(connections: Connections, answer: () => number | Error): pg.PoolClient {
    const connection: Connections[number] = { closed: undefined };
    connections.push(connection);
    const query = (): Promise<unknown> => {
      const process = answer();
      if (process instanceof Error) return Promise.reject(process);
      return Promise.resolve({ rows: [{ process }] });
    };
    const release = (destroy: boolean): void => void (connection.closed = destroy);
    return { query, release } as unknown as pg.PoolClient;
  }

  /** Each connection gets the processes of one list, in turn. The last one stays. */
  async function check(
    processes: (number | Error)[][],
    logger = new RecordingLogger(),
  ): Promise<Connections> {
    const connections: Connections = [];
    let asked = 0;
    const connect = (): Promise<pg.PoolClient> => {
      const answers = [...(processes[asked] ?? [])];
      asked += 1;
      const [first] = answers;
      if (first === undefined) {
        return Promise.reject(Object.assign(new Error('made-up refusal'), { code: '53300' }));
      }
      return Promise.resolve(
        connected(connections, () => (answers.length > 1 ? answers.shift() : answers[0]) ?? first),
      );
    };
    try {
      await checkSessions(connect, connect, logger);
    } catch (error) {
      expect(connections.map(({ closed }) => closed)).toEqual(processes.map(() => true));
      throw error;
    }
    return connections;
  }

  const kept = { closed: false };
  const closed = { closed: true };

  it('are fine when each has its own, and only the first connection is kept', async () => {
    const logger = new RecordingLogger();
    expect(await check([[1], [2], [3], [4], [5]], logger)).toEqual([kept, closed, closed, closed]);
    expect(logger.entries).toEqual([]);
  });

  it.each([
    ['are all the same', [1], [1], [1], [1]],
    ['are the same for the first and the last', [1], [2], [3], [1]],
    ['are the same for two of the others', [1], [2], [3], [2]],
    ['are the same later', [1, 1, 1, 2], [2], [3], [4]],
    ['change for the first', [1, 1, 1, 1, 5], [2], [3], [4]],
    ['change for the last', [1], [2], [3], [4, 4, 4, 4, 5]],
    ['change places', [1, 2], [2, 1], [3], [4]],
  ])('are refused when they %s', async (_what, ...processes) => {
    await expect(check(processes)).rejects.toEqual(REFUSAL);
  });

  /** Every way in which four connections can come to up to three poolers. */
  const PLACES = Array.from({ length: 3 ** 4 }, (_, way) =>
    Array.from({ length: 4 }, (_place, index) => Math.floor(way / 3 ** index) % 3),
  );

  it.each(['last used', 'in turn'] as const)(
    'are refused behind up to three poolers that share them, wherever each connection comes to (%s)',
    async (next) => {
      for (const places of PLACES) {
        for (const count of [1, 2, 3, 4, 5, 6]) {
          const free = Array.from({ length: 3 }, (_, pooler) =>
            Array.from({ length: count }, (_session, index) => pooler * 100 + index),
          );
          let made = 0;
          const connect = (): Promise<pg.PoolClient> => {
            const own = free[places[made] ?? 0] ?? [];
            made += 1;
            return Promise.resolve(
              connected([], () => {
                const process = own.shift() ?? 0;
                if (next === 'in turn') own.push(process);
                else own.unshift(process);
                return process;
              }),
            );
          };
          await expect(checkSessions(connect, connect, new RecordingLogger())).rejects.toEqual(
            REFUSAL,
          );
        }
      }
    },
  );

  it('come from connections that are opened together, so that a start waits only once', async () => {
    let made = 0;
    let letAllIn: () => void = () => undefined;
    const all = new Promise<void>((resolve) => (letAllIn = resolve));
    const connectOther = async (): Promise<pg.PoolClient> => {
      made += 1;
      const process = made;
      if (made === 3) letAllIn();
      await all;
      return connected([], () => process);
    };
    const connectFirst = (): Promise<pg.PoolClient> => Promise.resolve(connected([], () => 0));
    await checkSessions(connectFirst, connectOther, new RecordingLogger());
    expect(made).toBe(3);
  });

  it.each([
    ['one', [[1]], [kept]],
    ['two', [[1], [2]], [kept, closed]],
    ['three', [[1], [2], [3]], [kept, closed, closed]],
  ])('are fine with only %s, and the log says so', async (_count, processes, became) => {
    const logger = new RecordingLogger();
    expect(await check(processes, logger)).toEqual(became);
    expect(logger.entries).toEqual([tooFew(processes.length, { error: 'Error', code: '53300' })]);
  });

  it('are refused also when there are only two connections, or one that changes', async () => {
    const logger = new RecordingLogger();
    await expect(check([[1], [1]], logger)).rejects.toEqual(REFUSAL);
    await expect(check([[1, 2]], logger)).rejects.toEqual(REFUSAL);
    // Nothing was missed, so there is nothing to say about the others.
    expect(logger.entries).toEqual([]);
  });

  it('cannot be compared when a connection is lost, and the values stay out of the error', async () => {
    const lost = Object.assign(new Error('made-up words'), { code: 'ECONNRESET' });
    const thrown: unknown = await check([[1], [2, lost], [3], [4]]).catch(
      (error: unknown) => error,
    );
    expect(thrown).toMatchObject({ name: 'PostgresQueryError', code: 'ECONNRESET' });
    expect(String(thrown)).not.toContain('made-up');
  });
});
