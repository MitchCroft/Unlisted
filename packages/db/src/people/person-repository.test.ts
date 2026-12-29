import type { PersonId } from '@unlisted/core';
import { FakeKnownPeople, FakePersonRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { preparePostgres } from '../postgres.js';
import {
  APP,
  connectPglite,
  openTestSqlite,
  seedAccounts,
  sharedPostgres,
} from '../test-support.js';
import { createKnownPeople, createPersonRepository } from './index.js';
import { describeKnownPeopleContract, type KnownPeopleHarness } from './known-people-contract.js';
import {
  CONTRACT_ACCOUNTS,
  describePersonRepositoryContract,
  newPerson,
  type PersonRepositoryHarness,
} from './person-repository-contract.js';

const emptyPostgres = sharedPostgres();
/** The two databases have the same tables, so the SQLite types describe the Postgres ones too. */
const openTestPostgres = (async () =>
  preparePostgres(connectPglite(await emptyPostgres()), APP)) as unknown as typeof openTestSqlite;

async function harness(open: typeof openTestSqlite): Promise<PersonRepositoryHarness> {
  const database = await open();
  const { db, schema, accessRepository, close } = database;
  await db.insert(schema.account).values(seedAccounts(CONTRACT_ACCOUNTS));
  return {
    repository: createPersonRepository(database),
    known: createKnownPeople(database, APP.clock),
    access: accessRepository,
    grant: async (personId, accountId, rights) => {
      await db.insert(schema.personAccess).values({ personId, accountId, rights });
    },
    removeAccount: async (accountId) => {
      await db.delete(schema.account).where(eq(schema.account.id, accountId));
    },
    damage: async (personId) => {
      // Valid JSON in both databases, and no list.
      const notAList = sql`'{"marker": 5}'`;
      const { person } = schema;
      await db.update(person).set({ otherEmails: notAList }).where(eq(person.id, personId));
    },
    close,
  };
}

function fakeHarness(): PersonRepositoryHarness {
  const people = new FakePersonRepository();
  return {
    repository: people,
    known: people,
    access: people,
    grant: (personId, accountId, right) => {
      people.grant(personId, accountId, right);
      return Promise.resolve();
    },
    // It has no accounts, so there is nothing to forget.
    removeAccount: () => Promise.resolve(),
    damage: (personId) => {
      people.makeUnreadable(personId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

const IMPLEMENTATIONS: readonly [string, () => Promise<PersonRepositoryHarness>][] = [
  ['FakePersonRepository', () => Promise.resolve(fakeHarness())],
  ['SQLite', () => harness(openTestSqlite)],
  ['Postgres', () => harness(openTestPostgres)],
];

for (const [name, create] of IMPLEMENTATIONS) {
  describePersonRepositoryContract(name, create);
  describeKnownPeopleContract(name, async (): Promise<KnownPeopleHarness> => {
    const harness = await create();
    // Each has another name, because the same person is not added twice.
    const addPerson = (id: PersonId): Promise<PersonId> =>
      harness.repository.add(
        newPerson(id, { profile: { name: id, email: 'x@example.org', place: 'uk' } }),
      );
    return { people: harness.known, addPerson, close: () => harness.close() };
  });
}

describeKnownPeopleContract('FakeKnownPeople', () => {
  const people = new FakeKnownPeople();
  return Promise.resolve({
    people,
    addPerson: (id) => Promise.resolve(people.add(id)),
    close: () => Promise.resolve(),
  });
});
