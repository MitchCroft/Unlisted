import type { PersonId } from '@unlisted/core';
import { FakeRequestRepository } from '@unlisted/testing';
import { and, eq, sql } from 'drizzle-orm';
import type { openTestSqlite } from '../test-support.js';
import { createRequestRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  describeRequestRepositoryContract,
  type RequestRepositoryHarness,
} from './request-repository-contract.js';
import { seedPeople, testDatabases } from './test-support.js';

async function harness(open: typeof openTestSqlite): Promise<RequestRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  const { letter, person, requestView } = schema;
  await seedPeople(database, CONTRACT_PEOPLE);
  return {
    repository: createRequestRepository(database),
    removePerson: async (personId: PersonId) => {
      await db.delete(person).where(eq(person.id, personId));
    },
    damage: async (personId, what, ref) => {
      const marker = sql`'marker'`;
      if (what === 'request') {
        const its = and(eq(requestView.personId, personId), eq(requestView.requestRef, ref));
        await db.update(requestView).set({ reminder: marker }).where(its);
      } else {
        const its = and(eq(letter.personId, personId), eq(letter.requestRef, ref));
        await db
          .update(letter)
          .set({ kind: marker })
          .where(and(its, eq(letter.status, what)));
      }
    },
    close,
  };
}

function fakeHarness(): RequestRepositoryHarness {
  const repository = new FakeRequestRepository(CONTRACT_PEOPLE.map(([id]) => id));
  return {
    repository,
    removePerson: (personId) => {
      repository.deletePerson(personId);
      return Promise.resolve();
    },
    damage: (personId, what, ref) => {
      repository.damage(personId, what, ref);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeRequestRepositoryContract('FakeRequestRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeRequestRepositoryContract(name, () => harness(open));
}
