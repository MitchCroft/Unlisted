import {
  UnreadableRequestError,
  asAuditEntryId,
  checkMailSettings,
  connectedSettings,
  formFingerprint,
  isFormOnHold,
  keptBackFor,
  whyKeptBack,
  whyNoLongerHandled,
  withoutKeptBack,
  type AccessService,
  type Accounts,
  type Actor,
  type AnswerOf,
  type Clock,
  type CountedAsSent,
  type CredentialStore,
  type EventRepository,
  type FolderDetails,
  type Hold,
  type IdGenerator,
  type Job,
  type JobRepository,
  type KeptBackReason,
  type KeptBackReminders,
  type KnownRequest,
  type LargeRecords,
  type MailConnection,
  type Logger,
  type MailboxLookRepository,
  type People,
  type Person,
  type PersonId,
  type Refused,
  type Replies,
  type RepliesResult,
  type RequestRef,
  type RequestRepository,
  type RequestWithLetters,
  type ROUTES,
  type RunAnswer,
  type RunNeeds,
  type SendingRepository,
  type StatusContext,
  type ShownSummary,
  type Stuck,
  type TextHash,
  type WaitingFormRepository,
  readMailTest,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import { nameIn, whoSaid } from '../audit/shown-accounts.js';
import { unclearAnswers, waitingLetterAnswer } from '../letters/waiting-letter.js';
import type { KnownPlaces } from '../people/known-places.js';
import type { LettersSoFar } from '../worker/letters-so-far.js';
import type { CountedLetters } from './counted-letters.js';
import { DamageReports } from './damage-reports.js';
import { formAnswer } from './form-answer.js';
import {
  complaintOf,
  filtered,
  lineOf,
  linesOf,
  type LineContext,
  sorted,
  summaryOf,
  type Wanted,
} from './request-lines.js';
import { isOpen, openJobOf, runAnswer } from './run-answer.js';
import { RunResults } from './run-results.js';
import { RunsNeed } from './runs-need.js';
import { timelineOf } from './timeline.js';

export interface RequestAnswersParts {
  readonly access: AccessService;
  readonly accounts: Pick<Accounts, 'find'>;
  readonly people: Pick<People, 'find'>;
  readonly requests: Pick<
    RequestRepository,
    'list' | 'find' | 'listPutAway' | 'putAway' | 'bringBack' | 'letReminderGo'
  >;
  readonly keptBackReminders: Pick<KeptBackReminders, 'of'>;
  readonly folderDetails: Pick<FolderDetails, 'versionIn'>;
  readonly replies: Pick<Replies, 'list'>;
  readonly countedLetters: Pick<CountedLetters, 'of' | 'among'>;
  readonly jobs: Pick<JobRepository, 'listNewest'>;
  readonly sendings: Pick<
    SendingRepository,
    'findByJob' | 'findLast' | 'listInDoubt' | 'listUndone'
  >;
  readonly events: Pick<EventRepository, 'broughtBy'>;
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly looks: Pick<MailboxLookRepository, 'find'>;
  readonly forms: Pick<WaitingFormRepository, 'find'>;
  readonly places: KnownPlaces;
  readonly readHistoryLine: (line: string) => HistoryLine;
  readonly lettersSoFar: Pick<LettersSoFar, 'of'>;
  readonly largeRecords: Pick<LargeRecords, 'isLarge'>;
  readonly hash: TextHash;
  readonly clock: Clock;
  readonly ids: IdGenerator;
  readonly logger: Logger;
}

/** Why the jobs of a person are stopped, if they are. Only for somebody who may see the person. */
export type HoldOf = (personId: PersonId) => Promise<Hold | undefined>;

type DenyReason = Refused['reason'];
type Answer<Value> =
  | { readonly ok: true; readonly answer: Value }
  | { readonly ok: false; readonly reason: DenyReason };
interface NoRequest {
  readonly ok: false;
  readonly reason: 'no-such-request' | 'unreadable';
}
export type PutAwayResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: DenyReason | 'changed-since' }
  | NoRequest;
export type LetGoResult =
  /** With a reason, no reminder goes all the same. */
  | { readonly ok: true; readonly stillKeptBack?: KeptBackReason }
  | { readonly ok: false; readonly reason: DenyReason | 'only-the-owner' }
  | NoRequest;

const MOST_RUNS = 100;

/**
 * What the pages get to know about the requests of a person. Each method asks who may see the person first,
 * and says nothing else to those who may not. Whoever may see them gets the same as the owner, except for the
 * number that a company gave (`showsTheirNumber`). What a company wrote is in none of the answers, only that
 * it did.
 */
export class RequestAnswers {
  private readonly damage: DamageReports;
  private readonly runsNeed: RunsNeed;
  private readonly runResults: RunResults;

  constructor(private readonly parts: RequestAnswersParts) {
    this.damage = new DamageReports(parts.logger);
    this.runsNeed = new RunsNeed(parts);
    this.runResults = new RunResults(parts);
  }

  async overview(
    actor: Actor,
    personId: PersonId,
    holdOf: HoldOf,
  ): Promise<Answer<AnswerOf<typeof ROUTES.overview>>> {
    const read = await this.readLines(actor, personId);
    if (!read.ok) return read;
    // When the details are damaged, what is stored about the requests is still there.
    const found = await this.parts.people.find(actor, personId);
    const { lines, readAt, damaged, damagedReplies } = read.answer;
    const jobs = await this.parts.jobs.listNewest(personId, MOST_RUNS);
    const open = openJobOf(jobs);
    // While a job is at work, nobody can say whether it leaves the folder as it should be.
    const hold = open === undefined ? await holdOf(personId) : undefined;
    const person = found.ok ? found.person : undefined;
    const [mailbox] = await this.parts.mailboxes.listMailConnections(personId);
    const answer = {
      readAt,
      ...summaryOf(lines),
      running: open && this.runAnswer(open),
      stuck: hold ? 'on-hold' : await this.stuck(person, mailbox, jobs),
      hold,
      damaged,
      damagedReplies,
      // What cannot be read may have gone.
      canFindReplies:
        (damaged > 0 || lines.some(({ sentAt }) => sentAt !== undefined)) && mailbox !== undefined,
      sendsByHand: mailbox === undefined && person?.sendsByHand === true,
      isHistoryLarge: this.parts.largeRecords.isLarge(personId),
    } as const;
    return { ok: true, answer };
  }

  async requests(
    actor: Actor,
    personId: PersonId,
    { sort, ...filter }: Wanted = {},
  ): Promise<Answer<AnswerOf<typeof ROUTES.requests>>> {
    const read = await this.readLines(actor, personId);
    if (!read.ok) return read;
    const { lines, ...rest } = read.answer;
    const requests = sorted(filtered(lines, filter), sort);
    return { ok: true, answer: { requests, total: lines.length, ...rest } };
  }

  async request(
    actor: Actor,
    personId: PersonId,
    ref: RequestRef,
  ): Promise<Answer<AnswerOf<typeof ROUTES.request>> | NoRequest> {
    if (!CAN_BE_REF.test(ref)) return NO_SUCH_REQUEST;
    const received = await this.parts.replies.list(actor, personId, ref);
    if (!received.ok) return received;
    const found = await this.find(personId, ref);
    if (found === 'unreadable') return { ok: false, reason: 'unreadable' };
    if (found === undefined) return NO_SUCH_REQUEST;
    const { request, sent, damaged } = found;
    const counted = await this.countedOf(personId, found, received.replies);
    const context = await this.context(actor, personId, received, counted);
    const waiting = withoutKeptBack(found.waiting, context.keptBack);
    const { replies } = received;
    const { state, law, bouncedTo } = request;
    const showsNumber = showsTheirNumber(received);
    const theirRef = showsNumber ? request.theirRef : undefined;
    const undone = await this.parts.sendings.listUndone(personId);
    const unclear = unclearAnswers(replies);
    const putAway = await this.parts.requests.listPutAway(personId);
    const { notSent } = request;
    const isBehind = await this.isBehind(actor, personId);
    const history = request.log
      // The line that says that it went is not true.
      .filter((_line, index) => index !== notSent?.line)
      .map(this.parts.readHistoryLine)
      .filter(({ hasTheirNumber }) => showsNumber || !hasTheirNumber);
    const line = lineOf(request, waiting, replies, context, received.damaged, putAway, isBehind);
    // Some settle a request with an opt-out, and nobody is reminded of that. Nor does anything go to a company
    // that the removal tool writes nothing more to.
    const isOver =
      request.notCovered === true ||
      (line.status.kind === 'mapped' &&
        (line.status.bucket === 'they_say_resolved' || line.status.bucket === 'closed'));
    const keptBack = isOver ? undefined : keptBackFor(request, context);
    const hasForm = whyNoLongerHandled(request) === undefined;
    return {
      ok: true,
      answer: {
        ...line,
        timeline: timelineOf({
          ...{ request, sent, replies, history, who: context.who },
          reminderLeftOut: leftOutOf(request, context),
          counted,
        }),
        ...(keptBack === undefined ? {} : { reminderKeptBack: keptBack.reason }),
        waiting: waiting.map((letter) =>
          waitingLetterAnswer(
            this.parts,
            letter,
            request,
            sent,
            undone,
            unclear,
            isBehind,
            counted,
          ),
        ),
        ...(notSent === undefined
          ? {}
          : {
              notSent: {
                at: notSent.at.toISOString(),
                ...(notSent.letter && { letter: notSent.letter }),
              },
            }),
        damagedLetters: damaged.length,
        damagedReplies: received.damaged.length,
        damagedToRead: received.damaged.flatMap(({ id, isRead }) =>
          id === undefined || isRead === true ? [] : [id],
        ),
        form: hasForm
          ? formAnswer(
              this.parts,
              request,
              await this.parts.forms.find(personId, request.ref),
              isBehind,
            )
          : undefined,
        formOnHold:
          hasForm && isFormOnHold(request)
            ? formFingerprint(
                { ref: request.ref, formText: request.formText ?? '' },
                this.parts.hash,
              )
            : undefined,
        expert: { state, law, theirRef, bouncedTo },
      },
    };
  }

  /** A complaint that somebody does not want to make, or has made, is no thing to do until they say so. */
  async putComplaintAway(
    actor: Actor,
    personId: PersonId,
    ref: RequestRef,
    isPutAway: boolean,
  ): Promise<PutAwayResult> {
    const { access, replies, requests } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    if (!CAN_BE_REF.test(ref)) return NO_SUCH_REQUEST;
    const received = await replies.list(actor, personId, ref);
    if (!received.ok) return received;
    const found = await this.find(personId, ref);
    if (found === 'unreadable') return { ok: false, reason: 'unreadable' };
    if (found === undefined) return NO_SUCH_REQUEST;
    if (!isPutAway) {
      await requests.bringBack(personId, ref);
      return { ok: true };
    }
    const { request } = found;
    const counted = await this.countedOf(personId, found, received.replies);
    const context = await this.context(actor, personId, received, counted);
    const waiting = withoutKeptBack(found.waiting, context.keptBack);
    const { toDo } = lineOf(request, waiting, received.replies, context, received.damaged);
    if (toDo !== 'complain') return { ok: false, reason: 'changed-since' };
    const about = complaintOf(request, received.replies, received.damaged);
    const isKept = await requests.putAway(personId, ref, about);
    return isKept ? { ok: true } : { ok: false, reason: 'no_such_person' };
  }

  /**
   * The owner undoes that the reminder to this company was set aside. Only they decide what goes, so only they
   * can undo it. It writes nothing and sends nothing.
   */
  async letReminderGo(actor: Actor, personId: PersonId, ref: RequestRef): Promise<LetGoResult> {
    const { access, clock, ids, keptBackReminders, requests } = this.parts;
    const decision = await access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    if (decision.via !== 'owner') return { ok: false, reason: 'only-the-owner' };
    if (!CAN_BE_REF.test(ref)) return NO_SUCH_REQUEST;
    const { damaged, requests: known } = await requests.list(personId);
    const refs = [...known, ...damaged].flatMap((each) => each.ref ?? []);
    if (!refs.includes(ref)) return NO_SUCH_REQUEST;
    // All others stay back then, each of its own. So their references have to be known.
    const isUnclear = (await keptBackReminders.of(personId)).damaged.length > 0;
    if (isUnclear && damaged.some((each) => each.ref === undefined)) {
      return { ok: false, reason: 'unreadable' };
    }
    const others = refs.filter((each) => each !== ref);
    await requests.letReminderGo(personId, ref, others, {
      at: clock.now(),
      entry: {
        id: asAuditEntryId(ids.newId()),
        personId,
        accountId: actor.accountId,
        action: 'reminder-wanted-again',
        details: { request: ref },
      },
    });
    // What somebody said that an answer means is another reason, and this does not undo it.
    const still = whyKeptBack(await keptBackReminders.of(personId), ref)?.reason;
    return { ok: true, ...(still === undefined ? {} : { stillKeptBack: still }) };
  }

  async runs(actor: Actor, personId: PersonId): Promise<Answer<AnswerOf<typeof ROUTES.runs>>> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const jobs = await this.parts.jobs.listNewest(personId, MOST_RUNS);
    const needs = await this.runsNeed.of(personId, jobs);
    const results = await this.runResults.of(personId, jobs);
    const runs = jobs.map((job) => this.runAnswer(job, needs.get(job.id), results.get(job.id)));
    return { ok: true, answer: { runs } };
  }

  private runAnswer(job: Job, needs?: RunNeeds, result?: string): RunAnswer {
    return runAnswer(job, needs, result, this.parts.lettersSoFar.of(job));
  }

  private async readLines(actor: Actor, personId: PersonId) {
    const received = await this.parts.replies.list(actor, personId);
    if (!received.ok) return received;
    const { readAt, damaged, ...list } = await this.parts.requests.list(personId);
    this.damage.report(`the list of ${personId}`, personId, damaged);
    const { replies, damaged: damagedReplies } = received;
    const putAway = await this.parts.requests.listPutAway(personId);
    const counted = await this.parts.countedLetters.of(personId, replies);
    const context = await this.context(actor, personId, received, counted);
    const waiting = withoutKeptBack(list.waiting, context.keptBack);
    const isBehind = await this.isBehind(actor, personId);
    const facts = { ...list, waiting, replies, damagedReplies, putAway, isBehind };
    const lines = linesOf(facts, context);
    const answer = {
      lines,
      readAt: readAt?.toISOString(),
      damaged: damaged.length,
      damagedReplies: damagedReplies.length,
    };
    return { ok: true, answer } as const;
  }

  /** Whether the letters can still have details from before, because the removal tool does not have those of now. */
  private async isBehind(actor: Actor, personId: PersonId): Promise<boolean> {
    const found = await this.parts.people.find(actor, personId);
    if (!found.ok) return false;
    return (await this.parts.folderDetails.versionIn(personId)) !== found.person.profileVersion;
  }

  /** Nothing sends by itself yet, so what waits always waits for somebody. */
  private async context(
    actor: Actor,
    personId: PersonId,
    { isOwner, replies }: Pick<Received, 'isOwner' | 'replies'>,
    { requests: counted }: CountedAsSent,
  ): Promise<LineContext> {
    const { accounts, clock, keptBackReminders, places } = this.parts;
    const who = await whoSaid(accounts, actor, isOwner, replies);
    return {
      who,
      nameOf: (account) => nameIn(who(account)),
      now: clock.now(),
      regulatorOf: places.regulatorOf,
      autopilotSendsIt: false,
      keptBack: await keptBackReminders.of(personId),
      isOwner,
      counted,
    };
  }

  private countedOf(
    personId: PersonId,
    { request, sent }: RequestWithLetters,
    replies: readonly ShownSummary[],
  ): Promise<CountedAsSent> {
    return this.parts.countedLetters.among(personId, { requests: [request], sent }, replies);
  }

  private async find(personId: PersonId, ref: RequestRef) {
    const what = `${ref} of ${personId}`;
    try {
      const found = await this.parts.requests.find(personId, ref);
      this.damage.report(what, personId, found?.damaged ?? []);
      return found;
    } catch (error) {
      if (!(error instanceof UnreadableRequestError)) throw error;
      this.damage.report(what, personId, [error.damage]);
      return 'unreadable' as const;
    }
  }

  /** Undefined for somebody whose details are damaged. The jobs are the newest first. */
  private async stuck(
    person: Person | undefined,
    mailbox: MailConnection | undefined,
    jobs: readonly Job[],
  ): Promise<Stuck | undefined> {
    if (person?.profile === undefined) return 'no-details';
    if (person.consent === undefined) return 'no-consent';
    if (this.parts.places.of(person.profile)?.hasLetters !== true) return 'no-letters-here';
    const atWork = new Set(jobs.filter(isOpen).map(({ id }) => id));
    const inDoubt = await this.parts.sendings.listInDoubt(person.id);
    // Those `to-mark` have their answer, and a send that is still at work gives one by itself.
    if (inDoubt.some(({ state, jobId }) => state !== 'to-mark' && !atWork.has(jobId))) {
      return 'open-question';
    }
    if (mailbox !== undefined) return this.mailboxProblem(mailbox);
    return person.sendsByHand ? undefined : 'no-mailbox';
  }

  private async mailboxProblem(mailbox: MailConnection): Promise<Stuck | undefined> {
    const { personId, secretState, settings, lastTest } = mailbox;
    if (secretState !== 'stored' || !checkMailSettings(settings).ok) return 'reconnect-mailbox';
    // A job whose password was refused is noted there too.
    const test = readMailTest(lastTest);
    const isRefused = test.state === 'failed' && test.problem === 'wrong-password';
    if (isRefused) return 'mailbox-refused';
    if (connectedSettings(mailbox) === undefined) return 'mailbox-not-ready';
    const look = await this.parts.looks.find(personId);
    return look?.whyNot === 'mailbox-stops-reading' ? look.whyNot : undefined;
  }
}

type Received = Extract<RepliesResult, { readonly ok: true }>;

/**
 * The number that the company gave for the request can be from a mail whose text only the owner of the person
 * gets (#474), and the record does not say from which one it is. So helpers do not get it when there is such a
 * reply to the request, or one that is damaged and can be such a reply.
 */
const showsTheirNumber = ({ isOwner, replies, damaged }: Received): boolean =>
  isOwner || (damaged.length === 0 && !replies.some(({ forOwnerOnly }) => forOwnerOnly));

/** For the history, also once the request is settled. A reminder that went all the same says more than that. */
function leftOutOf(
  { ref, reminder }: KnownRequest,
  { keptBack }: StatusContext,
): { readonly since: Date | undefined } | undefined {
  const kept = whyKeptBack(keptBack, ref);
  const mayHaveGone = reminder === 'sent' || reminder === 'no_further' || reminder === 'unknown';
  return kept?.reason === 'left-out' && !mayHaveGone ? kept : undefined;
}

const NO_SUCH_REQUEST = { ok: false, reason: 'no-such-request' } as const;
/** Not how upstream writes one, only what a database can look for. */
const CAN_BE_REF = /^[\w-]{1,100}$/;
