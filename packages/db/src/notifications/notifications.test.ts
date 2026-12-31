import type { Actor } from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeChannelRepository,
  FakeEventRepository,
} from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { testDatabases } from '../requests/test-support.js';
import { seedAccounts, seedPerson, type openTestSqlite } from '../test-support.js';
import {
  CHANNEL_ACCOUNTS,
  describeChannelRepositoryContract,
} from './channel-repository-contract.js';
import {
  CONTRACT_ACCOUNTS,
  CONTRACT_PEOPLE,
  describeEventRepositoryContract,
  type EventRepositoryHarness,
} from './event-repository-contract.js';
import { createChannelRepository, createEventRepository } from './index.js';

async function eventHarness(open: typeof openTestSqlite): Promise<EventRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  const { account, event, person, personAccess } = schema;
  await db.insert(account).values(seedAccounts(CONTRACT_ACCOUNTS));
  await db.insert(person).values(CONTRACT_PEOPLE.map(([id, owner]) => seedPerson(id, owner)));
  return {
    repository: createEventRepository(database),
    share: async (personId, accountId, rights) => {
      await db.insert(personAccess).values({ personId, accountId, rights });
    },
    makeAdmin: async (accountId) => {
      await db.update(account).set({ role: 'admin' }).where(eq(account.id, accountId));
    },
    disable: async (accountId) => {
      await db.update(account).set({ status: 'disabled' }).where(eq(account.id, accountId));
    },
    removePerson: async (personId) => {
      await db.delete(person).where(eq(person.id, personId));
    },
    damage: async (id) => {
      await db
        .update(event)
        .set({ payload: sql`'["marker"]'` })
        .where(eq(event.id, id));
    },
    close,
  };
}

function fakeEventHarness(): EventRepositoryHarness {
  const access = new FakeAccessRepository();
  const accounts: Actor[] = CONTRACT_ACCOUNTS.map((accountId) => ({ accountId, role: 'user' }));
  const repository = new FakeEventRepository(access, accounts);
  for (const [personId, owner] of CONTRACT_PEOPLE) {
    access.addPerson(personId, owner);
    repository.addPerson(personId);
  }
  const done = Promise.resolve();
  return {
    repository,
    share: (...share) => (access.grant(...share), done),
    makeAdmin: (accountId) => {
      const at = accounts.findIndex((each) => each.accountId === accountId);
      accounts[at] = { accountId, role: 'admin' };
      return done;
    },
    disable: (accountId) => {
      repository.disabled.add(accountId);
      return done;
    },
    removePerson: (personId) => (repository.deletePerson(personId), done),
    damage: (id) => (repository.damage(id), done),
    close: () => done,
  };
}

describeEventRepositoryContract('FakeEventRepository', () => Promise.resolve(fakeEventHarness()));
describeChannelRepositoryContract('FakeChannelRepository', () =>
  Promise.resolve({
    repository: new FakeChannelRepository(),
    close: () => Promise.resolve(),
  }),
);
for (const [name, open] of testDatabases()) {
  describeEventRepositoryContract(name, () => eventHarness(open));
  describeChannelRepositoryContract(name, async () => {
    const database = await open();
    const { db, schema, close } = database;
    await db.insert(schema.account).values(seedAccounts(CHANNEL_ACCOUNTS));
    return { repository: createChannelRepository(database), close };
  });
}
