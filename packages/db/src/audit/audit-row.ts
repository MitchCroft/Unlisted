import { asAccountId, asAuditEntryId, checkAuditEntry } from '@unlisted/core';
import type {
  AuditDetails,
  AuditEntry,
  AuditEntryId,
  AuditLine,
  AuditPage,
  AuditTrail,
  NewAuditEntry,
  PersonId,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type AuditRow = typeof schema.auditEvent.$inferInsert;

/** Whatever is in the columns that a list reads. Times are dates, and details are no JSON text any more. */
export type AuditValues = Readonly<
  Record<'id' | 'accountId' | 'action' | 'details' | 'occurredAt', unknown>
>;

/** The row to add. Fails when the entry could hold more than it may. */
export function toRow(entry: NewAuditEntry, occurredAt: Date): AuditRow {
  checkAuditEntry(entry);
  const { id, personId = null, accountId = null, action, details } = entry;
  // A copy, because JSON asks an object first whether it has a text of its own.
  return { id, personId, accountId, action, details: { ...details }, occurredAt };
}

const isText = (value: unknown): value is string => typeof value === 'string';
/** Postgres has a time that never comes, and one before all others. */
const isTime = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());
/** Only the types: what an entry may hold can be another rule by the time it is read. */
const isDetails = (value: unknown): value is AuditDetails =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.values(value).every((each) => ['string', 'number', 'boolean'].includes(typeof each));

/** The entry, or the column that the app cannot have written like that. */
function toEntry(personId: PersonId | undefined, row: AuditValues): AuditEntry | string {
  const { id, accountId, action, details, occurredAt } = row;
  if (!isText(id)) return 'id';
  if (accountId !== null && !isText(accountId)) return 'account_id';
  if (!isText(action)) return 'action';
  if (!isDetails(details)) return 'details';
  if (!isTime(occurredAt)) return 'occurred_at';
  return {
    id: asAuditEntryId(id),
    personId,
    accountId: accountId === null ? undefined : asAccountId(accountId),
    action,
    details,
    occurredAt,
  };
}

const idIn = ({ id }: AuditValues): AuditEntryId | undefined =>
  isText(id) ? asAuditEntryId(id) : undefined;

/** One damaged row hides no other. */
export function toTrail(personId: PersonId, rows: readonly AuditValues[]): AuditTrail {
  const lines = rows.map((row) => toLine(personId, row));
  return {
    entries: lines.flatMap((line) => (line.kind === 'entry' ? [line.entry] : [])),
    damaged: lines.flatMap((line) => (line.kind === 'damaged' ? [line.damage] : [])),
  };
}

function toLine(personId: PersonId | undefined, row: AuditValues): AuditLine {
  const entry = toEntry(personId, row);
  if (typeof entry !== 'string') return { kind: 'entry', entry };
  const { occurredAt } = row;
  return {
    kind: 'damaged',
    damage: { id: idIn(row), place: `audit_event.${entry}` },
    occurredAt: isTime(occurredAt) ? occurredAt : undefined,
  };
}

/**
 * `newest` gives so many of the rows that the page begins with. The next page begins after an id, so a page
 * ends with an entry whose id can be read. It is shorter for that, or longer where no id on it can be read.
 */
export async function toPage(
  personId: PersonId | undefined,
  limit: number,
  newest: (limit: number) => Promise<readonly AuditValues[]>,
): Promise<AuditPage> {
  const rows = await newest(limit + 1);
  const lines = (shown: readonly AuditValues[]) => shown.map((row) => toLine(personId, row));
  if (rows.length <= limit) return { lines: lines(rows), next: undefined };
  const last = rows.slice(0, limit).findLastIndex((row) => idIn(row) !== undefined);
  const end = rows[last];
  if (end === undefined) return toPage(personId, limit * 2, newest);
  return { lines: lines(rows.slice(0, last + 1)), next: idIn(end) };
}
