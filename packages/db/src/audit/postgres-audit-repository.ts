import { FIRST_ENTRIES, removableBefore } from '@unlisted/core';
import type {
  AuditPage,
  AuditRepository,
  AuditTrail,
  Clock,
  NewAuditEntry,
  PersonId,
  RefusedSignIns,
} from '@unlisted/core';
import { and, desc, eq, gte, lt, lte } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { auditEvent } from '../schema/postgres.js';
import { toRow, toTrail } from './audit-row.js';

const { id, personId, accountId, action, details, occurredAt } = auditEvent;

export class PostgresAuditRepository implements AuditRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  async add(entry: NewAuditEntry): Promise<void> {
    await this.db.insert(auditEvent).values(toRow(entry, this.clock.now()));
  }

  async list(person: PersonId): Promise<AuditTrail> {
    const rows = await this.db
      .select({ id, accountId, action, details, occurredAt })
      .from(auditEvent)
      .where(eq(personId, person))
      .orderBy(desc(occurredAt), desc(id));
    return toTrail(person, rows);
  }

  page(): Promise<AuditPage | undefined> {
    return Promise.resolve({ lines: [], next: undefined });
  }

  countRefusedSignIns(): Promise<RefusedSignIns> {
    return Promise.resolve({ times: 0, damaged: 0 });
  }

  async removeOlderThan(days: number): Promise<number> {
    const before = await removableBefore(days, this.clock.now(), async (until) => {
      const [newest] = await this.db
        .select({ occurredAt })
        .from(auditEvent)
        .where(and(gte(occurredAt, FIRST_ENTRIES), lte(occurredAt, until)))
        .orderBy(desc(occurredAt))
        .limit(1);
      return newest?.occurredAt;
    });
    if (before === undefined) return 0;
    const old = and(gte(occurredAt, FIRST_ENTRIES), lt(occurredAt, before));
    return this.db.transaction(
      async (tx) => (await tx.delete(auditEvent).where(old).returning({ id })).length,
      // With a stricter level, which an operator can choose, two that remove at once would fail.
      { isolationLevel: 'read committed' },
    );
  }
}
