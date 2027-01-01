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
import { and, desc, eq, gte, lt, lte, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import {
  belongsTo,
  comesAfter,
  isEntryOf,
  isRefusedSignIn,
  refusedColumns,
  toRefused,
  type AuditTable,
} from './audit-query.js';
import { toPage, toRow, toTrail, type AuditValues } from './audit-row.js';

const { auditEvent } = schema;
const { occurredAt } = auditEvent;

/**
 * SQLite stores any type of value in any column, and Drizzle then fails for the whole query. So the
 * columns are read as they are, and `audit-row.ts` checks each row by itself.
 */
const asStored = (column: Column): SQL => sql<unknown>`${column}`;

const COLUMNS = {
  id: asStored(auditEvent.id),
  accountId: asStored(auditEvent.accountId),
  action: asStored(auditEvent.action),
  details: asStored(auditEvent.details),
  occurredAt: asStored(occurredAt),
};

/** SQLite fails for the whole query when it looks into something that is no JSON. */
const ifJson = (value: SQL): SQL =>
  sql`case when typeof(${auditEvent.details}) = 'text' and json_valid(${auditEvent.details}) then ${value} end`;
const inDetails = (name: string): SQL => sql`json_extract(${auditEvent.details}, ${`$.${name}`})`;

const TABLE: AuditTable = {
  table: auditEvent,
  accountInDetails: ifJson(inDetails('account')),
  timesInDetails: ifJson(
    sql`case when typeof(${inDetails('times')}) = 'integer' and ${inDetails('times')} >= 0 then ${inDetails('times')} end`,
  ),
};

/** What the driver gives for `COLUMNS`. */
type StoredRow = Readonly<Record<keyof typeof COLUMNS, unknown>>;
const toValues = (row: StoredRow): AuditValues => ({
  ...row,
  details: parsed(row.details),
  occurredAt: typeof row.occurredAt === 'number' ? new Date(row.occurredAt) : undefined,
});

export class SqliteAuditRepository implements AuditRepository {
  constructor(
    private readonly db: BetterSQLite3Database<typeof schema>,
    private readonly clock: Clock,
  ) {}

  async add(entry: NewAuditEntry): Promise<void> {
    await this.db.insert(auditEvent).values(toRow(entry, this.clock.now()));
  }

  async list(personId: PersonId): Promise<AuditTrail> {
    const rows = await this.db
      .select(COLUMNS)
      .from(auditEvent)
      .where(eq(auditEvent.personId, personId))
      .orderBy(desc(occurredAt), desc(auditEvent.id));
    return toTrail(personId, rows.map(toValues));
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
      return rows.map(toValues);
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
    const { changes } = await this.db
      .delete(auditEvent)
      .where(and(gte(occurredAt, FIRST_ENTRIES), lt(occurredAt, before)));
    return changes;
  }
}

function parsed(json: unknown): unknown {
  try {
    return typeof json === 'string' ? (JSON.parse(json) as unknown) : undefined;
  } catch {
    // JavaScript would quote the text.
    return undefined;
  }
}
