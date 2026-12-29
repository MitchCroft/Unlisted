import { inspect } from 'node:util';
import { asAccountId, asJobId, asPersonId, type NewJob } from '@unlisted/core';
import { FakeJobRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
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
