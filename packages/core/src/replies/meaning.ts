import type { AccountId, RequestRef } from '../ids.js';
import { whatReplyNeeds, type ReplyId } from './reply.js';

/**
 * What a person can say that an answer of a company means, when the app cannot tell (#523). It counts for this
 * one answer of this one request. Nothing is matched with it, and the removal tool is not told.
 */
export const MEANINGS = ['deleted', 'nothing', 'details', 'refused'] as const;
export type Meaning = (typeof MEANINGS)[number];

/** `not-sure` takes back what somebody said before. */
export const MEANING_WORDS = [...MEANINGS, 'not-sure'] as const;
export type MeaningWord = (typeof MEANING_WORDS)[number];
export const isMeaningWord = (value: unknown): value is MeaningWord =>
  MEANING_WORDS.some((each) => each === value);

/** What somebody said, as it is kept beside the reply. It is never the word of the company. */
export interface SaidMeaning {
  readonly meaning: MeaningWord;
  /** Undefined when that is damaged. */
  readonly by: AccountId | undefined;
  readonly at: Date | undefined;
}

/** After these, no reminder goes to the company: what it was asked for is over, or it has said no. */
const ENDS_IT: ReadonlySet<MeaningWord> = new Set<MeaningWord>(['deleted', 'nothing', 'refused']);

/** One answer of a company, as it is needed to tell where the request stands. */
export interface AnswerInTurn {
  readonly id: ReplyId;
  readonly ref: RequestRef;
  /** Undefined when it is damaged. */
  readonly kind: string | undefined;
  /** Counts up as the app stores them. Undefined when it is damaged. */
  readonly number: number | undefined;
  readonly said: SaidMeaning | 'damaged' | undefined;
}

/** The company refuses, or wants more before it does anything. The removal tool answers both, while it can. */
export type Wants = 'refused' | 'more';
const WANTS: ReadonlyMap<string, Wants> = new Map([
  ['refused', 'refused'],
  ['wants_id', 'more'],
  ['wants_details', 'more'],
]);

/** The newest answer of a request that is more than a receipt. Only about this one can somebody say something. */
export interface LastAnswer {
  readonly id: ReplyId;
  /** The app can tell what it means. */
  readonly isClear: boolean;
  /** What a clear one wants that is no result. */
  readonly wants?: Wants;
  /** What somebody said that it means, and did not take back. */
  readonly said?: SaidMeaning & { readonly meaning: Meaning };
}

export interface Standing {
  readonly last: LastAnswer | undefined;
  /** Why no reminder goes. Undefined when one may go. */
  readonly keptBack:
    { readonly reason: 'said' | 'unclear'; readonly since: Date | undefined } | undefined;
}

/** A mail that says nothing about where the request stands: a receipt, or one that came back. */
const SAYS_NOTHING: ReadonlySet<string> = new Set(['received', 'bounced']);

/**
 * Whether an answer of this kind is one of which a person can say what it means. A link to open is none: it
 * only waits to be read, and changes nothing about what was said.
 */
export const canHaveMeaning = (kind: string): boolean => whatReplyNeeds(kind) === 'reading';
const isClear = (kind: string): boolean =>
  whatReplyNeeds(kind) === 'nothing' && !SAYS_NOTHING.has(kind);

/**
 * Where a request stands by what somebody said about its answers.
 *
 * The order is the one in which the app stored them: the sender writes the date of a mail, and an answer that
 * comes late was not there when somebody said something. An answer with a meaning ends what was said before. One
 * that is not clear either does not, so reminders stay back until somebody says what that one means.
 */
export function standingOf(answers: readonly AnswerInTurn[]): Standing {
  // One without a place goes first, where it ends nothing that somebody said.
  const inTurn = [...answers].sort((a, b) => (a.number ?? 0) - (b.number ?? 0));
  let standing: Standing = { last: undefined, keptBack: undefined };
  for (const { id, kind, said } of inTurn) {
    if (kind !== undefined && canHaveMeaning(kind)) {
      standing = { last: lastOf(id, said), keptBack: keptBackBy(said, standing) };
    } else if (said !== undefined) {
      // Nobody can have said something about one of this kind, so the kind is damaged.
      standing = { ...standing, keptBack: keptBackBy(said, standing) };
    } else if (kind !== undefined && isClear(kind)) {
      const wants = WANTS.get(kind);
      const last = { id, isClear: true, ...(wants === undefined ? {} : { wants }) };
      standing = { last, keptBack: undefined };
    }
  }
  return standing;
}

function keptBackBy(
  said: AnswerInTurn['said'],
  { keptBack }: Pick<Standing, 'keptBack'>,
): Standing['keptBack'] {
  if (said === undefined) return keptBack;
  if (said === 'damaged') return { reason: 'unclear', since: undefined };
  return ENDS_IT.has(said.meaning) ? { reason: 'said', since: said.at } : undefined;
}

function lastOf(id: ReplyId, said: AnswerInTurn['said']): LastAnswer {
  const meaning =
    typeof said === 'object' ? MEANINGS.find((each) => each === said.meaning) : undefined;
  return {
    id,
    isClear: false,
    ...(meaning !== undefined && typeof said === 'object' ? { said: { ...said, meaning } } : {}),
  };
}
