import type { LetterId, UpstreamRecord } from '../ports/upstream.js';
import type { KeptLetter } from '../requests/request.js';
import { storable } from '../requests/stored-text.js';
import { idOf, type SendingEnd } from './end-of-send.js';
import type { SendingYes } from './may-be-sent.js';
import {
  inDoubt,
  letterName,
  type Approval,
  type ApprovedLetter,
  type InDoubt,
  type LetterInDoubt,
  type LetterState,
  type Said,
  type SendEnded,
  type SendingLetter,
} from './sending.js';

/**
 * What changes with what is stored of a send. Every `SendingRepository` decides with these, inside one
 * transaction, so that no two of them can decide differently.
 */

/** What an approval finds, read in the transaction that saves it. */
export interface BeforeApproval {
  /** Undefined when there is no such person. */
  readonly profileVersion: number | undefined;
  readonly listVersion: string;
  /** Whether a letter of any send is in doubt, those of `unfinished` included. */
  readonly isAnyInDoubt: boolean;
  /** Every letter of the person whose question somebody closed with `close-anyway`. */
  readonly closed: readonly ClosedLetter[];
  /** The one send of the person that has not ended, and whether its job waits or runs. */
  readonly unfinished: { readonly isJobOpen: boolean } | undefined;
}

/** It went, or counts as sent, and upstream had it waiting all the same. */
export type ClosedLetter = Pick<ApprovedLetter, 'ref' | 'followUp' | 'fingerprint'>;

/**
 * Of the letters that are to go, those that went before, as the person has said. Another first letter to
 * the same company is the same one, whatever it says by now. A company can ask several times, so of a
 * follow-up only the same words to the same address count.
 */
export const wentBefore = (
  letters: readonly ApprovedLetter[],
  closed: readonly ClosedLetter[],
): readonly ApprovedLetter[] =>
  letters.filter(
    (letter) =>
      letter.part === 'send' &&
      closed.some(
        (each) =>
          letterName(each) === letterName(letter) &&
          (letter.followUp === undefined || each.fingerprint === letter.fingerprint),
      ),
  );

export interface ApprovalDecision {
  readonly result:
    | 'approved'
    /** The person has said that `letters` went, and not that one of them may arrive twice. */
    | 'may-arrive-twice'
    /** Letters are on their way already: a second press, or a second window. */
    | 'on-their-way'
    /** Nobody has said what became of an earlier letter. */
    | 'open-question'
    /** The list or the details are not the ones that were shown any more. */
    | 'look-again'
    | 'no-such-person';
  /** The unfinished send has no job any more. It ends with this approval, as cut off. */
  readonly closesUnfinished: boolean;
  /** Only with `may-arrive-twice`: those that nobody has confirmed. */
  readonly letters: readonly LetterId[];
}

export function decideApproval(
  before: BeforeApproval,
  {
    letters,
    listVersion,
    profileVersion,
  }: Pick<Approval, 'letters' | 'listVersion' | 'profileVersion'>,
  /** The letters of which the person said, on this page, that they may arrive twice. */
  mayArriveTwice: readonly LetterId[],
): ApprovalDecision {
  const { unfinished } = before;
  if (before.profileVersion === undefined) return no('no-such-person');
  if (unfinished?.isJobOpen === true) return no('on-their-way');
  if (before.isAnyInDoubt) {
    return { result: 'open-question', closesUnfinished: unfinished !== undefined, letters: [] };
  }
  const isSame =
    listVersion !== '' &&
    listVersion === before.listVersion &&
    profileVersion === before.profileVersion;
  if (!isSame) return no('look-again');
  const confirmed = new Set(mayArriveTwice.map(letterName));
  const twice = wentBefore(letters, before.closed).filter(
    (letter) => !confirmed.has(letterName(letter)),
  );
  if (twice.length > 0) return { ...no('may-arrive-twice'), letters: twice.map(idOf) };
  return { result: 'approved', closesUnfinished: unfinished !== undefined, letters: [] };
}

const no = (result: ApprovalDecision['result']): ApprovalDecision => ({
  result,
  closesUnfinished: false,
  letters: [],
});

export const cutOff = (at: Date, isBegun: boolean): SendEnded => ({
  at,
  stopped: 'cut-off',
  mayHaveGone: isBegun ? 'any' : 'none',
});

/** A letter that changes its state. */
export interface StateChange<Letter> {
  readonly letter: Letter;
  readonly state: LetterState;
  /** It counts as gone from now on, so it goes into the list of letters that went. */
  readonly isKept: boolean;
}

type Known = Pick<SendingLetter, 'ref' | 'followUp' | 'state'>;

/**
 * What the end of a send changes. An end that comes again changes nothing. One that comes after the send
 * was given up counts for the letters of which nobody knows yet, and for no other: the person may have
 * said something about those. What upstream's record has told already stays in any case.
 */
export function changesAtEnd<Letter extends Known>(
  letters: readonly Letter[],
  { outcomes }: Pick<SendingEnd, 'outcomes'>,
  hasEnded: boolean,
): readonly StateChange<Letter>[] {
  const states = new Map(outcomes.map((each) => [letterName(each), each.state]));
  return letters.flatMap((letter) => {
    const state = states.get(letterName(letter)) ?? 'waits';
    const doubt = inDoubt(letter.state);
    const isTaken = hasEnded
      ? doubt !== undefined && doubt !== 'to-mark' && inDoubt(state) === undefined
      : letter.state !== state && letter.state !== 'went' && letter.state !== 'not-delivered';
    return isTaken ? [{ letter, state, isKept: state === 'went' }] : [];
  });
}

/** What the person can say about a letter in each state, and what it makes of it. */
const AFTER_ANSWER: Readonly<Record<InDoubt, Readonly<Partial<Record<Said, LetterState>>>>> = {
  open: { went: 'to-mark', 'did-not-go': 'waits', 'cannot-tell': 'cannot-tell' },
  // They may have found out since. "Send it again" and "count it as sent" come only after "I cannot tell",
  // so that nobody chooses them for a letter that they never looked for.
  'cannot-tell': {
    went: 'to-mark',
    'did-not-go': 'waits',
    'cannot-tell': 'cannot-tell',
    'send-again': 'waits',
    'count-as-sent': 'to-mark',
  },
  // Once more, when the job that tells upstream has failed. While it is open, nobody can close the question.
  'to-mark': { went: 'to-mark', 'count-as-sent': 'to-mark', 'close-anyway': 'went' },
};

/**
 * What an answer about these letters changes. Undefined when it cannot be given for one of them, and
 * then it changes none: the page that it comes from is out of date.
 */
export function changesByAnswer<Letter extends Known>(
  letters: readonly Letter[],
  about: readonly LetterId[],
  said: Said,
): readonly StateChange<Letter>[] | undefined {
  const byName = new Map(letters.map((letter) => [letterName(letter), letter]));
  const names = new Set(about.map(letterName));
  const changes = [...names].map((name): StateChange<Letter> | undefined => {
    const letter = byName.get(name);
    if (letter === undefined) return undefined;
    const doubt = inDoubt(letter.state);
    const state = doubt && AFTER_ANSWER[doubt][said];
    if (state === undefined) return undefined;
    return { letter, state, isKept: state === 'to-mark' && doubt !== 'to-mark' };
  });
  const known = changes.filter((change) => change !== undefined);
  return names.size > 0 && known.length === names.size ? known : undefined;
}

/** A letter in doubt that upstream's record tells about. */
export interface SettledLetter extends LetterId, Pick<LetterInDoubt, 'sendId'> {
  readonly state: Extract<LetterState, 'went' | 'not-delivered'>;
}

/**
 * The letters in doubt that are not in doubt any more, because of what upstream has written down. Only
 * what the record really says counts. In every other case the person is asked: a letter that is gone from
 * the list can also have been left out.
 */
export function settledBy(
  { requests, waiting }: Pick<UpstreamRecord, 'requests' | 'waiting'>,
  letters: readonly LetterInDoubt[],
): readonly SettledLetter[] {
  const waits = new Set(waiting.map(letterName));
  const byRef = new Map(requests.map((request) => [request.ref, request]));
  const stateOf = (each: LetterInDoubt): SettledLetter['state'] | undefined => {
    if (waits.has(letterName(each))) return undefined;
    if (each.state === 'to-mark') return 'went';
    const [request, letter] = [byRef.get(each.ref), each.letter];
    if (request === undefined || letter === undefined) return undefined;
    if (each.followUp === undefined) {
      if (request.bouncedTo !== undefined && storable(request.bouncedTo) === letter.to) {
        return 'not-delivered';
      }
      const { sentLetter, state } = request;
      const isIt =
        sentLetter !== undefined &&
        sentLetter !== 'unknown' &&
        storable(sentLetter.text) === letter.text;
      return state !== 'draft' && isIt ? 'went' : undefined;
    }
    // A refused address says nothing about a follow-up: it can be about another letter of the request, and
    // this one may have gone before. When a first letter goes, upstream also counts the follow-ups of its
    // request as sent.
    if (each.isWithFirst) return undefined;
    const progress =
      each.kind === 'answer'
        ? request.answer
        : each.kind === 'reminder'
          ? request.reminder
          : undefined;
    return progress === 'sent' ? 'went' : undefined;
  };
  return letters.flatMap((each) => {
    const state = stateOf(each);
    if (state === undefined) return [];
    const { sendId, ref, followUp } = each;
    return [{ sendId, ref, ...(followUp === undefined ? {} : { followUp }), state }];
  });
}

/** What `settledBy` found, for the letters of one send that are still in doubt. */
export function changesBySettling<Letter extends Known>(
  letters: readonly Letter[],
  settled: readonly (LetterId & { readonly state: LetterState })[],
): readonly StateChange<Letter>[] {
  const states = new Map(settled.map((each) => [letterName(each), each.state]));
  return letters.flatMap((letter) => {
    const state = states.get(letterName(letter));
    const doubt = inDoubt(letter.state);
    if (state === undefined || doubt === undefined) return [];
    return [{ letter, state, isKept: state === 'went' && doubt !== 'to-mark' }];
  });
}

/** What letters that went do to the list of them. `rows` are those that were kept since the send began. */
export interface Keeping<Row> {
  readonly added: readonly KeptLetter[];
  /** A rebuild came first, and could not know the address and the time. They are written into its row. */
  readonly completed: readonly { readonly row: Row; readonly letter: KeptLetter }[];
}

/** No letter is ever there twice, whatever came first after a cut-off. */
export function keepOnce<Row extends KeptLetter>(
  rows: readonly Row[],
  letters: readonly KeptLetter[],
): Keeping<Row> {
  const added: KeptLetter[] = [];
  const completed: { readonly row: Row; readonly letter: KeptLetter }[] = [];
  for (const letter of letters) {
    const row = rows.find(
      (each) =>
        letterName(each) === letterName(letter) &&
        each.text === letter.text &&
        (each.subject === undefined || each.subject === letter.subject),
    );
    if (row === undefined) added.push(letter);
    else if (row.to === undefined) completed.push({ row, letter });
  }
  return { added, completed };
}

/** A letter in doubt that went, or counts as sent, as it is kept. */
export const keptOf = (
  {
    brokerName,
    followUp,
    kind,
    ref,
  }: Pick<SendingLetter, 'ref' | 'followUp' | 'kind' | 'brokerName'>,
  { subject, text, to }: Pick<KeptLetter, 'subject' | 'text' | 'to'>,
  /** When the send ended. Nobody knows it for a letter that was in doubt. */
  sentAt: Date | undefined,
): KeptLetter => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
  kind,
  brokerName,
  text,
  ...(to === undefined ? {} : { to }),
  ...(subject === undefined ? {} : { subject }),
  ...(sentAt === undefined ? {} : { sentAt }),
});

/**
 * Whether this is the yes for this approval, with exactly the letters that it lets go, each once and word
 * for word. `approved` are its letters as they are stored now.
 */
export function isYesFor(
  { fingerprint, id }: { readonly id: string; readonly fingerprint: string },
  approved: readonly Pick<SendingLetter, 'ref' | 'followUp' | 'part' | 'fingerprint'>[],
  yes: SendingYes,
): boolean {
  const looked = new Map(yes.letters.map((each) => [letterName(each), each.fingerprint]));
  const toSend = approved.filter(({ part }) => part === 'send');
  return (
    yes.sendId === id &&
    yes.fingerprint === fingerprint &&
    !yes.isAnyToSetAside &&
    looked.size === yes.letters.length &&
    looked.size === toSend.length &&
    toSend.every((letter) => looked.get(letterName(letter)) === letter.fingerprint)
  );
}
