import { createHash } from 'node:crypto';
import { asRequestRef } from '@unlisted/core';
import type { KeptBack, KeptBackReason, KeptBackReminder, RequestRef } from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

type KeptBackRow = typeof schema.reminderKeptBack.$inferSelect;

/** As it is stored, whatever that is. */
export interface RawKeptBackRow {
  readonly requestRef: unknown;
  readonly reason: unknown;
  readonly since: Date | undefined;
  readonly checksum: unknown;
}

/** Those at the top say more, when there are several for one request. */
const REASONS: Readonly<Record<KeptBackReason, number>> = { 'left-out': 0, unclear: 1 };
const isReason = (value: unknown): value is KeptBackReason =>
  typeof value === 'string' && Object.hasOwn(REASONS, value);

/** Whoever changes the form has to accept the old one too: every row that is there has it. */
const checksumOf = (personId: string, ref: string): string =>
  createHash('sha256')
    .update(JSON.stringify([personId, ref]))
    .digest('base64url');

export const keptBackRow = (
  personId: string,
  ref: string,
  reason: KeptBackReason,
  since: Date,
): KeptBackRow => ({
  ...{ personId, requestRef: ref, reason, since },
  checksum: checksumOf(personId, ref),
});

/** A reason that is damaged, or from a newer version, still keeps the reminder back. */
export function toKeptBack(personId: string, rows: readonly RawKeptBackRow[]): KeptBack {
  const requests = new Map<RequestRef, KeptBackReminder>();
  const damaged = new Set<string>();
  for (const { checksum, reason: stored, requestRef, since } of rows) {
    if (typeof requestRef !== 'string' || checksum !== checksumOf(personId, requestRef)) {
      damaged.add('reminder_kept_back.request_ref');
      continue;
    }
    const ref = asRequestRef(requestRef);
    const reason = isReason(stored) ? stored : 'unclear';
    const before = requests.get(ref);
    if (before !== undefined && REASONS[before.reason] <= REASONS[reason]) continue;
    const isTime = since !== undefined && !Number.isNaN(since.getTime());
    requests.set(ref, { reason, since: isTime ? since : undefined });
  }
  return { requests, damaged: [...damaged] };
}

/**
 * The rows of a person once the reminder of `ref` may go, or undefined when none was kept back. What was
 * damaged is about one of the other requests, so each of them is kept back in its place.
 */
export function rowsWithout(
  personId: string,
  rows: readonly RawKeptBackRow[],
  ref: RequestRef,
  others: readonly RequestRef[],
  now: Date,
): KeptBackRow[] | undefined {
  const { damaged, requests } = toKeptBack(personId, rows);
  if (damaged.length === 0 && !requests.has(ref)) return undefined;
  const left = new Map(requests);
  if (damaged.length > 0) {
    for (const other of others) {
      if (!left.has(other)) left.set(other, { reason: 'unclear', since: now });
    }
  }
  left.delete(ref);
  return [...left].map(([other, { reason, since }]) =>
    keptBackRow(personId, other, reason, since ?? now),
  );
}
