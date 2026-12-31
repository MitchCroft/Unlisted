import { asAccountId, asAuditEntryId, checkAuditEntry } from '@unlisted/core';
import type {
  AuditDamage,
  AuditDetails,
  AuditEntry,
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
function toEntry(personId: PersonId, row: AuditValues): AuditEntry | string {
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

/** One damaged row hides no other. */
export function toTrail(personId: PersonId, rows: readonly AuditValues[]): AuditTrail {
  const entries: AuditEntry[] = [];
  const damaged: AuditDamage[] = [];
  for (const row of rows) {
    const entry = toEntry(personId, row);
    if (typeof entry !== 'string') entries.push(entry);
    else {
      const id = isText(row.id) ? asAuditEntryId(row.id) : undefined;
      damaged.push({ id, place: `audit_event.${entry}` });
    }
  }
  return { entries, damaged };
}
