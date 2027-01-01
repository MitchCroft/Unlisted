import { FIRST_ENTRIES, removableBefore } from '@unlisted/core';
import type {
  AuditEntryId,
  AuditPage,
  AuditRepository,
  AuditTrail,
  Clock,
  NewAuditEntry,
  PersonId,
  RefusedSignIns,
  WhoseTrail,
} from '@unlisted/core';
import { and, desc, eq, gte, lt, lte, sql } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { auditEvent } from '../schema/postgres.js';
import {
  belongsTo,
  comesAfter,
  isEntryOf,
  isRefusedSignIn,
  refusedColumns,
  toRefused,
  type AuditTable,
} from './audit-query.js';
import { toPage, toRow, toTrail } from './audit-row.js';

const { id, personId, accountId, action, details, occurredAt } = auditEvent;
const COLUMNS = { id, accountId, action, details, occurredAt };

// Nothing is made a number before it is known to be one: that would fail for the whole query.
const times = sql`case when jsonb_typeof(${details} -> 'times') = 'number' then (${details} ->> 'times')::numeric end`;
const TABLE: AuditTable = {
  table: auditEvent,
  accountInDetails: sql`${details} ->> 'account'`,
  timesInDetails: sql`case when ${times} >= 0 and ${times} = trunc(${times}) then ${times} end`,
};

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
      .select(COLUMNS)
      .from(auditEvent)
      .where(eq(personId, person))
      .orderBy(desc(occurredAt), desc(id));
    return toTrail(person, rows);
  }

  async page(
    whose: WhoseTrail,
    limit: number,
    after?: AuditEntryId,
  ): Promise<AuditPage | undefined> {
    if (after !== undefined) {
      const isTheirs = isEntryOf(TABLE, whose, after);
      const [found] = await this.db
        .select({ one: sql`1` })
        .from(auditEvent)
        .where(isTheirs);
      if (found === undefined) return undefined;
    }
    const person = 'person' in whose ? whose.person : undefined;
    return toPage(person, limit, async (most) => {
      const rows = await this.db
        .select(COLUMNS)
        .from(auditEvent)
        .where(
          and(
            belongsTo(TABLE, whose),
            after === undefined ? undefined : comesAfter(TABLE, whose, after),
          ),
        )
        .orderBy(desc(occurredAt), desc(auditEvent.id))
        .limit(most);
      return rows;
    });
  }

  async countRefusedSignIns(since?: Date): Promise<RefusedSignIns> {
    const [row] = await this.db
      .select(refusedColumns(TABLE))
      .from(auditEvent)
      .where(and(isRefusedSignIn(TABLE), since === undefined ? undefined : gte(occurredAt, since)));
    return toRefused(row);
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
