import { FakeAuditRepository, FakeClock } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import { testDatabases } from '../requests/test-support.js';
import type { openTestSqlite } from '../test-support.js';
import {
  START,
  describeAuditRepositoryContract,
  type AuditRepositoryHarness,
} from './audit-repository-contract.js';
import { describeAuditPagesContract } from './audit-pages-contract.js';
import { createAuditRepository } from './index.js';

async function harness(open: typeof openTestSqlite): Promise<AuditRepositoryHarness> {
  const { db, schema, ...database } = await open();
  const { auditEvent } = schema;
  const clock = new FakeClock(START);
  return {
    repository: createAuditRepository({ db, schema, ...database }, clock),
    clock,
    // As a whole new row, because the database refuses any change.
    damage: async (id) => {
      const its = sql`${auditEvent.id} = ${id}`;
      const [row] = await db.select().from(auditEvent).where(its);
      if (row === undefined) throw new Error('There is no such entry');
      await db.delete(auditEvent).where(its);
      await db.insert(auditEvent).values({ ...row, details: sql`'["marker"]'` });
    },
    close: () => database.close(),
  };
}

function fakeHarness(): AuditRepositoryHarness {
  const clock = new FakeClock(START);
  const repository = new FakeAuditRepository(clock);
  return {
    repository,
    clock,
    damage: (id) => {
      repository.damage(id);
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

describeAuditRepositoryContract('FakeAuditRepository', () => Promise.resolve(fakeHarness()));
describeAuditPagesContract('FakeAuditRepository', () => Promise.resolve(fakeHarness()));
for (const [name, open] of testDatabases()) {
  describeAuditRepositoryContract(name, () => harness(open));
  describeAuditPagesContract(name, () => harness(open));
}
