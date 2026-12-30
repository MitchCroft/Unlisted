import { ProblemError } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import type pg from 'pg';
import { describe, expect, it } from 'vitest';
import { openDatabase } from './open-database.js';
import { pgliteSession, withPooler } from './pooler-test-support.js';
import { checkSessions } from './postgres-sessions.js';
import { APP, sharedPostgres, wholeDatabase } from './test-support.js';

const emptyPostgres = sharedPostgres();

const REFUSAL = new ProblemError(
  'START-21',
  'A pooler between Unlisted and Postgres, such as PgBouncer, gives the connections of Unlisted ' +
    'another session of the server after each transaction. Unlisted cannot work with that. Set ' +
    'pool_mode = session for its database, or connect to Postgres directly',
);

/** With several sessions on a real server: see `postgres-server.test.ts`. */
describe('[migrations] a pooler that shares one session of the server', () => {
  it('stops the start before it takes its lock or changes anything', async () => {
    const client = await emptyPostgres();
    const before = await wholeDatabase(client);
    const options = { mode: 'transaction', next: 'last used' } as const;
    await withPooler([pgliteSession(client)], options, async (url) => {
      const start = openDatabase({ url, ...APP, logger: new RecordingLogger() });
      await expect(start).rejects.toEqual(REFUSAL);
    });
    expect(await wholeDatabase(client)).toEqual(before);
    const locks = await client.query(`SELECT * FROM pg_locks WHERE locktype = 'advisory'`);
    expect(locks.rows).toEqual([]);
  });
});

describe('[migrations] the processes of the server that two connections talk to', () => {
  /** What became of the connections: whether each was closed instead of kept. */
  type Connections = { closed: boolean | undefined }[];

  /** Each connection gets the processes of one list, in turn. The last one stays. */
  async function check(...processes: (number | Error)[][]): Promise<Connections> {
    const connections: Connections = [];
    const connect = (): Promise<pg.PoolClient> => {
      const answers = [...(processes[connections.length] ?? [])];
      if (answers.length === 0) return Promise.reject(new Error('made-up refusal'));
      const connection: Connections[number] = { closed: undefined };
      connections.push(connection);
      const query = (): Promise<unknown> => {
        const answer = answers.length > 1 ? answers.shift() : answers[0];
        if (answer instanceof Error) return Promise.reject(answer);
        return Promise.resolve({ rows: [{ process: answer }] });
      };
      const release = (destroy: boolean): void => void (connection.closed = destroy);
      return Promise.resolve({ query, release } as unknown as pg.PoolClient);
    };
    try {
      await checkSessions(connect);
    } catch (error) {
      expect(connections.map(({ closed }) => closed)).toEqual(processes.map(() => true));
      throw error;
    }
    return connections;
  }

  it('are fine when each has its own, and only the first connection is kept', async () => {
    expect(await check([1], [2])).toEqual([{ closed: false }, { closed: true }]);
  });

  it.each([
    ['are the same', [1], [1]],
    ['are the same later', [1, 1, 1, 2], [2]],
    ['change for the first', [1, 1, 1, 1, 3], [2]],
    ['change for the first, and back at once', [1, 1, 3, 1], [2]],
    ['change for the second', [1], [2, 2, 2, 2, 3]],
    ['change places', [1, 2], [2, 1]],
  ])('are refused when they %s', async (_what, first, second) => {
    await expect(check(first, second)).rejects.toEqual(REFUSAL);
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'are refused when %i of them are given out in turn',
    async (count) => {
      let asked = 0;
      const query = (): Promise<unknown> => {
        asked += 1;
        return Promise.resolve({ rows: [{ process: asked % count }] });
      };
      const client = { query, release: () => undefined } as unknown as pg.PoolClient;
      await expect(checkSessions(() => Promise.resolve(client))).rejects.toEqual(REFUSAL);
    },
  );

  it('are not compared when there is no second connection', async () => {
    expect(await check([1])).toEqual([{ closed: false }]);
  });

  it('cannot be compared when a connection is lost, and the values stay out of the error', async () => {
    const lost = Object.assign(new Error('made-up words'), { code: 'ECONNRESET' });
    const thrown: unknown = await check([1], [2, lost]).catch((error: unknown) => error);
    expect(thrown).toMatchObject({ name: 'PostgresQueryError', code: 'ECONNRESET' });
    expect(String(thrown)).not.toContain('made-up');
  });
});
