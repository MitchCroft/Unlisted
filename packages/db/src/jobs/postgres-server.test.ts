import { asJobId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createEventRepository } from '../notifications/index.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP } from '../test-support.js';
import { createJobRepository } from './index.js';
import {
  ann,
  ben,
  claimAs,
  eventsOf,
  inOrder,
  owner,
  runTogether,
  runnerOn,
  seedPeople,
  waitingJob,
} from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

/** A new database with three processes on it, each with connections of its own. */
async function withThreeProcesses(
  run: (
    ...databases: [PostgresAppDatabase, PostgresAppDatabase, PostgresAppDatabase]
  ) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_jobs_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = (): Promise<PostgresAppDatabase> =>
    preparePostgres(connectPostgres(url.href, new RecordingLogger()), APP);
  const databases: [PostgresAppDatabase, PostgresAppDatabase, PostgresAppDatabase] = [
    await open(),
    await open(),
    await open(),
  ];
  try {
    await seedPeople(databases[0]);
    await run(...databases);
  } finally {
    await Promise.all(databases.map((database) => database.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

// These take a few seconds. The limit is for a machine that is busy with others.
const options = { timeout: 60_000 };

describe.skipIf(serverUrl === undefined)('[isolation-rule-4] real Postgres server', options, () => {
  it('runs one job of a person at a time, in order, with three runners', async () => {
    await withThreeProcesses(async (...databases) => {
      const seen = await runTogether(databases, 25);
      expect(seen).toMatchObject({ overlaps: 0, states: new Set(['done']) });
      expect(seen.atOnce).toBeGreaterThan(1);
      expect(inOrder(seen, 25)).toBe(true);
    });
  });

  it('gives a job to one of many that ask at the same moment', async () => {
    await withThreeProcesses(async (...databases) => {
      const repositories = databases.map((database) => createJobRepository(database));
      const [repository] = repositories;
      for (let round = 0; round < 40; round += 1) {
        const [first, second] = [`a-${String(round)}`, `b-${String(round)}`];
        await repository?.add(waitingJob(first, ann));
        await repository?.add(waitingJob(second, ann));
        const claims = await Promise.all(
          [...repositories, ...repositories].map((one) => one.claimNext(claimAs('mark'))),
        );
        expect(claims.filter((job) => job !== undefined).map(({ id }) => id)).toEqual([first]);
        for (const id of [first, second]) {
          if (id === second) expect((await repository?.claimNext(claimAs('mark')))?.id).toBe(id);
          await repository?.finish(
            { id: asJobId(id), mark: 'mark' },
            {
              state: 'done',
              exitCode: 0,
              finishedAt: APP.clock.now(),
            },
          );
        }
      }
    });
  });

  it('[notify-dedup] gives one message for each failed job when three processes tell people', async () => {
    await withThreeProcesses(async (...databases) => {
      const [first] = databases;
      const repository = createJobRepository(first);
      const jobs = Array.from({ length: 20 }, (_, i) =>
        waitingJob(`job-${String(i)}`, i % 2 ? ann : ben),
      );
      const sent: string[] = [];
      const runners = databases.map((database) =>
        runnerOn(
          database,
          { run: () => Promise.resolve({ outcome: 'failed', failure: 'upstream' }) },
          { pollEveryMs: 2, beatEveryMs: 100 },
          new RecordingLogger(),
          {
            events: eventsOf(database, new RecordingLogger(), {
              send: ({ kind }) => void sent.push(kind),
            }),
          },
        ),
      );
      for (const job of jobs) await repository.add(job);
      for (const runner of runners) runner.start();
      await expect.poll(() => sent.length, { timeout: 30_000 }).toBe(20);
      await expect.poll(() => repository.listUntold(), { timeout: 30_000 }).toEqual([]);
      for (const runner of runners) expect(await runner.stop()).toBe(true);
      const all = { onlyUnread: false, after: undefined, atMost: 100 };
      const page = await createEventRepository(first).list(owner, [ann, ben], all);
      expect(page?.messages.map(({ payload }) => payload)).toEqual(
        jobs.map(() => ({ reason: 'upstream' })),
      );
      expect(sent).toHaveLength(20);
    });
  });

  it('does not wait for a claim that another process has not finished', async () => {
    await withThreeProcesses(async (one, two) => {
      const repository = createJobRepository(two);
      await repository.add(waitingJob('job-ann', ann));
      await repository.add(waitingJob('job-ann-later', ann));
      await repository.add(waitingJob('job-ben', ben));
      await one.db.transaction(async (transaction) => {
        await createJobRepository({ ...one, db: transaction }).claimNext(claimAs('mark'));
        expect((await repository.claimNext(claimAs('mark')))?.id).toBe('job-ben');
        expect(await repository.claimNext(claimAs('mark'))).toBeUndefined();
      });
    });
  });

  it('tries whether changes are saved only with a job that no other process is claiming', async () => {
    await withThreeProcesses(async (one, two) => {
      const repository = createJobRepository(two);
      await repository.add(waitingJob('job-ann', ann));
      await repository.add(waitingJob('job-ben', ben));
      await one.db.transaction(async (transaction) => {
        const other = createJobRepository({ ...one, db: transaction });
        await other.claimNext(claimAs('mark'));
        // It answers at once. The next job is written, and then there is none left to write.
        expect(await repository.tryToSave([])).toBe(true);
        expect(await repository.tryToSave([ben])).toBe(false);
      });
      expect(await repository.listRunning()).toEqual([{ id: 'job-ann', mark: 'mark', beat: 0 }]);
    });
  });

  it('holds up no claim for others while a try is not finished', async () => {
    await withThreeProcesses(async (one, two) => {
      const repository = createJobRepository(two);
      await repository.add(waitingJob('job-ann', ann));
      await repository.add(waitingJob('job-ann-later', ann));
      await repository.add(waitingJob('job-ben', ben));
      await one.db.transaction(async (transaction) => {
        const other = createJobRepository({ ...one, db: transaction });
        expect(await other.tryToSave([])).toBe(true);
        expect((await repository.claimNext(claimAs('mark')))?.id).toBe('job-ben');
        expect(await repository.claimNext(claimAs('mark'))).toBeUndefined();
      });
      expect((await repository.claimNext(claimAs('mark')))?.id).toBe('job-ann');
    });
  });

  it('starts nothing when two jobs of a person were queued at the same moment and both look first', async () => {
    await withThreeProcesses(async (one, two) => {
      const repository = createJobRepository(two);
      await repository.add(waitingJob('job-2', ann));
      let claim: ReturnType<typeof repository.claimNext> | undefined;
      await one.db.transaction(async (transaction) => {
        await createJobRepository({ ...one, db: transaction }).claimNext(claimAs('mark'));
        // It got the same number, and its id comes first. The claim cannot see that job-2 is taken.
        await repository.add(waitingJob('job-1', ann));
        await two.db
          .update(two.schema.job)
          .set({ sequence: 1 })
          .where(eq(two.schema.job.id, 'job-1'));
        claim = repository.claimNext(claimAs('mark'));
        const first = await Promise.race([
          claim.then(() => 'answered'),
          new Promise((resolve) => setTimeout(resolve, 200, 'waits')),
        ]);
        expect(first).toBe('waits');
      });
      expect(await claim).toBeUndefined();
      expect(await repository.listRunning()).toEqual([{ id: 'job-2', mark: 'mark', beat: 0 }]);
    });
  });
});
