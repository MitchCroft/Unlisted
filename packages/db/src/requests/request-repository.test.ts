import type { PersonId } from '@unlisted/core';
import { FakeRequestRepository } from '@unlisted/testing';
import { and, eq, sql } from 'drizzle-orm';
import type { openTestSqlite } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { keptBackRow } from './kept-back-row.js';
import {
  CONTRACT_PEOPLE,
  describeRequestRepositoryContract,
  type RequestRepositoryHarness,
} from './request-repository-contract.js';
import { seedPeople, testDatabases } from './test-support.js';

async function harness(open: typeof openTestSqlite): Promise<RequestRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  const { auditEvent, letter, person, readModel, reminderKeptBack, requestView, untoldNews } =
    schema;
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
    auditIds: async (personId) => {
      const rows = await db.select().from(auditEvent).where(eq(auditEvent.personId, personId));
      return rows.map(({ id }) => id);
    },
    damageNews: async (id) => {
      await db
        .update(untoldNews)
        .set({ happened: sql`'"marker"'` })
        .where(eq(untoldNews.id, id));
    },
    keepBack: async (personId, ref, reason, since) => {
      await db.insert(reminderKeptBack).values(keptBackRow(personId, ref, reason, since));
    },
    keptBackRows: async (personId) => {
      const its = eq(reminderKeptBack.personId, personId);
      const rows = await db.select().from(reminderKeptBack).where(its);
      return rows.map(({ requestRef, reason }) => `${requestRef} ${reason}`).sort();
    },
    damageKeptBack: async (personId, ref, what) => {
      const damage = {
        reference: { requestRef: 'marker' },
        checksum: { checksum: 'marker' },
        reason: { reason: 'marker' },
      };
      const its = and(
        eq(reminderKeptBack.personId, personId),
        eq(reminderKeptBack.requestRef, ref),
      );
      await db.update(reminderKeptBack).set(damage[what]).where(its);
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
    auditIds: (personId) =>
      Promise.resolve(
        repository.audited.flatMap((entry) => (entry.personId === personId ? [entry.id] : [])),
      ),
    damageNews: (id) => {
      repository.damageNews(id);
      return Promise.resolve();
    },
    keepBack: (personId, ref, reason, since) => {
      repository.keepBack(personId, [ref], since, reason);
      return Promise.resolve();
    },
    keptBackRows: (personId) => Promise.resolve(repository.keptBackRows(personId)),
    damageKeptBack: (personId, ref, what) => {
      repository.damageKeptBack(personId, ref, what);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeRequestRepositoryContract('FakeRequestRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeRequestRepositoryContract(name, () => harness(open));
}
