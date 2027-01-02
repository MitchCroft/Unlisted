import { createHash } from 'node:crypto';
import { asAccountId, asReplyId, asRequestRef, isMeaningWord, standingOf } from '@unlisted/core';
import type {
  AnswerInTurn,
  LastAnswer,
  MeaningToSave,
  RequestRef,
  SaidMeaning,
  Standing,
} from '@unlisted/core';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type MeaningColumns = Pick<
  typeof schema.reply.$inferSelect,
  'meaning' | 'meaningBy' | 'meaningAt' | 'meaningChecksum'
>;
/** As they are stored, whatever that is. Times are dates. */
export type MeaningValues = Readonly<Record<keyof MeaningColumns, unknown>>;
export type RawAnswerRow = MeaningValues &
  Readonly<Record<'id' | 'requestRef' | 'number' | 'class', unknown>>;

const sum = (...parts: readonly unknown[]): string =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

/**
 * The first part shows when the reply or the request is not the one that somebody spoke about: a reminder would
 * go to that company then. Whoever changes the form has to accept the old one too.
 */
const checksumOf = (personId: string, ref: unknown, id: unknown, meaning: unknown): string =>
  `${sum(personId, ref, id)}.${sum(personId, ref, id, meaning)}`;

const isSaid = ({ meaning, meaningChecksum }: MeaningValues): boolean =>
  (meaning ?? null) !== null || (meaningChecksum ?? null) !== null;

export const meaningColumns = (
  personId: string,
  { at, by, meaning, ref, replyId }: MeaningToSave,
): MeaningColumns => ({
  meaning,
  meaningBy: by,
  meaningAt: at,
  meaningChecksum: checksumOf(personId, ref, replyId, meaning),
});
export const NOTHING_SAID: MeaningColumns = {
  meaning: null,
  meaningBy: null,
  meaningAt: null,
  meaningChecksum: null,
};

/** What somebody said about a reply, `damaged` when nobody can tell, and undefined when nobody did. */
export function saidIn(
  personId: string,
  row: MeaningValues & Readonly<Record<'id' | 'requestRef', unknown>>,
): SaidMeaning | 'damaged' | undefined {
  if (!isSaid(row)) return undefined;
  const { id, meaning, meaningAt: at, meaningBy: by, meaningChecksum, requestRef } = row;
  const isWhole = meaningChecksum === checksumOf(personId, requestRef, id, meaning);
  if (!isWhole || !isMeaningWord(meaning)) return 'damaged';
  return {
    meaning,
    by: typeof by === 'string' ? asAccountId(by) : undefined,
    at: at instanceof Date && !Number.isNaN(at.getTime()) ? at : undefined,
  };
}

/** Somebody said something, and nobody can tell about which request. */
export const isAboutNobodyKnows = (personId: string, row: RawAnswerRow): boolean => {
  const { id, meaningChecksum, requestRef } = row;
  if (!isSaid(row)) return false;
  return (
    typeof meaningChecksum !== 'string' ||
    typeof requestRef !== 'string' ||
    !meaningChecksum.startsWith(`${sum(personId, requestRef, id)}.`)
  );
};

export const toAnswer = (personId: string, row: RawAnswerRow): AnswerInTurn => ({
  id: asReplyId(String(row.id)),
  ref: asRequestRef(String(row.requestRef)),
  kind: typeof row.class === 'string' ? row.class : undefined,
  number: typeof row.number === 'number' ? row.number : undefined,
  said: saidIn(personId, row),
});

/** Where each request stands by what somebody said about its answers. */
export function standingsOf(
  personId: string,
  rows: readonly RawAnswerRow[],
): {
  readonly standings: ReadonlyMap<RequestRef, Standing>;
  readonly answers: ReadonlyMap<RequestRef, LastAnswer>;
  readonly isDamaged: boolean;
} {
  const byRef = new Map<RequestRef, AnswerInTurn[]>();
  for (const row of rows) {
    if (typeof row.requestRef !== 'string') continue;
    const answer = toAnswer(personId, row);
    byRef.set(answer.ref, [...(byRef.get(answer.ref) ?? []), answer]);
  }
  const standings = new Map([...byRef].map(([ref, its]) => [ref, standingOf(its)]));
  const answers = new Map(
    [...standings].flatMap(([ref, { last }]) => (last === undefined ? [] : [[ref, last] as const])),
  );
  return { standings, answers, isDamaged: rows.some((row) => isAboutNobodyKnows(personId, row)) };
}
