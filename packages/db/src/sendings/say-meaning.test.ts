import type { PersonId } from '@unlisted/core';
import {
  FakeAuditRepository,
  FakeJobRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  FakeSendingRepository,
} from '@unlisted/testing';
import { eq } from 'drizzle-orm';
import { createAuditRepository } from '../audit/index.js';
import { createJobRepository } from '../jobs/index.js';
import { createReplyRepository } from '../replies/index.js';
import { createRequestRepository } from '../requests/index.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { APP, type openTestSqlite } from '../test-support.js';
import { createSendingRepository } from './index.js';
import { describeSayMeaningContract, type SayMeaningHarness } from './say-meaning-contract.js';
import { SENDING_PEOPLE, VERSION } from './sending-repository-contract.js';

async function harness(open: typeof openTestSqlite): Promise<SayMeaningHarness> {
  const database = await open();
  const { db, schema, close } = database;
  await seedPeople(database, SENDING_PEOPLE);
  await db.update(schema.person).set({ profileVersion: VERSION });
  return {
    sendings: createSendingRepository(database, APP.clock),
    requests: createRequestRepository(database),
    replies: createReplyRepository(database),
    jobs: createJobRepository(database),
    audit: createAuditRepository(database, APP.clock),
    damageMeaning: async (id) => {
      const { reply } = schema;
      await db.update(reply).set({ meaningChecksum: 'marker' }).where(eq(reply.id, id));
    },
    close,
  };
}

function fakeHarness(): SayMeaningHarness {
  const ids = SENDING_PEOPLE.map(([id]) => id);
  const [jobs, audit] = [new FakeJobRepository(), new FakeAuditRepository(APP.clock)];
  const replies = new FakeReplyRepository(ids);
  const requests = new FakeRequestRepository(ids, replies);
  const people = {
    find: (id: PersonId) =>
      Promise.resolve(ids.includes(id) ? { profileVersion: VERSION } : undefined),
  };
  return {
    sendings: new FakeSendingRepository({ people, jobs, requests, audit, replies }),
    ...{ requests, replies, jobs, audit },
    damageMeaning: (id) => {
      replies.damageMeaning(id);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeSayMeaningContract('FakeSendingRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeSayMeaningContract(name, () => harness(open));
}
