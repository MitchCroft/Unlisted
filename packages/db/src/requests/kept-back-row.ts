import { createHash } from 'node:crypto';
import { asRequestRef } from '@unlisted/core';
import type { KeptBack, KeptBackReason, KeptBackReminder, RequestRef } from '@unlisted/core';
import {
  isAboutNobodyKnows,
  saidIn,
  standingsOf,
  type RawAnswerRow,
} from '../replies/meaning-row.js';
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
const REASONS: Readonly<Record<KeptBackReason, number>> = {
  'left-out': 0,
  said: 1,
  unclear: 2,
};
const isReason = (value: unknown): value is KeptBackReason =>
  typeof value === 'string' && Object.hasOwn(REASONS, value);

/** What an undo takes away: that the person set it aside, and what stands for it where nobody can tell. */
const UNDONE: ReadonlySet<string> = new Set<KeptBackReason>(['left-out', 'unclear']);

const sum = (...parts: readonly string[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

/** Whoever changes the form has to accept the old one too: every row that is there has it. */
const checksumOf = (personId: string, ref: string, reason: string): string =>
  `${sum(personId, ref)}.${sum(personId, ref, reason)}`;

/** The reason can be one that only a later version knows. */
export const keptBackRow = (
  personId: string,
  ref: string,
  reason: string,
  since: Date,
): KeptBackRow => ({
  ...{ personId, requestRef: ref, reason, since },
  checksum: checksumOf(personId, ref, reason),
});

interface ReadRow {
  readonly ref: RequestRef;
  /** `unclear` where it is damaged, and as it is stored where it is whole, whether this version knows it or not. */
  readonly reason: string;
  readonly since: Date | undefined;
}

/** Undefined where nobody can tell which request it is about. */
function readRow(
  personId: string,
  { checksum, reason, requestRef, since }: RawKeptBackRow,
): ReadRow | undefined {
  if (typeof requestRef !== 'string' || typeof checksum !== 'string') return undefined;
  if (!checksum.startsWith(`${sum(personId, requestRef)}.`)) return undefined;
  const isWhole =
    typeof reason === 'string' && checksum === checksumOf(personId, requestRef, reason);
  const isTime = since !== undefined && !Number.isNaN(since.getTime());
  return {
    ref: asRequestRef(requestRef),
    reason: isWhole ? reason : 'unclear',
    since: isTime ? since : undefined,
  };
}

/**
 * A reason that is damaged, or from a newer version, still keeps the reminder back. What somebody said about the
 * answers of a company is a reason of its own, worked out anew each time, so neither takes the other away.
 */
export function toKeptBack(
  personId: string,
  rows: readonly RawKeptBackRow[],
  /** Every stored reply of the person. */
  answerRows: readonly RawAnswerRow[],
): KeptBack {
  const requests = new Map<RequestRef, KeptBackReminder>();
  const damaged = new Set<string>();
  for (const row of rows) {
    const read = readRow(personId, row);
    if (read === undefined) {
      damaged.add('reminder_kept_back.request_ref');
      continue;
    }
    const { ref, since } = read;
    // `said` is never stored here.
    const reason = isReason(read.reason) && read.reason !== 'said' ? read.reason : 'unclear';
    add(requests, ref, { reason, since });
  }
  const { answers, isDamaged, standings } = standingsOf(personId, answerRows);
  for (const [ref, { keptBack }] of standings) if (keptBack) add(requests, ref, keptBack);
  if (isDamaged) damaged.add('reply.meaning_checksum');
  return { requests, damaged: [...damaged], ...(answers.size === 0 ? {} : { answers }) };
}

function add(
  requests: Map<RequestRef, KeptBackReminder>,
  ref: RequestRef,
  kept: KeptBackReminder,
): void {
  const before = requests.get(ref);
  if (before !== undefined && REASONS[before.reason] <= REASONS[kept.reason]) return;
  requests.set(ref, kept);
}

/** The ids of replies about which somebody said something that is damaged, once `ref` is undone. */
export const meaningsToForget = (
  personId: string,
  answerRows: readonly RawAnswerRow[],
  ref: RequestRef,
): readonly string[] =>
  answerRows.flatMap((row) =>
    saidIn(personId, row) === 'damaged' &&
    (row.requestRef === ref || isAboutNobodyKnows(personId, row)) &&
    typeof row.id === 'string'
      ? [row.id]
      : [],
  );

/**
 * The rows of a person once they undo that the reminder of `ref` was set aside, or undefined when it was not.
 * Any other reason for that request stays, and so do all rows of the other requests. What was damaged is about
 * one of those, so each of them is kept back in its place.
 */
export function rowsWithout(
  personId: string,
  rows: readonly RawKeptBackRow[],
  ref: RequestRef,
  others: readonly RequestRef[],
  now: Date,
  answerRows: readonly RawAnswerRow[],
): KeptBackRow[] | undefined {
  const read = rows.map((row) => readRow(personId, row));
  const whole = read.filter((row) => row !== undefined);
  const isUndone = (row: ReadRow): boolean => row.ref === ref && UNDONE.has(row.reason);
  const isDamaged =
    whole.length < read.length || answerRows.some((row) => isAboutNobodyKnows(personId, row));
  const isForgotten = meaningsToForget(personId, answerRows, ref).length > 0;
  if (!isDamaged && !isForgotten && !whole.some(isUndone)) return undefined;
  const left = whole.filter((row) => !isUndone(row));
  const known = new Set(left.map((row) => row.ref));
  const unclear = isDamaged
    ? others
        .filter((other) => other !== ref && !known.has(other))
        .map((other) => ({ ref: other, reason: 'unclear', since: now }))
    : [];
  // Two that are damaged can be the same row by now.
  const byKey = new Map(
    [...left, ...unclear].map((row) => [JSON.stringify([row.ref, row.reason]), row]),
  );
  return [...byKey.values()].map((row) =>
    keptBackRow(personId, row.ref, row.reason, row.since ?? now),
  );
}
