import { FakeReplyRepository } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import type { openTestSqlite } from '../test-support.js';
import { createReplyRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  describeReplyRepositoryContract,
  type ReplyRepositoryHarness,
} from './reply-repository-contract.js';

async function harness(open: typeof openTestSqlite): Promise<ReplyRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  const { person, reply } = schema;
  await seedPeople(database, CONTRACT_PEOPLE);
  return {
    repository: createReplyRepository(database),
    removePerson: async (personId) => {
      await db.delete(person).where(eq(person.id, personId));
    },
    damage: async (id) => {
      await db
        .update(reply)
        .set({ noContentBecause: sql`'marker'` })
        .where(eq(reply.id, id));
    },
    damageKeptFor: async (id) => {
      await db.update(person).set({ replyTextsKeptFor: 3 }).where(eq(person.id, id));
    },
    close,
  };
}

function fakeHarness(): ReplyRepositoryHarness {
  const repository = new FakeReplyRepository(CONTRACT_PEOPLE.map(([id]) => id));
  return {
    repository,
    removePerson: (personId) => {
      repository.deletePerson(personId);
      return Promise.resolve();
    },
    damage: (id) => {
      repository.damage(id);
      return Promise.resolve();
    },
    damageKeptFor: (id) => {
      repository.damageKeptFor(id);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeReplyRepositoryContract('FakeReplyRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeReplyRepositoryContract(name, () => harness(open));
}
