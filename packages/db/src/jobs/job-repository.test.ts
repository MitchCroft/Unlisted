import { inspect } from 'node:util';
import { asAccountId, asJobId, asPersonId, type NewJob } from '@unlisted/core';
import { FakeJobRepository } from '@unlisted/testing';
import { eq } from 'drizzle-orm';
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
    close,
  };
}

const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

describeJobRepositoryContract('SQLite', () => harness(openTestSqlite));
describeJobRepositoryContract('Postgres', () => harness(openTestPostgres));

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
          arguments: { skip: ['marker-reference'] },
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
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain('marker-');
      }
    } finally {
      await target.close();
    }
  });
});
