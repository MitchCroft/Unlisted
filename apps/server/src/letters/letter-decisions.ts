import { isDeepStrictEqual } from 'node:util';
import {
  answersIn,
  canBeSetAside,
  Allowance,
  OneAtATime,
  asSendId,
  canReport,
  fingerprintOf,
  formFingerprint,
  isFormWaiting,
  letterName,
  whatToAct,
  type AccessService,
  type Actor,
  type Answer,
  type AnswerResponse,
  type AnswerToList,
  type FormProblem,
  type Job,
  type JobArguments,
  type JobRepository,
  type LetterId,
  type NamedLetter,
  type NewJob,
  type PastedAnswer,
  type PersonId,
  type RequestRepository,
  type RunAnswer,
  type SameTextBefore,
  type SendId,
  type SendingRepository,
  type Sendings,
  type ShownOnPage,
  type TextHash,
  type Timers,
  type WhatWasShown,
} from '@unlisted/core';
import type { HistoryLine } from '@unlisted/upstream-adapter';
import { isOpen, runAnswer } from '../requests/run-answer.js';
import type { JobStarts, StartableKind } from '../worker/job-starts.js';
import type { GoneByFolder, LettersFromJobs } from './gone-by-folder.js';
import { lastSend, type LastSendParts } from './last-send.js';

export interface LetterDecisionsParts {
  readonly access: Pick<AccessService, 'authorise'>;
  /** The only way to approve and to answer. */
  readonly decide: Pick<Sendings, 'approve' | 'answer' | 'answerList'>;
  readonly sendings: LastSendParts['sendings'] & Pick<SendingRepository, 'act'>;
  readonly requests: Pick<RequestRepository, 'load'>;
  readonly jobs: Pick<JobRepository, 'find' | 'listNewest'>;
  readonly goneByFolder: Pick<GoneByFolder, 'of'>;
  readonly jobStarts: Pick<JobStarts, 'add'>;
  readonly hash: TextHash;
  readonly readHistoryLine: (line: string) => Pick<HistoryLine, 'isIdDemandOfForm' | 'toldThem'>;
  readonly timers: Pick<Timers, 'now'>;
}

/**
 * So many for a person at once, and then one more every 5 minutes. Approving starts a job past the limit of
 * `JobStarts`, and each job connects to the person's mail server.
 */
export const SENDS = { atOnce: 12, inMs: 60 * 60_000 } as const;
/**
 * After a send that was cut off, two answers are enough: one list of what went, and one of what counts where
 * somebody cannot tell. But each letter that the removal tool could not be told of has a question of its own, and a
 * day has about 50. An answer sends nothing, and the job that it starts only reads and writes the folder.
 */
export const ANSWERS_ABOUT_LETTERS = { atOnce: 120, inMs: 60 * 60_000 } as const;

type WhoMayNot = 'no_such_person' | 'no_access' | 'insufficient_right' | 'only-the-owner';

export type DecisionRefusal =
  | {
      readonly ok: false;
      readonly reason:
        | WhoMayNot
        | 'folder-unreadable'
        | 'letters-on-their-way'
        | 'letters-changed'
        | 'look-failed'
        | 'mailbox-not-ready'
        | 'no-consent'
        | 'nothing-to-send'
        | 'open-question'
        | 'still-telling';
    }
  | {
      readonly ok: false;
      readonly reason: 'may-arrive-twice';
      readonly letters: readonly NamedLetter[];
    }
  | { readonly ok: false; readonly reason: 'too-often'; readonly seconds: number };

type WhyNoJob =
  'no_such_person' | 'letters-changed' | 'letters-on-their-way' | 'open-question' | 'still-telling';

export type Decided = { readonly ok: true } | DecisionRefusal;
/** With `startedBefore`, letters were on their way already, and this press let none go. */
export type Pressed = { readonly ok: true; readonly startedBefore?: true } | DecisionRefusal;
export type Started = { readonly ok: true; readonly run: RunAnswer } | DecisionRefusal;

export type FormResult = Started | { readonly ok: false; readonly reason: 'no-such-request' };

/** As many as `RequestAnswers` shows. Those that wait or run are among the newest. */
const MOST_RUNS = 100;
const BEFORE = { ok: true, startedBefore: true } as const;
const ON_THEIR_WAY = { ok: false, reason: 'letters-on-their-way' } as const;
const LETTERS_CHANGED = { ok: false, reason: 'letters-changed' } as const;
/** Takes out what is not chosen, and writes nothing new. */
const ONLY_TAKE_OUT: JobArguments = { atMostLetters: 0, atMostForms: 0 };
export const onlyTakesOut = ({
  arguments: about,
  kind,
}: Pick<Job, 'arguments' | 'kind'>): boolean =>
  kind === 'prepare' && isDeepStrictEqual({ ...about }, { ...ONLY_TAKE_OUT });

/**
 * What a person decides about letters, as a page sends it. Who may do it is asked first, so that a wait and
 * every other answer tells a stranger nothing.
 *
 * What was on the screen is passed on as it came, and nothing of it is worked out here: `Sendings` and the
 * jobs compare it with what is there. A second press starts nothing.
 */
export class LetterDecisions {
  private readonly sends = new Allowance(SENDS.atOnce, SENDS.inMs);
  private readonly answers = new Allowance(
    ANSWERS_ABOUT_LETTERS.atOnce,
    ANSWERS_ABOUT_LETTERS.inMs,
  );
  /** So that a double press starts one job or one send, and counts once. */
  private readonly turns = new OneAtATime<PersonId>();

  constructor(private readonly parts: LetterDecisionsParts) {}

  /**
   * Lets exactly these letters go. `sending` then says how far they are, also after a second press. That one
   * can come from another page, where somebody has chosen other letters.
   */
  async send(actor: Actor, personId: PersonId, shown: WhatWasShown): Promise<Pressed> {
    const refusal = await this.unlessOwner(actor, personId);
    if (refusal !== undefined) return refusal;
    return this.turns.run(personId, async () => {
      // Before the limit: whoever pressed twice gets the answer of the first press.
      if ((await lastSend(this.parts, personId)).isAtWork) return BEFORE;
      const answer = await this.limited(this.sends, personId, async () => {
        const result = await this.parts.decide.approve(actor, personId, shown);
        if (result.ok) return { ok: true };
        switch (result.reason) {
          case 'look-again':
            return LETTERS_CHANGED;
          case 'may-arrive-twice':
            return { ...result, letters: await this.named(personId, result.letters) };
          case 'on-their-way':
            return ON_THEIR_WAY;
          default:
            return { ok: false, reason: result.reason };
        }
      });
      // Another process was faster. That is a second press too, and has not counted.
      return !answer.ok && answer.reason === 'letters-on-their-way' ? BEFORE : answer;
    });
  }

  /** What became of letters that nobody knows about. */
  async answer(
    actor: Actor,
    personId: PersonId,
    { sendId, ...about }: Omit<Answer, 'at' | 'sendId'> & { readonly sendId: string },
    fromJobs: LettersFromJobs,
  ): Promise<Decided> {
    return this.noted(actor, personId, { sendId, letters: about.letters, fromJobs }, (its) =>
      this.parts.decide.answer(actor, personId, { ...about, sendId: its }),
    );
  }

  /** The same for each letter of a list, or what counts for it, in one step. It counts as one answer. */
  async answerList(
    actor: Actor,
    personId: PersonId,
    { about, sendId }: Pick<AnswerToList, 'about'> & { readonly sendId: string },
    fromJobs: LettersFromJobs,
  ): Promise<Decided> {
    const letters = answersIn(about).answers.flatMap((answer) => answer.letters);
    return this.noted(actor, personId, { sendId, letters, fromJobs }, (its) =>
      this.parts.decide.answerList(actor, personId, { about, sendId: its }),
    );
  }

  private async noted(
    actor: Actor,
    personId: PersonId,
    {
      sendId,
      ...about
    }: {
      readonly sendId: string;
      readonly letters: readonly LetterId[];
      readonly fromJobs: LettersFromJobs;
    },
    answer: (sendId: SendId) => Promise<AnswerResponse>,
  ): Promise<Decided> {
    const refusal = await this.unlessOwner(actor, personId);
    if (refusal !== undefined) return refusal;
    if (!CAN_BE_ID.test(sendId)) return LETTERS_CHANGED;
    return this.limited(this.answers, personId, async () => {
      const noAnswer = await this.unlessKnown(personId, sendId, about);
      if (noAnswer !== undefined) return noAnswer;
      const result = await answer(asSendId(sendId));
      if (result.ok) return result;
      if (result.reason === 'on-their-way') return ON_THEIR_WAY;
      return result.reason === 'look-again'
        ? LETTERS_CHANGED
        : { ok: false, reason: result.reason };
    });
  }

  /**
   * Nobody is asked about a letter that went for certain, so an answer about one comes from an older page. While the
   * folder cannot be read, any of them can be one.
   */
  private async unlessKnown(
    personId: PersonId,
    sendId: string,
    {
      fromJobs,
      letters,
    }: { readonly letters: readonly LetterId[]; readonly fromJobs: LettersFromJobs },
  ): Promise<DecisionRefusal | undefined> {
    const { inDoubt, isAtWork } = await lastSend(this.parts, personId);
    // The step that saves the answer says so.
    if (isAtWork) return undefined;
    const names = new Set(letters.map(letterName));
    const its = inDoubt.filter((each) => each.sendId === sendId && names.has(letterName(each)));
    const known = await this.parts.goneByFolder.of(personId, its, fromJobs);
    if (known === 'unreadable') return { ok: false, reason: 'folder-unreadable' };
    return its.some((letter) => known.has(letterName(letter))) ? LETTERS_CHANGED : undefined;
  }

  /** Leaves these out from now on. Only the owner decides that, as `ActOnLetters` asks once more. */
  async setAside(
    actor: Actor,
    personId: PersonId,
    shown: readonly ShownOnPage[],
  ): Promise<Started> {
    const refusal = await this.unlessOwner(actor, personId);
    return refusal ?? this.act(actor, personId, 'set-aside', shown);
  }

  /** The person has sent it from their own mailbox. */
  async markSent(actor: Actor, personId: PersonId, shown: ShownOnPage): Promise<Started> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return this.act(actor, personId, 'mark-sent', [shown]);
  }

  /** After a send that ended with `not-chosen`. */
  async takeOutNotChosen(actor: Actor, personId: PersonId): Promise<Started> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return this.turns.run(personId, async () => {
      const again = await this.openRun(personId, 'prepare', ONLY_TAKE_OUT);
      return again ?? this.takeOut(actor, personId);
    });
  }

  /**
   * Right after somebody chose fewer companies: the same job, if it can find anything. The choice has to be
   * saved by then, because a job reads it when it begins.
   */
  async takeOutAfterChoice(actor: Actor, personId: PersonId): Promise<Started | 'not-needed'> {
    return this.turns.run(personId, async () => {
      const { jobs, requests } = this.parts;
      const writing = (await jobs.listNewest(personId, MOST_RUNS)).filter(
        (job) => job.kind === 'prepare' && isOpen(job),
      );
      if (writing.some(({ state }) => state === 'queued')) return 'not-needed';
      // One that runs may have the choice from before, and what it writes is not among those that wait yet.
      if (writing.length === 0) {
        const stored = await requests.load(personId);
        const mayWait =
          stored?.waiting.some(({ kind }) => kind === 'first-letter') === true ||
          (stored?.damaged.waiting.length ?? 0) > 0;
        if (!mayWait) return 'not-needed';
      }
      return this.takeOut(actor, personId);
    });
  }

  private async takeOut(actor: Actor, personId: PersonId): Promise<Started> {
    const { inDoubt, isAtWork } = await lastSend(this.parts, personId);
    if (isAtWork) return ON_THEIR_WAY;
    // As `OpenQuestions` has it: once the person has said something, the job is told of the others.
    if (inDoubt.some(({ state }) => state === 'open')) {
      return { ok: false, reason: 'open-question' };
    }
    return this.start(actor, personId, 'prepare', ONLY_TAKE_OUT);
  }

  private act(
    actor: Actor,
    personId: PersonId,
    action: 'set-aside' | 'mark-sent',
    shown: readonly ShownOnPage[],
  ): Promise<Started> {
    const inOrder = [...shown].sort((a, b) => (letterName(a) < letterName(b) ? -1 : 1));
    const about = whatToAct(action, inOrder);
    // The job compares them once more with what the removal tool has then. What is odd does not get there.
    return this.once(actor, personId, about, () => this.areWaiting(personId, inOrder, action));
  }

  /** What the person says about a form, as it was on their screen. */
  async aboutForm(
    actor: Actor,
    personId: PersonId,
    { fingerprint, ref }: ShownOnPage,
    said: 'submitted' | FormProblem,
  ): Promise<FormResult> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    const isThere = (await this.parts.requests.load(personId))?.requests.some(
      (each) => each.ref === ref,
    );
    if (isThere !== true) return { ok: false, reason: 'no-such-request' };
    const shown = [{ ref, fingerprint }];
    const about: JobArguments =
      said === 'submitted'
        ? whatToAct('mark-sent', shown)
        : { ...whatToAct('report-form', shown), problem: said };
    return this.once(actor, personId, about, async () => {
      const { hash, readHistoryLine, requests } = this.parts;
      const form = (await requests.load(personId))?.requests.find((each) => each.ref === ref);
      if (form?.formText === undefined) return false;
      const { formText, log, state } = form;
      const isSame = formFingerprint({ ref: form.ref, formText }, hash) === fingerprint;
      if (said === 'submitted') return isSame && isFormWaiting(form);
      const history = log.map(readHistoryLine);
      // The removal tool would refuse it, each time.
      if (history.some(({ toldThem }) => toldThem === said)) return false;
      const isSaid = history.some(({ isIdDemandOfForm }) => isIdDemandOfForm);
      const asItIs = { formText, state, ...(isSaid ? { formDemandsId: true as const } : {}) };
      return isSame && canReport(said, asItIs);
    });
  }

  /** The same press again while it is not done yet gives the run of the first one. */
  private once(
    actor: Actor,
    personId: PersonId,
    about: JobArguments,
    isStillSo: () => Promise<boolean>,
  ): Promise<Started> {
    return this.turns.run(personId, async () => {
      const again = await this.openRun(personId, 'act', about);
      if (again !== undefined) return again;
      const refusal = await this.unlessFree(personId);
      if (refusal !== undefined) return refusal;
      return (await isStillSo()) ? this.queueAct(actor, personId, about) : LETTERS_CHANGED;
    });
  }

  /** Why nothing can be decided now: letters are on their way, or nobody knows yet what became of some. */
  async unlessFree(personId: PersonId): Promise<DecisionRefusal | undefined> {
    const { inDoubt, isAtWork } = await lastSend(this.parts, personId);
    if (isAtWork) return ON_THEIR_WAY;
    if (inDoubt.length === 0) return undefined;
    const isTold = inDoubt.every(({ state }) => state === 'to-mark');
    return { ok: false, reason: isTold ? 'still-telling' : 'open-question' };
  }

  /** Queues a job `act`, if nobody has approved letters meanwhile: the step that saves the job looks once more. */
  private queueAct(actor: Actor, personId: PersonId, about: JobArguments): Promise<Started> {
    return this.start(actor, personId, 'act', about, async (job) =>
      whyNotQueued(await this.parts.sendings.act(personId, about, job)),
    );
  }

  /**
   * As `queueAct`, and stores the answer that somebody pasted in the same step. The same words that wait
   * already give the run of the first press.
   */
  async queueAnswer(
    actor: Actor,
    personId: PersonId,
    about: JobArguments,
    answer: Pick<PastedAnswer, 'ref' | 'text'>,
  ): Promise<Started | { readonly ok: false; readonly reason: 'same-answer' }> {
    let same: SameTextBefore | undefined;
    const started = await this.start(actor, personId, 'act', about, async (job) => {
      const result = await this.parts.sendings.act(personId, about, job, answer);
      if (typeof result === 'object') same = result;
      return whyNotQueued(result);
    });
    if (started.ok || same === undefined) return started;
    const first = same.for && (await this.parts.jobs.find(personId, same.for));
    return first ? { ok: true, run: runAnswer(first) } : { ok: false, reason: 'same-answer' };
  }

  /** Whether each of these waits exactly as it was shown, and is there once. */
  private async areWaiting(
    personId: PersonId,
    shown: readonly ShownOnPage[],
    action: 'set-aside' | 'mark-sent',
  ): Promise<boolean> {
    const { hash, requests } = this.parts;
    const stored = await requests.load(personId);
    const waiting = new Map(
      stored?.waiting.map((letter) => [letterName(letter), fingerprintOf(letter, hash)]),
    );
    const names = new Set(shown.map(letterName));
    return (
      names.size > 0 &&
      names.size === shown.length &&
      (action === 'mark-sent' || canBeSetAside(shown, stored?.requests ?? [])) &&
      shown.every((letter) => waiting.get(letterName(letter)) === letter.fingerprint)
    );
  }

  /** The same thing was asked for already, and is not done yet. */
  private async openRun(
    personId: PersonId,
    kind: StartableKind,
    about: JobArguments,
  ): Promise<Started | undefined> {
    const job = (await this.parts.jobs.listNewest(personId, MOST_RUNS)).find(
      (each) =>
        each.kind === kind &&
        isOpen(each) &&
        isDeepStrictEqual({ ...each.arguments }, { ...about }),
    );
    return job && { ok: true, run: runAnswer(job) };
  }

  private async start(
    actor: Actor,
    personId: PersonId,
    kind: StartableKind,
    about: JobArguments,
    save?: (job: NewJob) => Promise<WhyNoJob | undefined>,
  ): Promise<Started> {
    const { jobStarts, jobs } = this.parts;
    const started = await jobStarts.add(actor, personId, kind, about, save);
    if (!started.queued) {
      return started.reason === 'too-often'
        ? { ok: false, reason: 'too-often', seconds: started.seconds }
        : { ok: false, reason: started.reason };
    }
    const job = await jobs.find(personId, started.jobId);
    // The person was deleted at this moment.
    if (job === undefined) return { ok: false, reason: 'no_such_person' };
    return { ok: true, run: runAnswer(job) };
  }

  private async unlessOwner(
    actor: Actor,
    personId: PersonId,
  ): Promise<{ readonly ok: false; readonly reason: WhoMayNot } | undefined> {
    const decision = await this.parts.access.authorise(actor, personId, 'manage');
    if (!decision.allowed) return { ok: false, reason: decision.reason };
    return decision.via === 'owner' ? undefined : { ok: false, reason: 'only-the-owner' };
  }

  /** What was refused does not count, as in `JobStarts`. It counts in the memory of this process. */
  private async limited(
    allowance: Allowance,
    personId: PersonId,
    decide: () => Promise<Decided>,
  ): Promise<Decided> {
    const now = this.parts.timers.now();
    const waitMs = allowance.waitFor(personId, now);
    if (waitMs > 0) {
      return { ok: false, reason: 'too-often', seconds: Math.ceil(waitMs / 1000) };
    }
    // Before it is done, so that many at the same moment do not get through.
    allowance.take(personId, now);
    let isDone = false;
    try {
      const result = await decide();
      isDone = result.ok;
      return result;
    } finally {
      if (!isDone) allowance.giveBack(personId);
    }
  }

  private async named(
    personId: PersonId,
    letters: readonly LetterId[],
  ): Promise<readonly NamedLetter[]> {
    const names = new Set(letters.map(letterName));
    const waiting = (await this.parts.requests.load(personId))?.waiting ?? [];
    return waiting
      .filter((letter) => names.has(letterName(letter)))
      .map(({ brokerName: company, followUp, kind, ref }) => ({
        ref,
        ...(followUp === undefined ? {} : { followUp }),
        company,
        kind,
      }));
  }
}

/** In the words of a refusal. The caller says more about the same text. */
function whyNotQueued(result: Awaited<ReturnType<SendingRepository['act']>>): WhyNoJob | undefined {
  if (typeof result === 'object') return LETTERS_CHANGED.reason;
  if (result === 'queued') return undefined;
  if (result === 'no-such-person') return 'no_such_person';
  return result === 'on-their-way' ? ON_THEIR_WAY.reason : result;
}

/** Not how the app writes one, only what a database can look for. */
const CAN_BE_ID = /^[\w-]{1,100}$/;
