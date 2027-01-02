import { asJobId, asPersonId, type PersonId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import { SET_UP } from '../people/person-row.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { APP, seedAccounts, seedPerson } from '../test-support.js';
import { createScheduleRepository } from './index.js';
import { owner, ROUND } from './schedule-repository-contract.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

const PEOPLE: readonly PersonId[] = Array.from({ length: 12 }, (_, index) =>
  asPersonId(`person-${String(index).padStart(2, '0')}`),
);

/** A new database with two processes on it, each with connections of its own. */
async function withTwoProcesses(
  run: (databases: readonly PostgresAppDatabase[]) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_schedule_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = (): Promise<PostgresAppDatabase> =>
    preparePostgres(connectPostgres(url.href, new RecordingLogger()), APP);
  const first = await open();
  const databases = [first, await open()];
  try {
    const { db, schema } = first;
    await db.insert(schema.account).values(seedAccounts([owner]));
    await db
      .insert(schema.person)
      .values(PEOPLE.map((id) => ({ ...seedPerson(id, owner), status: SET_UP })));
    await run(databases);
  } finally {
    await Promise.all(databases.map((database) => database.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

// These take a few seconds. The limit is for a machine that is busy with others.
const options = { timeout: 60_000 };

describe.skipIf(serverUrl === undefined)('[schedule] real Postgres server', options, () => {
  it('has one job of the schedule open when two processes ask for many people at the same moment', async () => {
    await withTwoProcesses(async (databases) => {
      const schedules = databases.map(createScheduleRepository);
      const [jobs] = databases.map(createJobRepository);
      for (let turn = 0; turn < 20; turn += 1) {
        const stored = new Map(
          ((await schedules[0]?.list()) ?? []).map((each) => [each.id, each.stored?.version]),
        );
        const saved = await Promise.all(
          PEOPLE.flatMap((personId) =>
            schedules.map(async (schedule, index) => {
              const id = asJobId(`job-${String(turn)}-${personId}-${String(index)}`);
              const job = {
                id,
                kind: 'chase',
                requestedBy: owner,
                createdAt: new Date(0),
              } as const;
              const round = { ...ROUND, jobId: id };
              const isSaved = await schedule.save(personId, stored.get(personId), round, job);
              return isSaved ? { id, personId } : undefined;
            }),
          ),
        );
        const won = saved.filter((each) => each !== undefined);
        expect(won).toHaveLength(1);
        const list = (await schedules[1]?.list()) ?? [];
        expect(list.filter(({ hasOpenJob }) => hasOpenJob).map(({ id }) => id)).toEqual(
          won.map(({ personId }) => personId),
        );
        const job = await jobs?.claimNext({ mark: 'mark', startedAt: new Date(1), except: [] });
        expect(job?.id).toBe(won[0]?.id);
        await jobs?.finish(
          { id: asJobId(job?.id ?? ''), mark: 'mark' },
          { state: 'done', exitCode: 0, finishedAt: new Date(2) },
        );
      }
    });
  });

  it('lets one of two change the round of a person at the same moment', async () => {
    await withTwoProcesses(async (databases) => {
      const schedules = databases.map(createScheduleRepository);
      const [personId] = PEOPLE;
      if (personId === undefined) throw new Error('There is nobody');
      let version: number | undefined;
      for (let turn = 0; turn < 20; turn += 1) {
        const saved = await Promise.all(
          [...schedules, ...schedules].map((each) => each.save(personId, version, ROUND)),
        );
        expect(saved.filter(Boolean)).toHaveLength(1);
        version = (await schedules[0]?.list())?.[0]?.stored?.version;
      }
    });
  });
});
