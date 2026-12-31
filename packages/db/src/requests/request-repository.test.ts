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
  const { letter, person, readModel, requestView, untoldNews } = schema;
  await seedPeople(database, CONTRACT_PEOPLE);
  return {
    repository: createRequestRepository(database),
    removePerson: async (personId: PersonId) => {
      await db.delete(person).where(eq(person.id, personId));
    },
    damage: async (personId, what, ref) => {
      const marker = sql`'marker'`;
      if (what === 'request' || what === 'checksum') {
        const its = and(eq(requestView.personId, personId), eq(requestView.requestRef, ref));
        const damaged = what === 'request' ? { reminder: marker } : { checksum: marker };
        await db.update(requestView).set(damaged).where(its);
      } else {
        const its = and(eq(letter.personId, personId), eq(letter.requestRef, ref));
        await db
          .update(letter)
          .set({ kind: marker })
          .where(and(its, eq(letter.status, what)));
      }
    },
    damageMark: async (personId) => {
      await db
        .update(readModel)
        .set({ fingerprint: 'marker' })
        .where(eq(readModel.personId, personId));
    },
    damageNews: async (id) => {
      await db
        .update(untoldNews)
        .set({ happened: sql`'"marker"'` })
        .where(eq(untoldNews.id, id));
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
    damageMark: (personId) => {
      repository.damageMark(personId);
      return Promise.resolve();
    },
    damageNews: (id) => {
      repository.damageNews(id);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeRequestRepositoryContract('FakeRequestRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeRequestRepositoryContract(name, () => harness(open));
}
