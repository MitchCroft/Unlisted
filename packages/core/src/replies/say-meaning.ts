import type { AccountId, RequestRef } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { JobToQueue } from '../ports/sending-repository.js';
import type { LetterId, UpstreamRequest, WaitingLetter } from '../ports/upstream.js';
import { whyNoLongerHandled } from '../requests/no-longer-handled.js';
import type { RequestSummary } from '../requests/request.js';
import type { ApprovedLetter, InDoubt, SendEnded } from '../sending/sending.js';
import {
  standingOf,
  type AnswerInTurn,
  type LastAnswer,
  type MeaningWord,
  type SaidMeaning,
} from './meaning.js';
import type { ReplyId } from './reply.js';

/** What somebody says that an answer means, with what was on their screen when they did. */
export interface MeaningToSave {
  readonly replyId: ReplyId;
  readonly ref: RequestRef;
  readonly meaning: MeaningWord;
  readonly by: AccountId;
  readonly at: Date;
  readonly seen: {
    /** What counted for this answer. Undefined when nobody had said anything, or nobody could tell. */
    readonly meaning: MeaningWord | undefined;
    /** The text of the answer. Undefined when there was none. */
    readonly text: string | undefined;
    /** `StoredRequests.lettersVersion` of the letters that were looked at. */
    readonly listVersion: string;
  };
  /** What the removal tool has to do for it. It is queued in the same step. */
  readonly act?: { readonly about: JobArguments; readonly job: JobToQueue };
}

/** What a choice finds, read in the transaction that saves it. */
export interface BeforeMeaning {
  readonly isPersonThere: boolean;
  /** The answer itself. Undefined when there is no such one for this request. */
  readonly reply:
    | { readonly said: SaidMeaning | 'damaged' | undefined; readonly text: string | undefined }
    | undefined;
  /** From `standingOf`. */
  readonly last: LastAnswer | undefined;
  readonly listVersion: string;
  /** The one send of the person that has not ended, while its job waits or runs. */
  readonly send:
    | {
        /** Its job runs: it may leave letters out by now, or have begun to send. */
        readonly isAtWork: boolean;
        /** One of its letters is for this request (`isFor`), or one waits that was not shown with them. */
        readonly hasItsLetter: boolean;
      }
    | undefined;
  /** Of the letters of any send. */
  readonly inDoubt: readonly InDoubt[];
  /** A job is at work at this moment that tells the removal tool something about this request. */
  readonly isActing: boolean;
}

export type MeaningResult =
  | 'said'
  /** It counted already. Who said it, and when, stays as it was. */
  | 'same'
  | 'no-such-person'
  | 'no-such-reply'
  /** The app can tell what this one means, or it waits for somebody to open a link. */
  | 'is-clear'
  /** The company has written again since. */
  | 'newer-answer'
  /** Something is not as it was on the screen any more. */
  | 'look-again'
  | 'on-their-way'
  | 'open-question'
  | 'still-telling';

export interface MeaningDecision {
  readonly result: MeaningResult;
  /**
   * The job for letters that somebody approved has not begun, and one of them is for this request. So none of
   * them goes, and whoever approved them looks again. It is ended in the same step: then it cannot begin any more.
   */
  readonly endsSend: boolean;
}

/** Every `SendingRepository` decides with this, inside one transaction. */
export function decideMeaning(
  before: BeforeMeaning,
  { act, meaning, replyId, seen }: MeaningToSave,
): MeaningDecision {
  const { inDoubt, last, reply, send } = before;
  if (!before.isPersonThere) return no('no-such-person');
  if (reply === undefined) return no('no-such-reply');
  if (last?.id !== replyId) return no('newer-answer');
  if (last.isClear) return no('is-clear');
  const now = typeof reply.said === 'object' ? reply.said.meaning : undefined;
  const isAsSeen =
    now === seen.meaning && reply.text === seen.text && seen.listVersion === before.listVersion;
  if (!isAsSeen) return no('look-again');
  const isSame = now === meaning;
  if (isSame && act === undefined) return no('same');
  // The removal tool gets nothing else to do while it sends, and a letter of this request may be gone by now. What
  // the job has left out is saved only at its end, so nobody ends it before. One that has died is not at work.
  if (send?.isAtWork === true && (send.hasItsLetter || act !== undefined))
    return no('on-their-way');
  if (before.isActing) return no('still-telling');
  if (act !== undefined && inDoubt.length > 0) {
    return no(inDoubt.every((state) => state === 'to-mark') ? 'still-telling' : 'open-question');
  }
  return {
    result: isSame ? 'same' : 'said',
    endsSend: send !== undefined && !send.isAtWork && send.hasItsLetter,
  };
}

const no = (result: MeaningResult): MeaningDecision => ({ result, endsSend: false });

/** Upstream's name for the answer that declines to give more details. */
const DECLINE = 'answer-form_details';
export const isDecline = ({ followUp }: Pick<LetterId, 'followUp'>): boolean =>
  followUp === DECLINE;

/** Why the removal tool is not asked for its answer that declines to give more details. */
export type WhyNoAnswer =
  /** It writes nothing more to this company (`NoLongerHandled`). */
  | 'nothing-goes'
  /** Its answer went already, or counts as sent after a crash. It writes each one once for a request. */
  | 'went-before'
  /** Another letter to this company waits. */
  | 'another-waits'
  /** The request went through a form, or it is not one that waits for the company. */
  | 'not-by-mail'
  /** It knows no address of the company that works. Asking would put the request on hold. */
  | 'no-address';

interface RequestFacts
  extends
    Pick<UpstreamRequest, 'via' | 'state'>,
    Pick<RequestSummary, 'noLongerHandled' | 'notCovered'> {
  readonly sentAt?: Date | undefined;
  /** The address whose mail came back. */
  readonly bouncedTo?: string | undefined;
}

const ANSWERED_BY_MAIL: ReadonlySet<string> = new Set(['sent', 'acknowledged', 'answered']);

/**
 * Whether the removal tool can write its answer that declines. Everything that would make it put the request on
 * hold is asked here. What it refuses by itself changes nothing there.
 */
export function whyNoAnswer(
  request: RequestFacts,
  waiting: readonly Pick<WaitingLetter, 'kind'>[],
): WhyNoAnswer | undefined {
  if (whyNoLongerHandled(request) !== undefined) return 'nothing-goes';
  // It takes a reminder that waits out by itself, and writes the answer in its place.
  if (waiting.some(({ kind }) => kind !== 'reminder')) return 'another-waits';
  const { bouncedTo, sentAt, state, via } = request;
  if (via !== 'email' || sentAt === undefined || !ANSWERED_BY_MAIL.has(state)) return 'not-by-mail';
  return bouncedTo === undefined ? undefined : 'no-address';
}

/** The states in which the app still waits for the company, so that somebody can say what it means. */
const OPEN: ReadonlySet<string> = new Set([
  ...ANSWERED_BY_MAIL,
  'suppressed',
  'form',
  'form_followup',
]);
/** What the company has settled is not opened again by what somebody says. */
export const isRequestOpen = ({ sentAt, state }: Pick<RequestFacts, 'sentAt' | 'state'>): boolean =>
  sentAt !== undefined && OPEN.has(state);

/**
 * A letter of an approval for this request, whatever its part is. One that was left out counts too: it can be
 * the answer that what somebody says now needs, and the job would take it out.
 */
export const isFor =
  (ref: RequestRef) =>
  (letter: Pick<ApprovedLetter, 'ref' | 'part'>): boolean =>
    letter.ref === ref;

/** How a send ends whose job has not begun, when somebody says what an answer to one of its letters means. */
export const calledOff = (at: Date): SendEnded => ({
  at,
  stopped: 'answer-said',
  mayHaveGone: 'none',
});

/** Whether one of these jobs of the kind `act` can be about this request. They are as they are stored. */
export const isTellingAbout = (jobs: readonly unknown[], ref: RequestRef): boolean =>
  jobs.some((about) => {
    const letters =
      typeof about === 'object' && about !== null && 'letters' in about ? about.letters : undefined;
    // Without letters, it is about every letter that somebody says went.
    return !Array.isArray(letters) || letters.some((name) => String(name).split(':', 1)[0] === ref);
  });

/** Whether this is still what somebody said about the newest answer of its request. */
export function isLastSaid(
  answers: readonly AnswerInTurn[],
  replyId: ReplyId,
  meaning: MeaningWord,
): boolean {
  const ref = answers.find(({ id }) => id === replyId)?.ref;
  const { last } = standingOf(answers.filter((answer) => answer.ref === ref));
  return last?.id === replyId && last.said?.meaning === meaning;
}
