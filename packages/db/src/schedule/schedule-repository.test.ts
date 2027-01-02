import { asAccountId, asJobId, HOW_OFTEN, type ScheduleRepository } from '@unlisted/core';
import { FakeJobRepository, FakePersonRepository, FakeScheduleRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { SET_UP } from '../people/person-row.js';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import { createScheduleRepository } from './index.js';
import {
  ann,
  ben,
  CONTRACT_PEOPLE,
  describeScheduleRepositoryContract,
  owner,
  ROUND,
  type ScheduleHarness,
} from './schedule-repository-contract.js';

const emptyPostgres = sharedPostgres();

describeScheduleRepositoryContract('FakeScheduleRepository', async () => {
  const [jobs, people] = [new FakeJobRepository(), new FakePersonRepository()];
  const gone = new Set<string>();
  const repository = new FakeScheduleRepository({
    people: { listSetUp: () => people.listSetUp().filter(({ id }) => !gone.has(id)) },
    jobs,
  });
  for (const id of CONTRACT_PEOPLE) {
    people.addWithoutProfile(id, owner);
    await people.noteSetUpFinished(id);
  }
  return {
    ...{ repository, inAnotherProcess: repository, jobs },
    addUnfinished: (id) => {
      people.addWithoutProfile(id, owner);
      return Promise.resolve();
    },
    removePerson: (id) => {
      gone.add(id);
      jobs.removePerson(id);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
});

/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
async function harness(open: typeof openTestSqlite): Promise<ScheduleHarness> {
  const database = await open();
  const { db, schema, close } = database;
  await db.insert(schema.account).values(seedAccounts([owner]));
  const isSetUp = { status: SET_UP };
  await db
    .insert(schema.person)
    .values(CONTRACT_PEOPLE.map((id) => ({ ...seedPerson(id, owner), ...isSetUp })));
  return {
    repository: createScheduleRepository(database),
    // Real connections of their own are in `postgres-server.test.ts`.
    inAnotherProcess: createScheduleRepository(database),
    jobs: createJobRepository(database),
    addUnfinished: async (id) => {
      await db.insert(schema.person).values(seedPerson(id, owner));
    },
    removePerson: async (id) => {
      await db.delete(schema.person).where(eq(schema.person.id, id));
    },
    close,
  };
}

const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

describeScheduleRepositoryContract('SQLite', () => harness(openTestSqlite));
describeScheduleRepositoryContract('Postgres', () => harness(openTestPostgres));

/** No value that the app writes. */
const MARKER = sql`'marker'`;

describe.each([
  ['SQLite', openTestSqlite],
  ['Postgres', openTestPostgres],
] as const)('[schedule] what is stored of the rounds on %s', (_name, open) => {
  const withRound = async (
    run: (database: SqliteAppDatabase, schedule: ScheduleRepository) => Promise<void>,
  ): Promise<void> => {
    const database = await open();
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts([owner]));
    await db
      .insert(schema.person)
      .values(CONTRACT_PEOPLE.map((id) => ({ ...seedPerson(id, owner), status: SET_UP })));
    const schedule = createScheduleRepository(database);
    await schedule.save(ann, undefined, { ...ROUND, jobId: asJobId('job-1') });
    await run(database, schedule);
    await database.close();
  };

  it.each([
    { minute: 3 },
    { begunOn: '2027-02-31x' },
    { begunThatDay: -1 },
    { wroteNewOn: '' },
    { behindSince: 'marker' },
    { jobId: '' },
  ])(
    'takes a round with %j for none, and the next one that is saved repairs it',
    async (damage) => {
      await withRound(async ({ db, schema }, schedule) => {
        await db.update(schema.personSchedule).set(damage);
        expect((await schedule.list())[0]).toMatchObject({ id: ann, stored: undefined });
        expect(await schedule.save(ann, undefined, ROUND)).toBe(true);
        expect((await schedule.list())[0]?.stored?.round).toEqual(ROUND);
      });
    },
  );

  it.each([...HOW_OFTEN, 'marker', ''])('knows how often the rounds come: %s', async (chosen) => {
    await withRound(async ({ db, schema }, schedule) => {
      await db.insert(schema.appSetting).values({ id: 'app', howOften: sql`${chosen}` });
      const isOne = HOW_OFTEN.some((each) => each === chosen);
      expect(await schedule.howOften()).toBe(isOne ? chosen : 'every-day');
    });
  });

  it('has no step that is of no kind, in no state, or whose reason nobody knows', async () => {
    await withRound(async (database, schedule) => {
      const { db, schema } = database;
      await createJobRepository(database).add({
        ...{ id: asJobId('job-1'), personId: ann, kind: 'chase', arguments: {} },
        ...{ requestedBy: asAccountId(owner), createdAt: new Date(0), origin: 'schedule' },
      });
      const step = async () => (await schedule.list())[0]?.step;
      await db.update(schema.job).set({ state: 'failed', failure: MARKER });
      expect(await step()).toMatchObject({ state: 'failed', failure: 'other' });
      await db.update(schema.job).set({ kind: MARKER });
      expect(await step()).toBeUndefined();
      await db.update(schema.job).set({ kind: 'chase', state: MARKER });
      expect(await step()).toBeUndefined();
    });
  });
});

describe('[schedule] the rounds and the jobs in the database', () => {
  it('has all jobs from before as ones that somebody asked for', async () => {
    const { db, schema, close } = await openTestSqlite();
    await db.insert(schema.account).values(seedAccounts([owner]));
    await db.insert(schema.person).values(seedPerson(ben, owner));
    db.run(sql`insert into job (id, person_id, kind, arguments, state, created_at, sequence)
      values ('job-1', ${ben}, 'prepare', '{}', 'queued', 0, 1)`);
    expect(db.select({ origin: schema.job.origin }).from(schema.job).all()).toEqual([
      { origin: 'person' },
    ]);
    await close();
  });
});
