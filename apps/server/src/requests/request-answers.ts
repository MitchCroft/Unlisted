import {
  UnreadableRequestError,
  checkMailSettings,
  connectedSettings,
  formFingerprint,
  isFormOnHold,
  type AccessService,
  type Actor,
  type AnswerOf,
  type Clock,
  type CredentialStore,
  type EventRepository,
  type Hold,
  type Job,
  type JobRepository,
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
  type ROUTES,
  type RunAnswer,
  type RunNeeds,
  type SendingRepository,
  type StatusContext,
  type Stuck,
  type TextHash,
  type WaitingFormRepository,
  readMailTest,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import { waitingLetterAnswer } from '../letters/waiting-letter.js';
import type { KnownPlaces } from '../people/known-places.js';
import type { LettersSoFar } from '../worker/letters-so-far.js';
import { DamageReports } from './damage-reports.js';
import { formAnswer } from './form-answer.js';
import {
  complaintOf,
  filtered,
  lineOf,
  linesOf,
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
  readonly people: Pick<People, 'find'>;
  readonly requests: Pick<
    RequestRepository,
    'list' | 'find' | 'listPutAway' | 'putAway' | 'bringBack'
  >;
  readonly replies: Pick<Replies, 'list'>;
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
  readonly hash: TextHash;
  readonly clock: Clock;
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
    const answer = {
      readAt,
      ...summaryOf(lines),
      running: open && this.runAnswer(open),
      stuck: hold ? 'on-hold' : await this.stuck(found.ok ? found.person : undefined, jobs),
      hold,
      damaged,
      damagedReplies,
      // What cannot be read may have gone.
      canFindReplies:
        (damaged > 0 || lines.some(({ sentAt }) => sentAt !== undefined)) &&
        (await this.parts.mailboxes.listMailConnections(personId)).length > 0,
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
    const { request, waiting, sent, damaged } = found;
    const { replies } = received;
    const { state, law, bouncedTo } = request;
    const showsNumber = showsTheirNumber(received);
    const theirRef = showsNumber ? request.theirRef : undefined;
    const undone = await this.parts.sendings.listUndone(personId);
    const putAway = await this.parts.requests.listPutAway(personId);
    const history = request.log
      .map(this.parts.readHistoryLine)
      .filter(({ hasTheirNumber }) => showsNumber || !hasTheirNumber);
    return {
      ok: true,
      answer: {
        ...lineOf(request, waiting, replies, this.context(), received.damaged, putAway),
        timeline: timelineOf({ request, sent, replies, history }),
        waiting: waiting.map((letter) =>
          waitingLetterAnswer(this.parts, letter, law, sent, undone),
        ),
        damagedLetters: damaged.length,
        damagedReplies: received.damaged.length,
        damagedToRead: received.damaged.flatMap(({ id, isRead }) =>
          id === undefined || isRead === true ? [] : [id],
        ),
        form: formAnswer(this.parts, request, await this.parts.forms.find(personId, request.ref)),
        formOnHold: isFormOnHold(request)
          ? formFingerprint({ ref: request.ref, formText: request.formText ?? '' }, this.parts.hash)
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
    const { request, waiting } = found;
    const { toDo } = lineOf(request, waiting, received.replies, this.context(), received.damaged);
    if (toDo !== 'complain') return { ok: false, reason: 'changed-since' };
    const about = complaintOf(request, received.replies, received.damaged);
    const isKept = await requests.putAway(personId, ref, about);
    return isKept ? { ok: true } : { ok: false, reason: 'no_such_person' };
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
    const lines = linesOf({ ...list, replies, damagedReplies, putAway }, this.context());
    const answer = {
      lines,
      readAt: readAt?.toISOString(),
      damaged: damaged.length,
      damagedReplies: damagedReplies.length,
    };
    return { ok: true, answer } as const;
  }

  /** Nothing sends by itself yet, so what waits always waits for somebody. */
  private context(): StatusContext {
    const { clock, places } = this.parts;
    return { now: clock.now(), regulatorOf: places.regulatorOf, autopilotSendsIt: false };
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
    return this.mailboxProblem(person.id);
  }

  private async mailboxProblem(personId: PersonId): Promise<Stuck | undefined> {
    const [mailbox] = await this.parts.mailboxes.listMailConnections(personId);
    if (mailbox === undefined) return 'no-mailbox';
    const { secretState, settings, lastTest } = mailbox;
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

/**
 * The number that the company gave for the request can be from a mail whose text only the owner of the person
 * gets (#474), and the record does not say from which one it is. So helpers do not get it when there is such a
 * reply to the request, or one that is damaged and can be such a reply.
 */
const showsTheirNumber = ({
  isOwner,
  replies,
  damaged,
}: Extract<RepliesResult, { readonly ok: true }>): boolean =>
  isOwner || (damaged.length === 0 && !replies.some(({ forOwnerOnly }) => forOwnerOnly));

const NO_SUCH_REQUEST = { ok: false, reason: 'no-such-request' } as const;
/** Not how upstream writes one, only what a database can look for. */
const CAN_BE_REF = /^[\w-]{1,100}$/;
