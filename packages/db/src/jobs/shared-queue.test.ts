import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  asJobId,
  type JobHandler,
  type JobHold,
  type JobId,
  type JobRepository,
} from '@unlisted/core';
import { FakeTimers, RecordingLogger } from '@unlisted/testing';
import { afterEach, describe, expect, it } from 'vitest';
import { createEventRepository } from '../notifications/index.js';
import { preparePostgres } from '../postgres.js';
import type { AppDatabase, SqliteAppDatabase } from '../open-database.js';
import { openSqlite } from '../sqlite.js';
import { APP, connectPglite, sharedPostgres, withTempFolder } from '../test-support.js';
import { createJobRepository } from './index.js';
import {
  ann,
  ben,
  inOrder,
  owner,
  people,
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

describe('[job-cycle] a database that answers what only reads, and holds up every change', () => {
  const MINUTE = 60_000;

  /**
   * What the queue sees of a Postgres whose standby server is away: a change is saved, and given up
   * after a minute. A call that finds nothing to change is answered at once.
   */
  function holdingUpChanges(
    real: JobRepository,
    timers: FakeTimers,
  ): { readonly repository: JobRepository; release: () => void } {
    let isHeldUp = true;
    const held = async <T>(call: Promise<T>): Promise<T> => {
      const answer = await call;
      if (!isHeldUp || answer === undefined || answer === false) return answer;
      await new Promise<void>((resolve) => timers.after(MINUTE, resolve));
      throw new Error('no answer in time');
    };
    return {
      repository: {
        add: (job) => real.add(job),
        find: (personId, id) => real.find(personId, id),
        listNewest: (personId, atMost) => real.listNewest(personId, atMost),
        listRunning: () => real.listRunning(),
        claimNext: (claim) => held(real.claimNext(claim)),
        tryToSave: (except) => held(real.tryToSave(except)),
        beat: (start) => held(real.beat(start)),
        finish: (start, result) => held(real.finish(start, result)),
        failAbandoned: (job, at, failure) => held(real.failAbandoned(job, at, failure)),
        listUntold: () => real.listUntold(),
        lastTold: (personId, failure, now) => real.lastTold(personId, failure, now),
        markTold: (id, at) => held(real.markTold(id, at)),
      },
      release: () => (isHeldUp = false),
    };
  }

  it('costs 2 waiting jobs at most in an hour, and afterwards the others run once each', async () => {
    await withTempFolder(async (folder) => {
      const database = await openSqlite({ path: join(folder, 'unlisted.db'), ...APP });
      await seedPeople(database);
      const real = createJobRepository(database);
      const jobs = Array.from({ length: 24 }, (_, i) =>
        waitingJob(`job-${String(i + 1)}`, people[i % people.length] ?? ann),
      );
      for (const job of jobs) await real.add(job);
      const inState = async (state: string): Promise<JobId[]> => {
        const states = await Promise.all(jobs.map((job) => stateOf(real, job.personId, job.id)));
        return jobs.filter((_, i) => states[i] === state).map(({ id }) => id);
      };
      const timers = new FakeTimers();
      const { repository, release } = holdingUpChanges(real, timers);
      const started: JobId[] = [];
      const handler: JobHandler = {
        run: ({ id }) => {
          started.push(id);
          return Promise.resolve({ outcome: 'done' });
        },
      };
      const runner = runnerOn(database, handler, {}, new RecordingLogger(), { repository, timers });
      runner.start();
      await timers.advance(60 * MINUTE);
      expect(started).toEqual([]);
      const waiting = await inState('queued');
      expect(waiting.length).toBeGreaterThanOrEqual(jobs.length - 2);

      release();
      await timers.advance(5 * MINUTE);
      expect([...started].sort()).toEqual([...waiting].sort());
      expect(await inState('done')).toEqual(waiting);
      expect(await inState('failed')).toHaveLength(jobs.length - waiting.length);
      expect(await runner.stop()).toBe(true);
      await database.close();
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
        expect(await repository.find(ann, asJobId('job-1'))).toMatchObject({
          state: 'failed',
          failure: 'cut-off',
        });
        await expect.poll(() => repository.listUntold(), { timeout: 20_000 }).toEqual([]);
        const its = { onlyUnread: false, after: undefined, atMost: 5 };
        const told = await createEventRepository(database).list(owner, [ann, ben], its);
        expect(told?.messages.map(({ kind, payload }) => ({ kind, payload }))).toEqual([
          { kind: 'job_failed', payload: { reason: 'cut-off' } },
        ]);
        expect(await runner.stop()).toBe(true);
        await database.close();
      });
    },
  );
});
