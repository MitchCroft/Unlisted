import { inspect } from 'node:util';
import {
  UnreadableJobError,
  asAccountId,
  asJobId,
  asPersonId,
  type Job,
  type JobRepository,
  type JobResult,
  type NewJob,
  type PersonId,
} from '@unlisted/core';
import { FakeJobRepository, RecordingLogger } from '@unlisted/testing';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  START,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import { createJobRepository } from './index.js';
import { nextInTurn } from './job-row.js';
import {
  CONTRACT_ACCOUNTS,
  CONTRACT_PEOPLE,
  describeJobRepositoryContract,
  type JobRepositoryHarness,
} from './job-repository-contract.js';
import { runnerOn } from './test-support.js';

const emptyPostgres = sharedPostgres();

describeJobRepositoryContract('FakeJobRepository', () => {
  const repository = new FakeJobRepository();
  return Promise.resolve({
    repository,
    inAnotherProcess: repository,
    removePerson: (personId) => {
      repository.removePerson(personId);
      return Promise.resolve();
    },
    removeAccount: (accountId) => {
      repository.removeAccount(accountId);
      return Promise.resolve();
    },
    remember: () => {
      const bringBack = repository.remember();
      return Promise.resolve(() => {
        bringBack();
        return Promise.resolve();
      });
    },
    close: () => Promise.resolve(),
  });
});

/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
async function harness(open: typeof openTestSqlite): Promise<JobRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  await db
    .insert(schema.person)
    .values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
  return {
    repository: createJobRepository(database),
    // Real connections of their own are in `shared-queue.test.ts` and `postgres-server.test.ts`.
    inAnotherProcess: createJobRepository(database),
    removePerson: async (personId) => {
      await db.delete(schema.person).where(eq(schema.person.id, personId));
    },
    removeAccount: async (accountId) => {
      await db.delete(schema.account).where(eq(schema.account.id, accountId));
    },
    remember: async () => {
      const rows = await db.select().from(schema.job);
      return async () => {
        await db.delete(schema.job);
        await db.insert(schema.job).values(rows);
      };
    },
    close,
  };
}

const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

describeJobRepositoryContract('SQLite', () => harness(openTestSqlite));
describeJobRepositoryContract('Postgres', () => harness(openTestPostgres));

describe('[job-cycle] looking for the next job on SQLite', () => {
  /** SQLite answers inside the app's own process, so while it looks, nothing else goes on. */
  it('does not read what a person did before for each of their waiting jobs', async () => {
    const { db, close } = await openTestSqlite();
    const plan = db.all<{ detail: string }>(
      sql`explain query plan select ${nextInTurn(['person-ann', 'person-ben'])}`,
    );
    const steps = plan.map(({ detail }) => detail);
    const step = (table: string): string | undefined =>
      steps.find((detail) => detail.includes(` ${table} `));
    // Only what is running, and only what is waiting. Not everything of the person.
    expect(step('current')).toMatch(/^SEARCH current USING .*INDEX \S+ \(person_id=\?\)$/);
    expect(step('current')).toContain('job_one_running_per_person');
    expect(step('earlier')).toMatch(/^SEARCH earlier USING .*INDEX \S+ \(.*state=\?/);
    expect(step('waiting')).toMatch(/^SEARCH waiting USING .*INDEX \S+ \(state=\?\)$/);
    // No table is read from end to end.
    expect(steps.filter((detail) => /^SCAN (?!CONSTANT ROW)/.test(detail))).toEqual([]);
    await close();
  });
});

/** Postgres waits for its standby server only when there is something to write. */
describe('[job-cycle] trying on Postgres whether changes are saved', () => {
  it('really writes the waiting job again, and not the running one', async () => {
    const client = await emptyPostgres();
    const database = await preparePostgres(connectPglite(client), APP);
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
    await db
      .insert(schema.person)
      .values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
    const jobs = createJobRepository(database);
    for (const [index, [personId]] of CONTRACT_PEOPLE.entries()) {
      await jobs.add({
        id: asJobId(`job-${String(index + 1)}`),
        personId,
        kind: 'prepare',
        arguments: {},
        requestedBy: asAccountId('account-owner'),
        createdAt: START,
      });
    }
    await jobs.claimNext({ mark: 'mark-1', startedAt: START, except: [] });
    /** Another number for each version of a row that was written. */
    const versions = async (): Promise<string[]> => {
      const { rows } = await client.query<{ version: string }>(
        'select xmin::text as version from job order by id',
      );
      return rows.map(({ version }) => version);
    };
    const before = await versions();
    expect(await jobs.tryToSave([])).toBe(true);
    const after = await versions();
    expect(after.map((version, i) => version === before[i])).toEqual([true, false, true]);
  });
});

/** SQLite keeps text in a column for numbers, so a damaged file can hold anything there. */
describe('[job-cycle] a damaged row on SQLite costs at most that one job', () => {
  const ann = asPersonId('person-ann');
  const ben = asPersonId('person-ben');

  async function setUp(): Promise<{
    jobs: JobRepository;
    add: (id: string, personId: PersonId) => Promise<void>;
    damage: (id: string, column: string, value: string | number | SQL) => void;
    database: SqliteAppDatabase;
    claim: (mark: string) => Promise<string | undefined>;
  }> {
    const database = await openTestSqlite();
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
    await db
      .insert(schema.person)
      .values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
    const jobs = createJobRepository(database);
    return {
      jobs,
      database,
      add: (id, personId) =>
        jobs.add({
          id: asJobId(id),
          personId,
          kind: 'prepare',
          arguments: {},
          requestedBy: asAccountId('account-owner'),
          createdAt: START,
        }),
      damage: (id, column, value) => {
        db.run(sql`update job set ${sql.identifier(column)} = ${value} where id = ${id}`);
      },
      claim: async (mark) => (await jobs.claimNext({ mark, startedAt: START, except: [] }))?.id,
    };
  }
  const end = { state: 'done', exitCode: 0, finishedAt: START } as const;

  it.each(['created_at', 'arguments', 'finished_at'])(
    'when somebody looks at the newest jobs, and %s of one cannot be read',
    async (column) => {
      const { jobs, add, damage } = await setUp();
      for (const id of ['job-1', 'job-2', 'job-3']) await add(id, ann);
      damage('job-2', column, '{marker');
      expect((await jobs.listNewest(ann, 10)).map(({ id }) => id)).toEqual(['job-3', 'job-1']);
    },
  );

  it('does not take a database that fails for a damaged job', async () => {
    const { jobs, add, damage, database } = await setUp();
    await add('job-1', ann);
    damage('job-1', 'arguments', '{marker');
    await database.close();
    await expect(jobs.listNewest(ann, 10)).rejects.toThrow();
  });

  it.each(['created_at', 'attempt', 'arguments', 'exit_code', 'finished_at'])(
    'when a waiting job cannot be read back because of %s: it says which one, and gives the next',
    async (column) => {
      const { jobs, add, damage, claim } = await setUp();
      await add('job-1', ann);
      await add('job-2', ben);
      damage('job-1', column, '{marker');
      const error = await claim('mark-1').catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(UnreadableJobError);
      expect(error).toMatchObject({ jobId: 'job-1', column });
      expect(inspect(error, { depth: null, showHidden: true })).not.toContain('marker');
      expect(await claim('mark-2')).toBe('job-2');
      // It is ours, so it can be ended, and the person is free again.
      expect(await jobs.finish({ id: asJobId('job-1'), mark: 'mark-1' }, end)).toBe(true);
      await add('job-3', ann);
      expect(await claim('mark-3')).toBe('job-3');
    },
  );

  it.each(['beat', 'sequence', 'started_at', 'mark'])(
    'and not even that when it is %s of a waiting job, which is written again at the start',
    async (column) => {
      const { jobs, add, damage, claim } = await setUp();
      await add('job-1', ann);
      damage('job-1', column, 'marker');
      expect(await claim('mark-1')).toBe('job-1');
      const start = { id: asJobId('job-1'), mark: 'mark-1' };
      expect(await jobs.listRunning()).toEqual([{ ...start, beat: 0 }]);
      expect(await jobs.beat(start)).toBe(true);
      expect(await jobs.finish(start, end)).toBe(true);
    },
  );

  it.each<[string, string | number]>([
    ['text', 'marker'],
    ['a number below zero', -5],
    ['a number that is too large to count on', Number.MAX_SAFE_INTEGER],
  ])('when a running job has %s in place of its signs of life', async (_what, value) => {
    const { jobs, add, damage, claim } = await setUp();
    await add('job-1', ann);
    await add('job-2', ben);
    await claim('mark-1');
    await claim('mark-2');
    damage('job-1', 'beat', value);
    const listed = await jobs.listRunning();
    expect(listed.map(({ id }) => id).sort()).toEqual(['job-1', 'job-2']);
    // Nobody gives signs of life for it: whoever looks can end it.
    const [damaged] = listed.filter(({ id }) => id === 'job-1');
    if (damaged === undefined) throw new Error('not listed');
    expect(await jobs.listRunning()).toContainEqual(damaged);
    // Somebody does: the count changes, and is sound again. It is not 0, which means that none was given.
    expect(await jobs.beat({ id: damaged.id, mark: damaged.mark })).toBe(true);
    expect(await jobs.failAbandoned(damaged, START, 'cut-off')).toBe(false);
    expect(await jobs.listRunning()).toContainEqual({ id: 'job-1', mark: 'mark-1', beat: 1 });
    damage('job-1', 'beat', value);
    expect(await jobs.failAbandoned(damaged, START, 'cut-off')).toBe(true);
    expect((await jobs.listRunning()).map(({ id }) => id)).toEqual(['job-2']);
  });

  /** Bytes, which are no text even when they spell a word. */
  const BYTES = sql`cast('mark' as blob)`;
  /** It is read as another text, so nothing finds it again. */
  const WRONG_BYTE = sql`cast(x'61ff6d' as text)`;
  /** Much in SQLite takes text to end at the zero byte, and does not see what comes after it. */
  const AFTER_ZERO = sql`cast(x'6100ff' as text)`;

  it.each<[string, string, SQL]>([
    ['bytes', 'mark', BYTES],
    ['a wrong byte', 'mark', WRONG_BYTE],
    ['a wrong byte after a zero byte', 'mark', AFTER_ZERO],
    ['bytes', 'id', BYTES],
    ['a wrong byte', 'id', WRONG_BYTE],
    ['a wrong byte after a zero byte', 'id', AFTER_ZERO],
  ])('when a running job has %s in its %s', async (_what, column, value) => {
    const { jobs, add, damage, claim } = await setUp();
    await add('job-1', ann);
    await add('job-2', ben);
    await claim('mark-1');
    await claim('mark-2');
    damage('job-1', column, value);
    // The app that runs it is told that the job is not its own any more, and stops it.
    expect(await jobs.beat({ id: asJobId('job-1'), mark: 'mark-1' })).toBe(false);
    const listed = await jobs.listRunning();
    expect(listed).toContainEqual({ id: 'job-2', mark: 'mark-2', beat: 0 });
    const [damaged] = listed.filter(({ id }) => id !== 'job-2');
    if (damaged === undefined) throw new Error('not listed');
    // The same each time. Otherwise nobody could see that it gives no signs of life.
    expect(typeof damaged.id).toBe('string');
    expect(typeof damaged.mark).toBe('string');
    expect(await jobs.listRunning()).toContainEqual(damaged);
    expect(await jobs.failAbandoned(damaged, START, 'cut-off')).toBe(true);
    expect(await jobs.listRunning()).toEqual([{ id: 'job-2', mark: 'mark-2', beat: 0 }]);
    await add('job-3', ann);
    expect(await claim('mark-3')).toBe('job-3');
  });

  it.each<[string, SQL]>([
    ['bytes', BYTES],
    ['a wrong byte', WRONG_BYTE],
    ['a wrong byte after a zero byte', AFTER_ZERO],
  ])('when a waiting job has %s in its id', async (_what, value) => {
    const { jobs, add, damage, claim } = await setUp();
    await add('job-1', ann);
    await add('job-2', ann);
    damage('job-1', 'id', value);
    // Whatever the claim says: the job is marked as running now, so the person is locked.
    await claim('mark-1').catch(() => undefined);
    const [damaged] = await jobs.listRunning();
    if (damaged === undefined) throw new Error('not listed');
    expect(await jobs.failAbandoned(damaged, START, 'cut-off')).toBe(true);
    expect(await claim('mark-2')).toBe('job-2');
  });

  it('and says in the log that a job with such a mark counts as failed', async () => {
    const { add, damage, claim, database } = await setUp();
    await add('job-1', ann);
    await add('job-2', ann);
    await claim('mark-1');
    damage('job-1', 'mark', BYTES);
    const logger = new RecordingLogger();
    const started: string[] = [];
    const handler = {
      run: ({ id }: Job): Promise<JobResult> => {
        started.push(id);
        return Promise.resolve({ outcome: 'done' });
      },
    };
    const runner = runnerOn(database, handler, { beatEveryMs: 5, pollEveryMs: 5 }, logger);
    runner.start();
    await vi.waitFor(() => {
      expect(started).toEqual(['job-2']);
    }, 10_000);
    await runner.stop();
    expect(database.db.get(sql`select state from job where id = 'job-1'`)).toEqual({
      state: 'failed',
    });
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message:
          'A job was cut off: the app that ran it gave no sign of life any more. It counts as failed',
        fields: { jobId: 'job-1' },
      },
    ]);
  });

  it.each<[string, string | number]>([
    ['text', 'marker'],
    ['a number that is too large to count on', Number.MAX_SAFE_INTEGER],
  ])('when a job that ended has %s as its place in the order', async (_what, value) => {
    const { jobs, add, damage, claim } = await setUp();
    await add('job-0', ann);
    await claim('mark-0');
    await jobs.finish({ id: asJobId('job-0'), mark: 'mark-0' }, end);
    await add('job-00', ben);
    await claim('mark-00');
    await jobs.finish({ id: asJobId('job-00'), mark: 'mark-00' }, end);
    damage('job-0', 'sequence', value);
    // The ids are in the other order, so only the places can decide.
    const started: (string | undefined)[] = [];
    for (const id of ['job-9', 'job-8', 'job-7', 'job-6']) await add(id, ann);
    await add('job-1', ben);
    for (const mark of ['a', 'b', 'c', 'd', 'e']) {
      const id = await claim(mark);
      started.push(id);
      if (id !== undefined) await jobs.finish({ id: asJobId(id), mark }, end);
    }
    expect(started.filter((id) => id !== 'job-1')).toEqual(['job-9', 'job-8', 'job-7', 'job-6']);
    // The person with the damaged job had their turn before the other one, so they are first now.
    expect(started.slice(0, 2)).toEqual(['job-9', 'job-1']);
  });
});

describe('[isolation-rule-6] a job that cannot be stored', () => {
  it.each([
    ['sqlite', openTestSqlite],
    ['postgres', openTestPostgres],
  ])('leaves its arguments and ids out of the error: %s', async (_dialect, open) => {
    const target = await harness(open);
    const add = (job: Partial<NewJob>): Promise<unknown> =>
      target.repository
        .add({
          id: asJobId('marker-job'),
          personId: asPersonId('person-ann'),
          kind: 'act',
          arguments: { letters: ['req-1a2b3c4d'] },
          requestedBy: asAccountId('account-owner'),
          createdAt: START,
          ...job,
        })
        .catch((error: unknown) => error);
    try {
      for (const error of [
        await add({ personId: asPersonId('marker-person') }),
        await add({ requestedBy: asAccountId('marker-account') }),
      ]) {
        expect(error).toBeInstanceOf(Error);
        expect(inspect(error, { depth: null, showHidden: true })).not.toMatch(/marker-|req-/);
      }
    } finally {
      await target.close();
    }
  });
});
