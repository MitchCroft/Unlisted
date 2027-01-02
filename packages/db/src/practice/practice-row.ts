import {
  ProblemError,
  asPracticeRound,
  isPracticeSignIn,
  type AuditEntry,
  type PracticeRound,
  type PracticeState,
  type PracticeTime,
} from '@unlisted/core';
import { toRow } from '../audit/audit-row.js';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
export type PracticeRow = typeof schema.practiceMode.$inferSelect;

/** What the driver gives for a row. SQLite stores any type of value in any column. */
export type StoredPractice = Readonly<Record<'round' | 'since' | 'side', unknown>>;

/** The row of the real database. Only the copy has another one. */
export const switchedOn = (round: PracticeRound, since: Date): PracticeRow => ({
  ...{ id: 1, round, since },
  side: 'real',
});

/** As the app makes its ids: random, version 4. */
const ROUND = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** What the rows say. Anything that the app cannot have written is no answer, so nobody goes by it. */
export function toState(rows: readonly StoredPractice[]): PracticeState {
  const [row, second] = rows;
  if (row === undefined) return { is: 'off' };
  if (second !== undefined) throw damaged('it has more than one row');
  const { round, since, side } = row;
  if (typeof round !== 'string' || !ROUND.test(round)) throw damaged('practice_mode.round');
  if (!(since instanceof Date) || Number.isNaN(since.getTime())) {
    throw damaged('practice_mode.since');
  }
  if (side !== 'real' && side !== 'copy') throw damaged('practice_mode.side');
  return { is: side === 'real' ? 'on' : 'copy', round: asPracticeRound(round), since };
}

/** Names the place, and never what is there. */
const damaged = (what: string): ProblemError =>
  new ProblemError(
    'PRACTICE-02',
    `The entry about practice mode in the database is damaged (${what}), so Unlisted cannot tell ` +
      'whether practice mode is on',
  );

/** The entries that go over into the real audit trail, each once, and how many do not. */
export function signInRows(
  entries: readonly AuditEntry[],
  time: PracticeTime,
): {
  readonly rows: readonly ReturnType<typeof toRow>[];
  readonly leftOut: number;
} {
  const good = entries.filter((entry) => isPracticeSignIn(entry, time));
  const byId = new Map(good.map((entry) => [entry.id, toRow(entry, entry.occurredAt)]));
  return { rows: [...byId.values()], leftOut: entries.length - good.length };
}

/** A statement can hold only so many values. */
export function inGroups<Item>(items: readonly Item[], size = 500): readonly (readonly Item[])[] {
  const groups = Math.ceil(items.length / size);
  return Array.from({ length: groups }, (_, i) => items.slice(i * size, (i + 1) * size));
}
