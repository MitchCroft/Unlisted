import type { AccessDecision, AccessService } from '../access/authorise.js';
import { asAuditEntryId, type NewAuditEntry } from '../audit/audit-entry.js';
import { describeError } from '../errors/describe-error.js';
import type { AccountId, PersonId } from '../ids.js';
import { jobFailureOf, type JobFailure } from '../jobs/job-failure.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import { areFewerCompanies, chosenCompanies } from '../people/chosen-companies.js';
import type { Person } from '../people/person.js';
import type { AccountRepository } from '../ports/account-repository.js';
import type { Clock } from '../ports/clock.js';
import { DatabaseError } from '../ports/database-error.js';
import type { FolderDetails } from '../ports/folder-details.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type { MailboxesToSendFrom } from '../ports/mailboxes-to-send-from.js';
import { PersonFolderError } from '../ports/person-folders.js';
import type { PersonRepository } from '../ports/person-repository.js';
import type { RequestRepository } from '../ports/request-repository.js';
import type { SendingRepository } from '../ports/sending-repository.js';
import type { TextHash } from '../ports/text-hash.js';
import type { RemindersWait } from '../reading/reminders-wait.js';
import type { KeptBackReminders } from '../requests/kept-back-reminders.js';
import { isKeptBack, type KeptBack } from '../requests/kept-back.js';
import {
  UpstreamError,
  type ChosenCompanies,
  type LetterId,
  type MailboxLogin,
  type SendResult,
  type UpstreamGateway,
  type WaitingLetter,
} from '../ports/upstream.js';
import { UpstreamNotCalledError } from '../record-check/run-records.js';
import { lettersToday, triesSince } from './daily-limit.js';
import { endOf, idOf, mostTries } from './end-of-send.js';
import { mayBeSent, type SendingNow, type SendingYes } from './may-be-sent.js';
import { letterName, type SendStop, type StoredSending } from './sending.js';

/** How many letters a person can send in a day, and when a day begins. */
export interface DailyLimit {
  readonly letters: number;
  /** An IANA name such as `Europe/London`. */
  readonly timeZone: string;
}

/**
 * Everything that a send uses. It gets the mailbox, the folder and what is stored handed in, and looks up
 * none of them by itself, so that practice mode (#371) can give it others.
 */
export interface SendApprovedParts {
  readonly sendings: Pick<
    SendingRepository,
    'findByJob' | 'begin' | 'end' | 'listInDoubt' | 'listTries'
  >;
  readonly people: Pick<PersonRepository, 'find'>;
  readonly access: Pick<AccessService, 'authorise'>;
  readonly accounts: Pick<AccountRepository, 'find'>;
  readonly folderDetails: Pick<FolderDetails, 'versionIn'>;
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly mailboxes: MailboxesToSendFrom;
  readonly remindersWait: Pick<RemindersWait, 'of'>;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly gateway: Pick<UpstreamGateway, 'readRecord' | 'setAside' | 'sendQueued'>;
  readonly daily: DailyLimit;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/**
 * So long after a job was started, the app begins no other call of upstream for it. A job is told to stop
 * after 30 minutes (`JOB_LIMITS` in packages/jobs), and a letter that is on its way then is in doubt. One
 * call has at most 10 first letters, and may take 7 minutes.
 */
export const NO_CALL_AFTER_MS = 20 * 60_000;

const NOTHING_SENT: JobResult = { outcome: 'failed', failure: 'nothing-sent' };
const NOTHING: SendResult = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
  mayHaveGone: 'none',
};

/**
 * Sends what somebody approved, once: the job `send_approved`. It never tries again.
 *
 * Nothing goes unless everything fits at that moment (`mayBeSent`). That is looked at three times: at the
 * start, right before the first letter once the letters are out that the person left out, and before each
 * call of upstream after that. Right before the first letter, `begin` saves that letters may be on their
 * way. Whatever happens from then on, the person is asked about each letter whose end nobody saved.
 */
export class SendApproved implements JobHandler {
  constructor(private readonly parts: SendApprovedParts) {}

  /** Never throws. */
  async run(job: Job, hold: JobHold): Promise<JobResult> {
    const { logger, sendings } = this.parts;
    let sending: StoredSending | undefined;
    try {
      sending = await sendings.findByJob(job.personId, job.id);
    } catch (error) {
      // The next approval closes it.
      const message = 'Nothing was sent: what was approved cannot be read';
      logger.warn(message, { jobId: job.id, ...describeError(error) });
      return NOTHING_SENT;
    }
    if (sending === undefined) {
      logger.warn('Nothing was sent: nobody has approved letters for this job', { jobId: job.id });
      return NOTHING_SENT;
    }
    return new OneSend(this.parts, job, sending, hold).run();
  }
}

/** Why nothing goes, or not any more. */
class NotNow extends Error {
  constructor(readonly reason: SendStop) {
    super('Nothing may be sent now');
  }
}

/** What a look found when everything fits. */
interface Fits {
  readonly yes: SendingYes;
  readonly person: Person;
  readonly login: MailboxLogin;
  /** All that waits in the removal tool. */
  readonly waiting: readonly WaitingLetter[];
  readonly keptBack: KeptBack;
}

class OneSend {
  private readonly personId: PersonId;
  /** Those that the removal tool has left out. */
  private leftOut: readonly LetterId[] = [];
  private begun: Pick<StoredSending, 'tries' | 'isOneMore'> | undefined;
  /** Why the app itself ended it between two calls. */
  private ended: SendStop | undefined;

  constructor(
    private readonly parts: SendApprovedParts,
    private readonly job: Job,
    private readonly sending: StoredSending,
    private readonly hold: JobHold,
  ) {
    this.personId = job.personId;
  }

  async run(): Promise<JobResult> {
    try {
      const result = await this.send();
      // A refused password comes first: `AfterJobs` has to hear of it, so that nobody tries it again.
      const isRefused = result.stopped === 'wrong-password';
      return this.over(result, isRefused ? result.stopped : (this.ended ?? result.stopped));
    } catch (error) {
      if (error instanceof NotNow) return this.over(NOTHING, error.reason);
      return this.overAfter(error);
    }
  }

  private async send(): Promise<SendResult> {
    const { clock, daily, gateway, sendings } = this.parts;
    const { personId } = this;
    const { approved, atMostLetters } = this.job.arguments;
    // No version of the app limits a send in its job. One that does has another approval in mind.
    if (approved !== this.sending.fingerprint || atMostLetters !== undefined) {
      throw new NotNow('damaged');
    }
    await this.leaveOut(await this.look('start'));

    const tries = await sendings.listTries(personId, triesSince(clock.now()));
    // From here to the first letter, everything is as late as it can be.
    const { login, person, waiting, yes } = await this.look('set-aside');
    const { firstLetters, followUpsHeldBack, isOneMore } = lettersToday({
      now: clock.now(),
      timeZone: daily.timeZone,
      limit: daily.letters,
      tries,
      letters: yes.letters,
    });
    const isAnyFirst = yes.letters.some(({ followUp }) => followUp === undefined);
    if (followUpsHeldBack > 0 || (isAnyFirst && firstLetters === 0)) {
      throw new NotNow('daily-limit');
    }
    const begun = { tries: mostTries(yes.letters, firstLetters), isOneMore };
    const hasBegun = await sendings.begin(personId, this.sending.id, {
      ...begun,
      jobId: this.job.id,
      at: clock.now(),
      yes,
    });
    if (!hasBegun) throw new NotNow('used-up');
    this.begun = begun;
    const chosen = chosenCompanies(person);
    const options = {
      approved: waiting,
      chosen,
      acceptFirstLetterWarning: true,
      sendAllTheSame: this.sending.sendAllTheSame,
      ...(isAnyFirst ? { limit: firstLetters } : {}),
    };
    return gateway.sendQueued(personId, login, options, {
      stop: this.hold.stop,
      confirm: () => this.mayGoOn(chosen),
    });
  }

  /** Asks everything anew. Throws the reason when something does not fit any more. */
  private async look(stage: SendingNow['stage']): Promise<Fits> {
    const { folderDetails, gateway, hash, keptBackReminders, mailboxes, people } = this.parts;
    const { remindersWait, requests, sendings } = this.parts;
    const { personId } = this;
    const sending = await sendings.findByJob(personId, this.job.id);
    if (sending === undefined) throw new NotNow('no-such-person');
    const person = await people.find(personId);
    const mailbox = await mailboxes.open(personId, sending.mailbox);
    const now = {
      stage,
      person,
      access: await this.accessOf(sending.approvedBy),
      folderVersion: await folderDetails.versionIn(personId),
      mailbox: mailbox?.fingerprint,
      listVersion: stage === 'start' ? ((await requests.load(personId))?.lettersVersion ?? '') : '',
      inDoubt: await sendings.listInDoubt(personId),
      remindersWait: await remindersWait.of(personId),
      keptBack: await keptBackReminders.of(personId),
      // Last, because it is what goes.
      waiting: (await gateway.readRecord(personId)).waiting,
    };
    const answer = mayBeSent(sending, now, hash);
    if (!answer.ok) throw new NotNow(answer.reason);
    // Both are there after a yes.
    if (person === undefined) throw new NotNow('no-such-person');
    if (mailbox === undefined) throw new NotNow('mailbox-changed');
    const { keptBack, waiting } = now;
    return { yes: answer.yes, person, login: mailbox.login, waiting, keptBack };
  }

  /**
   * What whoever approved may do now. Somebody whose account an admin disabled may do nothing: until the
   * owner of the app decides otherwise, what they approved does not go either.
   */
  private async accessOf(accountId: AccountId): Promise<AccessDecision> {
    const { access, accounts } = this.parts;
    // As a user: being an admin gives no right to send for anybody.
    const decision = await access.authorise({ accountId, role: 'user' }, this.personId, 'manage');
    if (!decision.allowed || (await accounts.find(accountId))?.status === 'active') return decision;
    return { allowed: false, reason: 'no_access' };
  }

  /**
   * Has the removal tool leave out what the person left out. It sends everything that waits, so nothing
   * goes unless all of these are gone from there.
   *
   * So does a reminder that they left out some other time. It can wait here when a job ended right after the
   * removal tool wrote it. That is no part of this approval, so nothing is said of it there.
   */
  private async leaveOut({ keptBack, waiting }: Pick<Fits, 'keptBack' | 'waiting'>): Promise<void> {
    const { gateway, logger } = this.parts;
    const names = new Set(
      this.sending.letters.filter(({ part }) => part === 'set-aside').map(letterName),
    );
    const isApproved = (letter: LetterId): boolean => names.has(letterName(letter));
    // The removal tool does not leave out a company while another letter waits for it.
    const letters = waiting
      .filter((letter) => isApproved(letter) || isKeptBack(keptBack, letter))
      .sort((a, b) => Number(a.followUp === undefined) - Number(b.followUp === undefined));
    if (letters.length === 0) return;
    let stopped: SendStop | undefined;
    for (const letter of letters) {
      if (!(await this.hold.confirm())) {
        stopped = 'interrupted';
        break;
      }
      try {
        await gateway.setAside(this.personId, letter, this.hold.stop);
        if (isApproved(letter)) this.leftOut = [...this.leftOut, idOf(letter)];
      } catch (error) {
        // It is so for every letter, and has a reason that says more.
        if (isPlaceUnknown(error)) throw error;
        stopped = 'not-set-aside';
        const { id: jobId } = this.job;
        logger.warn('A letter could not be set aside, so none goes', {
          jobId,
          ...describeError(error),
        });
        break;
      }
    }
    // What the removal tool has now is what counts, whatever it answered.
    const now = (await gateway.readRecord(this.personId)).waiting.map(letterName);
    const gone = letters.filter((letter) => !now.includes(letterName(letter)));
    this.leftOut = gone.filter(isApproved).map(idOf);
    const fromBefore = gone.length - this.leftOut.length;
    if (fromBefore > 0) {
      const { id: jobId } = this.job;
      logger.info('Reminders that must not go still waited, and were set aside', {
        jobId,
        letters: fromBefore,
      });
    }
    if (stopped === undefined && gone.length < letters.length) stopped = 'not-set-aside';
    if (stopped !== undefined) throw new NotNow(stopped);
  }

  /**
   * Whether the next call of upstream may be made. Going back to fewer companies counts at once too, although
   * the letters that are left may be for others.
   */
  private async mayGoOn(chosen: ChosenCompanies): Promise<boolean> {
    if (!(await this.hold.confirm())) return false;
    try {
      const { person } = await this.look('between');
      if (areFewerCompanies(chosenCompanies(person), chosen)) throw new NotNow('not-chosen');
      if (this.isLate()) throw new NotNow('time-limit');
      // Once more, because the look can take long, and somebody else may have the person by now.
      return await this.hold.confirm();
    } catch (error) {
      if (!(error instanceof NotNow)) this.logError('Nobody could tell whether to go on', error);
      this.ended = error instanceof NotNow ? error.reason : 'interrupted';
    }
    return false;
  }

  private isLate(): boolean {
    const { startedAt } = this.job;
    const now = this.parts.clock.now();
    return startedAt !== undefined && now.getTime() - startedAt.getTime() >= NO_CALL_AFTER_MS;
  }

  /** Something failed that gives no result. */
  private overAfter(error: unknown): JobResult {
    this.logError('Sending failed', error);
    const reason = this.ended ?? stopOf(error);
    // The removal tool throws only when no letter was tried. Of a mistake in the app nobody knows that.
    const isCertain = this.begun === undefined || isCalledOff(error);
    const result: SendResult = isCertain ? NOTHING : { ...NOTHING, mayHaveGone: 'any' };
    const failure = jobFailureOf(error);
    return this.over(
      result,
      reason,
      isCertain && SAYS_MORE.includes(failure) ? failure : undefined,
    );
  }

  /** The end of it. What came of each letter is in `saveFirst`. */
  private over(result: SendResult, stopped: SendStop | undefined, failure?: JobFailure): JobResult {
    const { clock, logger, sendings } = this.parts;
    const { id: jobId } = this.job;
    // Somebody else has begun it or closed it, so what is stored of it is not from here.
    const isOfAnother = stopped === 'used-up' && this.begun === undefined;
    const end = {
      ...endOf({ ...this.sending, ...this.begun }, result, {
        at: clock.now(),
        setAside: this.leftOut,
      }),
      ...(stopped === undefined ? {} : { stopped }),
    };
    const { bounced, mayHaveGone, refused, sent } = result;
    const isNothingSent =
      mayHaveGone === 'none' && sent.length + bounced.length + refused.length === 0;
    const approved = this.sending.letters.filter(({ part }) => part === 'send').length;
    logger[stopped === undefined ? 'info' : 'warn'](
      stopped !== undefined
        ? 'Not every approved letter was sent'
        : sent.length < approved
          ? 'Sent only some of the approved letters'
          : 'Sent the approved letters',
      {
        jobId,
        ...(stopped === undefined ? {} : { reason: stopped }),
        ...{
          approved,
          sent: sent.length,
          bounced: bounced.length,
          refused: refused.length,
          mayHaveGone,
        },
        setAside: this.leftOut.length,
      },
    );
    const entries = this.leftOut.map((letter) => this.entryOf(letter));
    return {
      ...(stopped === undefined ? { outcome: 'done' } : { outcome: 'failed' }),
      // For a refused password, `AfterJobs` has a word that says more.
      ...(stopped === undefined || stopped === 'wrong-password'
        ? {}
        : { failure: failure ?? (isNothingSent ? 'nothing-sent' : 'sending-stopped') }),
      ...(stopped !== undefined && stopped === result.stopped ? { stopped: result.stopped } : {}),
      ...(isOfAnother
        ? {}
        : { saveFirst: () => sendings.end(this.personId, this.sending.id, end, entries) }),
    };
  }

  private entryOf({ ref }: LetterId): NewAuditEntry {
    return {
      id: asAuditEntryId(this.parts.ids.newId()),
      personId: this.personId,
      accountId: this.sending.approvedBy,
      action: 'letter-skipped',
      details: { request: ref },
    };
  }

  private logError(what: string, error: unknown): void {
    this.parts.logger.warn(what, { jobId: this.job.id, ...describeError(error) });
  }
}

/** These say what to do about it, which is more than that nothing was sent. */
const SAYS_MORE: readonly JobFailure[] = ['folder', 'system', 'unknown-place', 'unknown-law'];

/** Whether the app or the removal tool gave this in place of sending. */
const isCalledOff = (error: unknown): boolean =>
  error instanceof UpstreamError ||
  error instanceof UpstreamNotCalledError ||
  error instanceof PersonFolderError ||
  error instanceof DatabaseError;

const isPlaceUnknown = (error: unknown): boolean =>
  error instanceof UpstreamError && error.problem === 'unknown-place';

function stopOf(error: unknown): SendStop {
  if (isPlaceUnknown(error)) return 'unknown-place';
  if (error instanceof UpstreamError && error.problem === 'unknown-law') return 'unknown-law';
  if (error instanceof UpstreamError && error.problem === 'busy') return 'busy';
  if (error instanceof UpstreamError && error.problem === 'disk') return 'disk-full';
  if (error instanceof PersonFolderError && error.problem === 'disk') return 'disk-full';
  return 'interrupted';
}
