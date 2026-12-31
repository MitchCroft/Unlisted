import {
  UnreadableRequestError,
  checkMailSettings,
  fingerprintOf,
  type AccessService,
  type Actor,
  type AnswerOf,
  type Clock,
  type CredentialStore,
  type Damage,
  type Hold,
  type Job,
  type JobRepository,
  type KeptLetter,
  type Logger,
  type People,
  type Person,
  type PersonId,
  type Refused,
  type Replies,
  type RequestRef,
  type RequestRepository,
  type ROUTES,
  type SendingRepository,
  type StatusContext,
  type Stuck,
  type TextHash,
  type WaitingLetter,
  type WaitingLetterAnswer,
  readMailTest,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import type { KnownPlaces } from '../people/known-places.js';
import { filtered, lineOf, linesOf, sorted, summaryOf, type Wanted } from './request-lines.js';
import { openJobOf, runAnswer } from './run-answer.js';
import { timelineOf } from './timeline.js';

export interface RequestAnswersParts {
  readonly access: AccessService;
  readonly people: Pick<People, 'find'>;
  readonly requests: Pick<RequestRepository, 'list' | 'find'>;
  readonly replies: Pick<Replies, 'list'>;
  readonly jobs: Pick<JobRepository, 'listNewest'>;
  readonly sendings: Pick<SendingRepository, 'listInDoubt'>;
  readonly mailboxes: Pick<CredentialStore, 'listMailConnections'>;
  readonly places: KnownPlaces;
  readonly readHistoryLine: (line: string) => HistoryLine;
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

const MOST_RUNS = 100;

/**
 * What the pages get to know about the requests of a person. Each method asks who may see the person first,
 * and says nothing else to those who may not. Whoever may see them gets the same as the owner. What a
 * company wrote is in none of the answers, only that it did.
 */
export class RequestAnswers {
  /** Which damage is in the log. What can be read again is taken out. */
  private readonly reported = new Map<string, string>();

  constructor(private readonly parts: RequestAnswersParts) {}

  async overview(
    actor: Actor,
    personId: PersonId,
    holdOf: HoldOf,
  ): Promise<Answer<AnswerOf<typeof ROUTES.overview>>> {
    const read = await this.readLines(actor, personId);
    if (!read.ok) return read;
    // When the details are damaged, what is stored about the requests is still there.
    const found = await this.parts.people.find(actor, personId);
    const { lines, readAt, damaged } = read.answer;
    const jobs = await this.parts.jobs.listNewest(personId, MOST_RUNS);
    const open = openJobOf(jobs);
    // While a job is at work, nobody can say whether it leaves the folder as it should be.
    const hold = open === undefined ? await holdOf(personId) : undefined;
    const answer = {
      readAt,
      ...summaryOf(lines),
      running: open && runAnswer(open),
      stuck: hold ? 'on-hold' : await this.stuck(found.ok ? found.person : undefined, jobs),
      hold,
      damaged,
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
    const { lines, readAt, damaged } = read.answer;
    const requests = sorted(filtered(lines, filter), sort);
    return { ok: true, answer: { requests, total: lines.length, damaged, readAt } };
  }

  async request(
    actor: Actor,
    personId: PersonId,
    ref: RequestRef,
  ): Promise<
    | Answer<AnswerOf<typeof ROUTES.request>>
    | { readonly ok: false; readonly reason: 'no-such-request' | 'unreadable' }
  > {
    if (!CAN_BE_REF.test(ref)) return NO_SUCH_REQUEST;
    const received = await this.parts.replies.list(actor, personId, ref);
    if (!received.ok) return received;
    const found = await this.find(personId, ref);
    if (found === 'unreadable') return { ok: false, reason: 'unreadable' };
    if (found === undefined) return NO_SUCH_REQUEST;
    const { request, waiting, sent, damaged } = found;
    const { replies } = received;
    const { state, law, theirRef, bouncedTo } = request;
    const history = request.log.map(this.parts.readHistoryLine);
    return {
      ok: true,
      answer: {
        ...lineOf(request, waiting, replies, this.context()),
        timeline: timelineOf({ request, sent, replies, history }),
        waiting: waiting.map((letter) => this.waitingLetter(letter, law, sent)),
        damagedLetters: damaged.length,
        // Only upstream knows the page of a form, and no request may start it. That comes with #183.
        form: undefined,
        expert: { state, law, theirRef, bouncedTo },
      },
    };
  }

  async runs(actor: Actor, personId: PersonId): Promise<Answer<AnswerOf<typeof ROUTES.runs>>> {
    const decision = await this.parts.access.authorise(actor, personId, 'view');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const jobs = await this.parts.jobs.listNewest(personId, MOST_RUNS);
    return { ok: true, answer: { runs: jobs.map(runAnswer) } };
  }

  private async readLines(actor: Actor, personId: PersonId) {
    const received = await this.parts.replies.list(actor, personId);
    if (!received.ok) return received;
    const { readAt, damaged, ...list } = await this.parts.requests.list(personId);
    this.reportDamaged(`the list of ${personId}`, personId, damaged);
    const lines = linesOf({ ...list, replies: received.replies }, this.context());
    const answer = { lines, readAt: readAt?.toISOString(), damaged: damaged.length };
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
      this.reportDamaged(what, personId, found?.damaged ?? []);
      return found;
    } catch (error) {
      if (!(error instanceof UnreadableRequestError)) throw error;
      this.reportDamaged(what, personId, [error.damage]);
      return 'unreadable' as const;
    }
  }

  private waitingLetter(
    letter: WaitingLetter,
    law: string | undefined,
    sent: readonly (KeptLetter | 'unreadable')[],
  ): WaitingLetterAnswer {
    const { ref, followUp, kind, brokerName: company, to, subject, text, byHandOnly } = letter;
    const before = sent.findLast(
      (one) => one !== 'unreadable' && one.text === text && (one.to ?? to) === to,
    );
    return {
      ref,
      ...(followUp === undefined ? {} : { followUp }),
      company,
      kind,
      to,
      subject,
      text,
      byHandOnly,
      law: law === undefined ? undefined : this.parts.places.lawNameOf(law),
      fingerprint: fingerprintOf(letter, this.parts.hash),
      // The letters of all companies say which one is not chosen any more (#184).
      isChosen: true,
      wentAlready:
        before === undefined || before === 'unreadable'
          ? undefined
          : { at: before.sentAt?.toISOString() },
    };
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
    // A job whose password was refused is noted there too. There is no word yet for another problem.
    const test = readMailTest(lastTest);
    const isRefused = test.state === 'failed' && test.problem === 'wrong-password';
    return isRefused ? 'mailbox-refused' : undefined;
  }

  /** One entry for each damage, and the next one when it is another. A page may ask often. */
  private reportDamaged(what: string, personId: PersonId, damaged: readonly Damage[]): void {
    if (damaged.length === 0) {
      this.reported.delete(what);
      return;
    }
    const column = [...new Set(damaged.map(({ place }) => place))].sort().join(', ');
    const known = `${String(damaged.length)} ${column}`;
    if (this.reported.get(what) === known) return;
    this.reported.set(what, known);
    this.parts.logger.error(
      'Something stored about the requests of a person cannot be read and is left out. The next ' +
        'job of the person that reads their folder writes requests again, but not letters that went',
      { personId, damaged: damaged.length, column },
    );
  }
}

const NO_SUCH_REQUEST = { ok: false, reason: 'no-such-request' } as const;
/** Not how upstream writes one, only what a database can look for. */
const CAN_BE_REF = /^[\w-]{1,100}$/;
const isOpen = ({ state }: Job): boolean => state === 'queued' || state === 'running';
