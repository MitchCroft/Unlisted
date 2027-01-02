import type { AccountId, JobId, PersonId, SendId } from '../ids.js';
import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { AnsweredLetter } from '../requests/counted-as-sent.js';
import type {
  ApprovalDecision,
  SaidOfEach,
  SaidOnPage,
  SettledLetter,
  decideAct,
} from '../sending/changes.js';
import type { Tries } from '../sending/daily-limit.js';
import type { MeaningWord } from '../replies/meaning.js';
import type { ReplyId } from '../replies/reply.js';
import type { MeaningResult, MeaningToSave } from '../replies/say-meaning.js';
import type { SendingEnd } from '../sending/end-of-send.js';
import type { SendingYes } from '../sending/may-be-sent.js';
import type { Approval, LetterInDoubt, Said, StoredSending } from '../sending/sending.js';
import type { UndoneDecision } from '../sending/undone-decisions.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';
import type { PastedAnswer, SameTextBefore } from './pasted-answer-repository.js';
import type { LetterId } from './upstream.js';

/** What is stored about a send is damaged. Holds no stored value. */
export class UnreadableSendingError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;

  constructor(
    readonly personId: PersonId,
    /** The table and the column, for example `sending.began_at`. */
    readonly place: string,
  ) {
    super('What is stored about a send cannot be read');
  }
}

/** A job that is queued in the same step. */
export interface JobToQueue {
  readonly id: JobId;
  readonly requestedBy: AccountId;
  readonly createdAt: Date;
}

export type ApproveResult =
  | { readonly result: 'approved' }
  /** Names the send that is on its way. */
  | { readonly result: 'on-their-way'; readonly sendId: SendId }
  /** These went before, as somebody has said, and nobody has confirmed that they may arrive twice. */
  | { readonly result: 'may-arrive-twice'; readonly letters: readonly LetterId[] }
  | {
      readonly result: Exclude<
        ApprovalDecision['result'],
        'approved' | 'on-their-way' | 'may-arrive-twice'
      >;
    };

export interface SendingBegin {
  readonly jobId: JobId;
  readonly at: Date;
  /** From `mayBeSent`, right before. The letters in it are the ones that are saved. */
  readonly yes: SendingYes;
  /** From `mostTries`. */
  readonly tries: number;
  /** From `lettersToday`: one first letter goes above the limit, and the day has no other one. */
  readonly isOneMore: boolean;
}

export interface Answer {
  readonly sendId: SendId;
  /** One or more letters of this send. */
  readonly letters: readonly LetterId[];
  readonly said: Said;
  readonly at: Date;
}

/**
 * What the person says about a list of letters of which nobody has said anything yet, or what counts for a list of
 * which they cannot tell.
 */
export interface AnswerToList {
  readonly sendId: SendId;
  /** One or more letters of this send, each once. */
  readonly about: SaidOfEach;
  readonly at: Date;
}

export type AnswerResult =
  | 'answered'
  /** The job of the send still waits or runs, so nobody has to say anything yet. */
  | 'on-their-way'
  /** Only for `close-anyway`: a job waits or runs that tells upstream what went, and it may still work. */
  | 'still-telling'
  /** One of the letters is not in doubt any more, or this cannot be said about it. Nothing was saved. */
  | 'look-again';

/**
 * What people approved, what came of it, and the letters of which nobody knows whether they went.
 *
 * It does not check who may do what: ask `AccessService` first. Every method names one person, and
 * nothing of another one is ever read or changed. Each method saves all of its change or nothing, also
 * when several processes ask at once. Everything here goes when the person is deleted. Errors never repeat
 * a stored value.
 *
 * Whatever comes of a send gives the person's stored requests another `version` and `lettersVersion`.
 * So a page from before that cannot be approved.
 */
export interface SendingRepository {
  /**
   * Saves the approval, a `send_approved` job for it and the entry of the audit trail. An approval counts
   * once, and a person has one unfinished send at most: whatever comes second saves nothing.
   *
   * Nor does one while a job of the kind `act` waits or runs for the person. And none lets a letter go that
   * went before, as somebody has said, unless that very letter is in `mayArriveTwice`: its question was closed
   * with `close-anyway` (`wentBefore`), or no job got it marked (`listUndone`). One that was to be set aside
   * goes only when the page showed that this did not work (`undoneShown`). All of that is looked at here, in
   * the step that saves it.
   *
   * A reminder that is set aside with it stays so from now on (`RequestRepository.listKeptBack`). That is saved
   * in the same step too, so nothing that happens to the job can lose it.
   */
  approve(
    approval: Approval,
    job: JobToQueue,
    entry: NewAuditEntry,
    said?: SaidOnPage,
  ): Promise<ApproveResult>;

  /**
   * Queues an `act` job about letters that somebody set aside or sent by hand (`whatToAct`). It saves nothing
   * while a send is on or a letter is in doubt, and that is looked at in the same step. So of an approval and
   * of this, whichever comes second is refused. A reminder that is set aside is kept back from now on, as with
   * `approve`.
   *
   * An `answer` that somebody pasted is stored in the same step for this job, so there is never one without the
   * other. `same-text`, and then nothing is saved, when the removal tool has recorded these words for this
   * request, or when they wait for another job. Spaces, line breaks and capital letters make no difference.
   * Words of which nobody knows whether the tool recorded them can be added: the job looks before it gives
   * them out (`PastedAnswerRepository.take`).
   */
  act(
    personId: PersonId,
    about: JobArguments,
    job: JobToQueue,
    answer?: Pick<PastedAnswer, 'ref' | 'text'>,
  ): Promise<ReturnType<typeof decideAct> | SameTextBefore>;

  /**
   * Saves what somebody says that an answer of a company means, with the entry of the audit trail and the job for
   * it, if there is one. It counts for the newest answer of this request, and only as `seen`. All of that is looked
   * at in this step (`decideMeaning`), in turn with every approval, every start of the job for one and every begin
   * of a send: nothing that was approved before can go to this company after it. The list of letters gets another
   * version only when a letter to this company waits. The answer counts as read from now on.
   *
   * `entry` is saved only when something has changed.
   */
  sayMeaning(personId: PersonId, said: MeaningToSave, entry: NewAuditEntry): Promise<MeaningResult>;
  /**
   * Whether this is still what somebody said about the newest answer of the request. It takes turns with
   * `sayMeaning`, so a job that asks after it has begun never does what somebody has just taken back.
   */
  isStillSaid(personId: PersonId, replyId: ReplyId, meaning: MeaningWord): Promise<boolean>;

  /** What somebody decided about letters and no job got done, from all `act` jobs of the person. */
  listUndone(personId: PersonId): Promise<readonly UndoneDecision[]>;

  /** Fails with an `UnreadableSendingError` when it is damaged, like the next two. */
  find(personId: PersonId, sendId: SendId): Promise<StoredSending | undefined>;
  /** The last one that was approved. */
  findLast(personId: PersonId): Promise<StoredSending | undefined>;
  /** For the job, which knows only its own id. */
  findByJob(personId: PersonId, jobId: JobId): Promise<StoredSending | undefined>;

  /**
   * Uses up the approval: every letter that is to go may have gone from now on. **Call it right before the
   * first letter, and send only after a yes.** Whatever happens then, the question stays open until `end`.
   *
   * False, with nothing changed, when it has begun before or is over, when its job is not running, when the
   * yes is for another approval, or when its letters are not word for word those that this one lets go.
   */
  begin(personId: PersonId, sendId: SendId, begin: SendingBegin): Promise<boolean>;
  /**
   * Saves what came of it: the state of each letter, and the letters that went, which stay for good. Call
   * it before the rebuild after the job, and with a reason also when nothing was sent.
   *
   * Harmless when it is repeated. After a send was given up, it still counts for the letters of which
   * nobody knows yet. `entries` are saved once, and only with a change. False when there is no such send.
   */
  end(
    personId: PersonId,
    sendId: SendId,
    end: SendingEnd,
    entries: readonly NewAuditEntry[],
  ): Promise<boolean>;

  /**
   * Every letter that nobody knows about, oldest first, and those that upstream still has to count as
   * sent. A damaged one is among them, so nothing is sent before somebody has looked.
   */
  listInDoubt(personId: PersonId): Promise<readonly LetterInDoubt[]>;
  /**
   * Every letter of which somebody said something, oldest first, with the last thing that they said. For
   * `countedAsSent`, which decides what a damaged one counts for.
   */
  listAnswered(personId: PersonId): Promise<readonly AnsweredLetter[]>;
  /**
   * Saves what the person says about letters in doubt. When they went or count as sent, they are kept as
   * letters that went, and an `act` job with `mark-sent` and no letters is queued: it has to tell upstream
   * about every letter that is `to-mark`. Saves nothing when the answer does not fit one of the letters, and
   * no `close-anyway` while a job of the kind `act` waits or runs for the person.
   */
  answer(
    personId: PersonId,
    answer: Answer,
    job: JobToQueue,
    entry: NewAuditEntry,
  ): Promise<AnswerResult>;
  /**
   * The same for a whole list, in one step: every answer in it is saved, or none, and one `act` job is enough for
   * all that went. So of two windows, one is refused as a whole (`changesByList`). `entries` are saved with it.
   */
  answerList(
    personId: PersonId,
    answer: AnswerToList,
    job: JobToQueue,
    entries: readonly NewAuditEntry[],
  ): Promise<AnswerResult>;
  /** Saves what upstream's record tells about letters in doubt. False when it changes nothing. */
  settle(personId: PersonId, letters: readonly SettledLetter[]): Promise<boolean>;

  /** The sends that began and were at work at this time or later, for the limit of a day. */
  listTries(personId: PersonId, since: Date): Promise<readonly Tries[]>;
}
