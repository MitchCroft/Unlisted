import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { JobHandler, JobHold, JobId } from '@unlisted/core';
import { afterEach, describe, expect, it } from 'vitest';
import { preparePostgres } from '../postgres.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { openSqlite } from '../sqlite.js';
import { APP, connectPglite, sharedPostgres, withTempFolder } from '../test-support.js';
import { createJobRepository } from './index.js';
import {
  ann,
  ben,
  inOrder,
  runTogether,
  runnerOn,
  seedPeople,
  stateOf,
  waitingJob,
} from './test-support.js';

const emptyPostgres = sharedPostgres();

describe('[isolation-rule-4] two runners on one database', () => {
  type Databases = readonly [AppDatabase, AppDatabase];

  async function onSqlite(run: (...databases: Databases) => Promise<void>): Promise<void> {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const one = await openSqlite({ path, ...APP });
      const two = await openSqlite({ path, ...APP });
      try {
        await run(one, two);
      } finally {
        await one.close();
        await two.close();
      }
    });
  }

  /** The in-process Postgres has one session. Real connections are in `postgres-server.test.ts`. */
  async function onPostgres(run: (...databases: Databases) => Promise<void>): Promise<void> {
    const client = await emptyPostgres();
    await run(
      await preparePostgres(connectPglite(client), APP),
      await preparePostgres(connectPglite(client), APP),
    );
  }

  // The work itself takes less than a second. The limit is for a machine that is busy with others.
  describe.each([
    ['SQLite, each with a connection of its own', onSqlite],
    ['Postgres', onPostgres],
  ])('on %s', { timeout: 60_000 }, (_name, withDatabases) => {
    it('never run two jobs of a person at once', async () => {
      await withDatabases(async (one, two) => {
        await seedPeople(one);
        const seen = await runTogether([one, two], 10);
        expect(seen).toMatchObject({ overlaps: 0, states: new Set(['done']) });
        expect(seen.atOnce).toBeGreaterThan(1);
        expect(inOrder(seen, 10)).toBe(true);
      });
    });

    it('notice it when the database loses the start of a job and the other one starts it', async () => {
      await withDatabases(async (one, two) => {
        await seedPeople(one);
        const repository = createJobRepository(one);
        await repository.add(waitingJob('job-1', ann));
        const holds: JobHold[] = [];
        let end: () => void = () => undefined;
        const handler: JobHandler = {
          run: (_job, hold) => {
            holds.push(hold);
            return new Promise((resolve) => {
              end = () => {
                resolve({ outcome: 'done' });
              };
              hold.stop.addEventListener('abort', () => {
                resolve({ outcome: 'failed' });
              });
            });
          },
        };
        const limits = { pollEveryMs: 10, beatEveryMs: 500 };
        const [first, second] = [runnerOn(one, handler, limits), runnerOn(two, handler, limits)];
        first.start();
        await expect.poll(() => holds.length).toBe(1);
        // As after a failover to a server that was behind.
        const { db, schema } = one as SqliteAppDatabase;
        await db.update(schema.job).set({ state: 'queued', mark: '', startedAt: null });
        second.start();
        await expect.poll(() => holds.length).toBe(2);
        await expect.poll(() => holds.map(({ stop }) => stop.aborted)).toEqual([true, false]);
        expect(await holds[0]?.confirm()).toBe(false);
        expect(await holds[1]?.confirm()).toBe(true);
        end();
        await expect.poll(() => stateOf(repository, ann, 'job-1')).toBe('done');
        expect(await first.stop()).toBe(true);
        expect(await second.stop()).toBe(true);
        expect(holds).toHaveLength(2);
      });
    });
  });
});

describe('[isolation-rule-4] two processes of the app on one database', () => {
  let child: ChildProcess | undefined;

  afterEach(() => {
    child?.kill('SIGKILL');
    child = undefined;
  });

  /** Long enough for a busy machine: the other process has 8 of these to give a sign of life. */
  const beatEveryMs = 250;

  it(
    'a second one leaves the job of the first alone, and marks it as failed after a crash',
    { timeout: 60_000 },
    async () => {
      await withTempFolder(async (folder) => {
        const path = join(folder, 'unlisted.db');
        const database = await openSqlite({ path, ...APP });
        await seedPeople(database);
        const repository = createJobRepository(database);
        await repository.add(waitingJob('job-1', ann));
        await repository.add(waitingJob('job-2', ann));

        child = fork(
          fileURLToPath(new URL('./run-jobs-in-own-process.ts', import.meta.url)),
          [path, String(beatEveryMs)],
          { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
        );
        expect(await once(child, 'message')).toEqual(['job-1', undefined]);

        const here: JobId[] = [];
        const runner = runnerOn(
          database,
          {
            run: ({ id }) => {
              here.push(id);
              return Promise.resolve({ outcome: 'done' });
            },
          },
          { pollEveryMs: 20, beatEveryMs },
        );
        runner.start();
        // Other people are served in the meantime. The wait is longer than the time to give up on.
        await repository.add(waitingJob('job-3', ben));
        await new Promise((resolve) => setTimeout(resolve, beatEveryMs * 12));
        expect(here).toEqual(['job-3']);
        expect(await stateOf(repository, ann, 'job-1')).toBe('running');

        const gone = once(child, 'exit');
        child.kill('SIGKILL');
        await gone;
        await expect.poll(() => here, { timeout: 20_000 }).toEqual(['job-3', 'job-2']);
        await expect.poll(() => stateOf(repository, ann, 'job-2')).toBe('done');
        expect(await stateOf(repository, ann, 'job-1')).toBe('failed');
        expect(await runner.stop()).toBe(true);
        await database.close();
      });
    },
  );
});
