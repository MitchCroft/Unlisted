import type { AccountId, JobId, PersonId, SendId } from '../ids.js';
import type { LetterId, MailProblem, SendResult, WaitingLetter } from '../ports/upstream.js';

/**
 * What an approval says about a letter that was on the page:
 *
 * - `send`: it may go.
 * - `set-aside`: the person left this company or answer out.
 * - `by-hand`: approving does not send it. It is here because the page showed it, and nothing goes when it
 *   is another one by now.
 */
export type LetterPart = 'send' | 'set-aside' | 'by-hand';

/** A letter of an approval. The text is not here: `fingerprint` is of all that was shown. */
export interface ApprovedLetter extends LetterId, Pick<WaitingLetter, 'kind' | 'brokerName'> {
  readonly part: LetterPart;
  /** From `fingerprintOf`. */
  readonly fingerprint: string;
}

/**
 * What somebody agreed to by pressing "Send". It counts once, and only while everything in it still fits
 * (`mayBeSent`). Nothing in it ever changes.
 */
export interface Approval {
  readonly id: SendId;
  readonly personId: PersonId;
  /** Every letter that waited, each once. */
  readonly letters: readonly ApprovedLetter[];
  /** `StoredRequests.lettersVersion` of the list that was shown. */
  readonly listVersion: string;
  /** `Person.profileVersion` of the details that were shown. */
  readonly profileVersion: number;
  /** The agreement that it stands for, from `consentFingerprint`. */
  readonly consent: string;
  /**
   * Which mailbox the letters go from, from `mailboxFingerprint`. It is not made from the password, which
   * can be typed in again without another approval.
   */
  readonly mailbox: string;
  /** The person saw that the mail server refuses, and sends all the same. For this time only. */
  readonly sendAllTheSame: boolean;
  /** The account may have been deleted since. */
  readonly approvedBy: AccountId;
  readonly approvedAt: Date;
  /** Of all of the above, from `approvalFingerprint`. It is what the job names, and tells damage. */
  readonly fingerprint: string;
}

/** What has come of a letter of an approval so far. */
export type LetterState =
  /** Nothing has happened to it, or the person said that it did not go. It is with the others again. */
  | 'waits'
  /** It may have gone, and nobody has said. Every letter that is to go is this while the send is at work. */
  | 'open'
  /** The person cannot tell. They still have to choose whether it goes again or counts as sent. */
  | 'cannot-tell'
  /** The person said that it went or counts as sent, and upstream still has it waiting. */
  | 'to-mark'
  | 'went'
  /** The mail server refused the address. */
  | 'not-delivered'
  /** The same, but the address may well be right. */
  | 'doubtful'
  /** The mail server did not take it. It still waits. */
  | 'refused'
  /** Refused when the mail server was asked, before anything went. It still waits. */
  | 'refused-when-asked'
  | 'set-aside';

export const LETTER_STATES: Readonly<Record<LetterState, true>> = {
  waits: true,
  open: true,
  'cannot-tell': true,
  'to-mark': true,
  went: true,
  'not-delivered': true,
  doubtful: true,
  refused: true,
  'refused-when-asked': true,
  'set-aside': true,
};

/** Nobody knows whether these went, or upstream does not know it yet. */
export type InDoubt = Extract<LetterState, 'open' | 'cannot-tell' | 'to-mark'>;
/** Whatever is no state of the app counts as `open`: then somebody looks at it before anything goes. */
export const inDoubt = (state: string): InDoubt | undefined => {
  if (state === 'cannot-tell' || state === 'to-mark') return state;
  return state === 'open' || !Object.hasOwn(LETTER_STATES, state) ? 'open' : undefined;
};

/** What the person said about a letter of which nobody knows whether it went. */
export const ANSWERS = [
  'went',
  'did-not-go',
  'cannot-tell',
  /** After "I cannot tell": it goes again with the next approval, and may arrive twice. */
  'send-again',
  /** After "I cannot tell". */
  'count-as-sent',
  /**
   * After "It went" or "Count it as sent", when the job that tells upstream has failed: the letter counts
   * as gone all the same. Upstream still has it waiting, so it comes up for review again. It cannot be
   * approved then unless the person says that it may arrive twice (`wentBefore`).
   */
  'close-anyway',
] as const;
export type Said = (typeof ANSWERS)[number];

/** What somebody can say of a letter that is `open`. The others come only after one of these. */
export const FIRST_ANSWERS = [
  'went',
  'did-not-go',
  'cannot-tell',
] as const satisfies readonly Said[];
export type FirstSaid = (typeof FIRST_ANSWERS)[number];

/** What counts for a letter of which somebody has said that they cannot tell. */
export const LAST_ANSWERS = ['send-again', 'count-as-sent'] as const satisfies readonly Said[];
export type LastSaid = (typeof LAST_ANSWERS)[number];

/** Why an approval may not be sent now. */
export const WHY_NOT_NOW = [
  /** It has begun before, or is over. */
  'used-up',
  /** What is stored of it is not what was saved. */
  'damaged',
  'no-such-person',
  /** Whoever approved may not send for this person, or not any more, or an admin disabled their account. */
  'not-allowed',
  'no-consent',
  /** Another agreement counts now than the one that it stands for. */
  'consent-changed',
  'details-changed',
  /** Upstream does not have the details of now. */
  'folder-behind',
  'mailbox-changed',
  /** The list that was shown was replaced, or an admin said "use what is there". */
  'list-changed',
  /** Another letter waits, one is gone, or one says something else. */
  'letters-differ',
  /** Nobody has said what became of an earlier letter. */
  'open-question',
  /**
   * A reminder or a final notice is to go, and the last look for replies failed (`RemindersWait`). The
   * company may have answered.
   */
  'look-failed',
] as const;
export type WhyNotNow = (typeof WHY_NOT_NOW)[number];

/** Why a send ended before everything had its turn. */
export type SendStop =
  | MailProblem
  | WhyNotNow
  /** This version does not know where the person lives (JOB-09), so nothing went. */
  | 'unknown-place'
  /** Nor the law of a letter that waits to go again (JOB-09). Nothing went either. */
  | 'unknown-law'
  /** Upstream could not leave out what the person set aside, so nothing went. */
  | 'not-set-aside'
  /** Somebody said what an answer means of a company that has a letter in it (#523), so nothing went. */
  | 'answer-said'
  /** Nothing may go any more today (`lettersToday`), so nothing went. */
  | 'daily-limit'
  /** The time that a job has was running out. What had not gone still waits, and none is in doubt. */
  | 'time-limit'
  /** The job ended or was lost without a result. */
  | 'cut-off';

/** How a send ended. */
export interface SendEnded {
  readonly at: Date;
  /** Left out when everything was tried that could go. */
  readonly stopped?: SendStop;
  readonly stoppedAt?: LetterId;
  readonly mayHaveGone: SendResult['mayHaveGone'];
}

/** A letter of an approval, and what came of it. */
export interface SendingLetter extends ApprovedLetter {
  readonly state: LetterState;
  /** The last answer of the person, if there was one. */
  readonly said?: Said;
}

/** An approval and what came of it. */
export interface StoredSending extends Approval {
  readonly jobId: JobId;
  readonly letters: readonly SendingLetter[];
  /** Saved before the first letter goes. */
  readonly beganAt: Date | undefined;
  /** How often the mail server was given a letter. At the most, until the send has ended. */
  readonly tries: number;
  /** One first letter goes above the limit of the day, or went (`Today.isOneMore`). */
  readonly isOneMore: boolean;
  readonly ended: SendEnded | undefined;
}

/** A letter that keeps the person's other jobs waiting. */
export interface LetterInDoubt extends LetterId {
  readonly sendId: SendId;
  readonly jobId: JobId;
  readonly kind: WaitingLetter['kind'];
  readonly brokerName: string;
  readonly fingerprint: string;
  readonly state: InDoubt;
  /** The first letter of its request was to go in the same send. Always false for a first letter. */
  readonly isWithFirst: boolean;
  /** As it was given to upstream. Undefined when that is damaged. */
  readonly letter: Pick<WaitingLetter, 'to' | 'subject' | 'text'> | undefined;
}

/** No two letters that wait have the same name. */
export const letterName = ({ ref, followUp }: LetterId): string =>
  JSON.stringify([ref, followUp ?? null]);
