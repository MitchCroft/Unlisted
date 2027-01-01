import type { AuditEntryId, RefusedSignIns, WhoseTrail } from '@unlisted/core';
import { sql, type Column, type SQL } from 'drizzle-orm';
import type * as postgres from '../schema/postgres.js';
import type * as sqlite from '../schema/sqlite.js';

/** What the queries for a page say in both databases. Only how they look into the details is different. */
export interface AuditTable {
  readonly table: typeof sqlite.auditEvent | typeof postgres.auditEvent;
  /** The id in `details.account`. Null where there is none, also when the details are damaged. */
  readonly accountInDetails: SQL;
  /** The number in `details.times`. Null when that is not a whole number from 0 on. */
  readonly timesInDetails: SQL;
}

/** Which entries these are. Each query for a page has to ask for it, whatever else it asks. */
export function belongsTo({ table, accountInDetails }: AuditTable, whose: WhoseTrail): SQL {
  const isIt = (column: Column, id: string): SQL => sql`${column} = ${id}`;
  return 'person' in whose
    ? isIt(table.personId, whose.person)
    : sql`(${table.personId} is null and (${isIt(table.accountId, whose.account)} or ${accountInDetails} = ${whose.account}))`;
}

/** That one entry, if it is one of theirs. */
export const isEntryOf = (its: AuditTable, whose: WhoseTrail, id: AuditEntryId): SQL =>
  sql`(${its.table.id} = ${id} and ${belongsTo(its, whose)})`;

/**
 * Those that come after this entry in the order of a page. The database compares with what it has stored, so
 * that also works after an entry with a damaged time. Nothing comes after one that is not theirs.
 */
export function comesAfter(its: AuditTable, whose: WhoseTrail, id: AuditEntryId): SQL {
  const { table } = its;
  const place = sql`${table.occurredAt}, ${table.id}`;
  return sql`(${place}) < (select ${place} from ${table} where ${isEntryOf(its, whose, id)})`;
}

export const isRefusedSignIn = ({ table }: AuditTable): SQL =>
  sql`${table.action} in ('login-refused', 'login-refused-to-account')`;

export const refusedColumns = ({
  timesInDetails,
}: AuditTable): Record<keyof RefusedSignIns, SQL> => ({
  times: sql`coalesce(sum(${timesInDetails}), 0)`,
  damaged: sql`count(*) - count(${timesInDetails})`,
});

/** Postgres gives a large number as text. */
export const toRefused = (
  row: Readonly<Record<keyof RefusedSignIns, unknown>> | undefined,
): RefusedSignIns => ({ times: Number(row?.times ?? 0), damaged: Number(row?.damaged ?? 0) });
