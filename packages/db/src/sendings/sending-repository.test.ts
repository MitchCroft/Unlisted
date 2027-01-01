import type { PersonId } from '@unlisted/core';
import {
  FakeAuditRepository,
  FakeJobRepository,
  FakePastedAnswerRepository,
  FakeRequestRepository,
  FakeSendingRepository,
} from '@unlisted/testing';
import { and, eq, sql } from 'drizzle-orm';
import { createAuditRepository } from '../audit/index.js';
import { createJobRepository } from '../jobs/index.js';
import { createPastedAnswerRepository } from '../replies/index.js';
import { createRequestRepository } from '../requests/index.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { APP, type openTestSqlite } from '../test-support.js';
import { createSendingRepository } from './index.js';
import {
  SENDING_PEOPLE,
  VERSION,
  describeSendingRepositoryContract,
  type SendingRepositoryHarness,
} from './sending-repository-contract.js';

async function harness(open: typeof openTestSqlite): Promise<SendingRepositoryHarness> {
  const database = await open();
  const { db, schema, close } = database;
  await seedPeople(database, SENDING_PEOPLE);
  await db.update(schema.person).set({ profileVersion: VERSION });
  return {
    sendings: createSendingRepository(database, APP.clock),
    requests: createRequestRepository(database),
    jobs: createJobRepository(database),
    audit: createAuditRepository(database, APP.clock),
    pastedAnswers: createPastedAnswerRepository(database),
    setProfileVersion: async (personId, profileVersion) => {
      await db.update(schema.person).set({ profileVersion }).where(eq(schema.person.id, personId));
    },
    removePerson: async (personId) => {
      await db.delete(schema.person).where(eq(schema.person.id, personId));
    },
    damage: async (sendId) => {
      const { sendingLetter } = schema;
      await db
        .update(sendingLetter)
        .set({ state: sql`'marker'` })
        .where(and(eq(sendingLetter.sendId, sendId), eq(sendingLetter.number, 1)));
    },
    close,
  };
}

function fakeHarness(): SendingRepositoryHarness {
  const versions = new Map<PersonId, number>(SENDING_PEOPLE.map(([id]) => [id, VERSION]));
  const [jobs, audit] = [new FakeJobRepository(), new FakeAuditRepository(APP.clock)];
  const requests = new FakeRequestRepository(versions.keys());
  const people = {
    find: (id: PersonId) => {
      const profileVersion = versions.get(id);
      return Promise.resolve(profileVersion === undefined ? undefined : { profileVersion });
    },
  };
  const pastedAnswers = new FakePastedAnswerRepository(jobs);
  const sendings = new FakeSendingRepository({ people, jobs, requests, audit, pastedAnswers });
  return {
    sendings,
    requests,
    jobs,
    audit,
    pastedAnswers,
    setProfileVersion: (personId, version) => {
      versions.set(personId, version);
      return Promise.resolve();
    },
    removePerson: (personId) => {
      versions.delete(personId);
      requests.deletePerson(personId);
      jobs.removePerson(personId);
      pastedAnswers.removePerson(personId);
      sendings.removePerson(personId);
      return Promise.resolve();
    },
    damage: (sendId) => {
      sendings.damage(sendId);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeSendingRepositoryContract('FakeSendingRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeSendingRepositoryContract(name, () => harness(open));
}
