import { UnreadableJobError, checkJobArguments, isInARound, jobFailureOf } from '@unlisted/core';
import type {
  AccessDecision,
  AccessService,
  Clock,
  Events,
  IdGenerator,
  Job,
  JobEnd,
  JobFailure,
  JobHandlers,
  JobId,
  JobRepository,
  JobStart,
  Logger,
  PersonId,
  Timers,
} from '@unlisted/core';
import { AbandonedJobs } from './abandoned-jobs.js';
import { AnswerLimit, NoAnswerError, TooManyUnansweredError } from './answer-limit.js';
import { describeError } from './describe-error.js';
import { HeldJob } from './held-job.js';
import {
  JOB_LIMITS,
  LONGEST_WAIT_TO_CLAIM_MS,
  STANDS_STILL_AFTER_MS,
  type JobLimits,
} from './job-limits.js';
import { UntoldFailures } from './untold-failures.js';

export interface JobRunnerParts {
  readonly repository: JobRepository;
  readonly access: AccessService;
  readonly handlers: JobHandlers;
  /** Gets `job_failed` for every failed job. No handler raises it. */
  readonly events: Pick<Events, 'raise'>;
  readonly clock: Clock;
  readonly timers: Timers;
  /** For the marks that tell one start of a job from another. */
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Tests use shorter times. */
  readonly limits?: Partial<JobLimits>;
}

type Outcome = { readonly exitCode: number | undefined } & (
  { readonly state: 'done' } | { readonly state: 'failed'; readonly failure: JobFailure }
);
/** The log uses these words. */
type Work = 'starting jobs' | 'finding jobs that were cut off' | 'saving the end of a job';

const failed = (failure: JobFailure, exitCode?: number): Outcome => ({
  state: 'failed',
  exitCode,
  failure,
});

/**
 * Runs the jobs in the queue: a few at a time, and never two for one person (docs/design.md, isolation
 * rule 4). Several processes can each have a runner on one database.
 *
 * - A person is free again only when their job has really ended, also after it was told to stop.
 * - A job is started once, by the runner that claimed it. Whatever goes wrong after the claim, it ends
 *   as failed, and only a person starts it again. Everybody who may manage the person is told, with the
 *   reason.
 * - Right before a job starts, the database confirms that it is still ours. So a job may also start
 *   when the answer to its claim came late.
 * - Whether a process is still there is told by signs of life, never by the time of day.
 *
 * What has to happen before or after every job, while the person is still locked, belongs around the
 * handlers that are passed in.
 */
export class JobRunner {
  private readonly limits: JobLimits;
  private readonly answers: AnswerLimit;
  private readonly abandoned: AbandonedJobs;
  private readonly untold: UntoldFailures;
  /** By their marks. A job is here from its claim until its end is saved. */
  private readonly held = new Map<string, HeldJob>();
  /**
   * Every job that this process has started. A database can lose the start of a job, and then the job
   * waits again as if nothing had happened. It grows by some 100 bytes with each job, until a restart.
   */
  private readonly startedBefore = new Set<JobId>();
  private readonly runs = new Set<Promise<unknown>>();
  /** Claims without an answer, also those that were given up. Each keeps a place for its job. */
  private readonly claims = new Set<Promise<boolean>>();
  /**
   * Above 0 after a claim that was not answered in time, or when a job had to stop because its signs of
   * life were not answered, until a job has been claimed again. As long as that is so, each claim comes
   * only after the database has saved a change that costs no job.
   */
  private claimWaitMs = 0;
  /**
   * How many of these changes have no answer. Each keeps a place too, so that a running job always finds
   * one of the few calls free for its signs of life.
   */
  private tries = 0;
  /** No claim before this, by `Timers`. */
  private claimAgainAt = 0;
  private loops: readonly Promise<void>[] = [];
  private stopping = false;
  private readonly pauses = new Set<() => void>();
  /** What did not work when it was last tried. */
  private readonly unanswered = new Set<Work>();
  /** The causes that are in the log since then. */
  private readonly logged = new Set<string>();
  private cancelAlarm: () => void = () => undefined;

  constructor(private readonly parts: JobRunnerParts) {
    const { repository, clock, events, logger, timers } = parts;
    this.limits = { ...JOB_LIMITS, ...parts.limits };
    this.answers = new AnswerLimit(timers, this.limits.answerWithinMs, this.limits.callsAtOnce);
    this.abandoned = new AbandonedJobs(repository, clock, logger, this.answers);
    const forTelling = new AnswerLimit(timers, this.limits.answerWithinMs, 1);
    this.untold = new UntoldFailures(repository, events, clock, logger, forTelling);
  }

  /** Call it once, when the database is open and the person folders are set up. */
  start(): void {
    this.loops = [
      this.repeat('starting jobs', this.limits.pollEveryMs, () => this.startWaitingJobs()),
      this.repeat('finding jobs that were cut off', this.limits.beatEveryMs, async () => {
        await this.abandoned.look((mark) => this.held.has(mark));
        return true;
      }),
      this.tellOfFailures(),
    ];
  }

  /**
   * Starts no more jobs, tells the running ones to stop, and waits for them. They count as failed.
   * Jobs that have not started stay in the queue. People are told of those that failed now at the next
   * start.
   *
   * False when some have not ended in time. They stay marked as running, and are marked as failed by
   * the next runner once this process is gone. So end the process soon after this returns.
   */
  async stop(): Promise<boolean> {
    this.stopping = true;
    for (const endPause of this.pauses) endPause();
    for (const held of this.held.values()) held.tellToStop('shutdown');
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<false>((resolve) => {
      cancel = this.parts.timers.after(this.limits.stopWithinMs, () => {
        resolve(false);
      });
    });
    const allEnded = await Promise.race([this.settled(), timeUp]);
    cancel();
    this.cancelAlarm();
    if (allEnded) return true;
    const { logger } = this.parts;
    for (const { logFields } of this.held.values()) {
      logger.warn(
        'A job has not ended in time before the app stops. ' +
          'It counts as failed about 2 minutes after the next start',
        logFields,
      );
    }
    if (this.claims.size > 0) {
      logger.warn(
        'The app stops before the database has said whether one more job is marked as running. ' +
          'Such a job counts as failed about 2 minutes after the next start',
      );
    }
    return false;
  }

  private async settled(): Promise<true> {
    await Promise.all(this.loops);
    // The job of a claim that is answered only now does not start, but its end has to be saved.
    await Promise.allSettled(this.claims);
    await Promise.all(this.runs);
    return true;
  }

  /** The work says whether the database answered. When it had nothing to ask, that says nothing. */
  private async repeat(what: Work, everyMs: number, work: () => Promise<boolean>): Promise<void> {
    while (!this.stopping) {
      try {
        if (await work()) this.answered(what);
      } catch (error) {
        this.notAnswered(what, error);
      }
      await this.pause(everyMs);
    }
  }

  /** Apart from the work of the queue: whether people can be told says nothing about that. */
  private async tellOfFailures(): Promise<void> {
    while (!this.stopping) {
      await this.untold.tell(() => !this.stopping);
      await this.pause(this.limits.beatEveryMs);
    }
  }

  private async startWaitingJobs(): Promise<boolean> {
    const mayClaim = (): boolean => !this.stopping && this.freePlaces() > 0;
    if (!mayClaim() || this.parts.timers.now() < this.claimAgainAt) return false;
    if (this.claimWaitMs > 0 && !(await this.savesChanges())) {
      // While an earlier try is out, its job is locked and was skipped. So this no says nothing.
      return this.tries === 0;
    }
    while (mayClaim()) if (!(await this.startNextJob())) break;
    return true;
  }

  /**
   * Whether the database saves changes again, tried with the job that would be claimed. A claim that is
   * not answered costs a job, and this does not. Fails when there is no answer in time. False when no
   * job can start now: then nothing was tried, and there is nothing to claim either.
   */
  private savesChanges(): Promise<boolean> {
    return this.answers.ask(() => {
      this.tries += 1;
      return this.parts.repository.tryToSave(this.busyPeople()).finally(() => (this.tries -= 1));
    });
  }

  /** Nobody whom this process still works for may get a job, whatever the database says about theirs. */
  private busyPeople(): readonly PersonId[] {
    return [...new Set([...this.held.values()].map(({ job }) => job.personId))];
  }

  /** False when no job can start now. */
  private async startNextJob(): Promise<boolean> {
    try {
      const claimed = await this.answers.ask(() => {
        const claim = this.claimNextJob().finally(() => this.claims.delete(claim));
        this.claims.add(claim);
        return claim;
      });
      // A claim that found no job changed nothing, so its answer does not show that changes are saved.
      if (claimed) this.claimWaitMs = 0;
      return claimed;
    } catch (error) {
      if (error instanceof NoAnswerError) {
        const longer = Math.max(2 * this.claimWaitMs, this.limits.answerWithinMs);
        this.claimWaitMs = Math.min(longer, LONGEST_WAIT_TO_CLAIM_MS);
        this.claimAgainAt = this.parts.timers.now() + this.claimWaitMs;
      }
      throw error;
    }
  }

  /** Starts the job whenever the answer comes, also when nobody waits for it any more. */
  private async claimNextJob(): Promise<boolean> {
    // It may have waited for its turn, and the app was told to stop meanwhile.
    if (this.stopping) return false;
    const { repository, clock, ids } = this.parts;
    const mark = ids.newId();
    const except = this.busyPeople();
    try {
      const job = await repository.claimNext({ mark, startedAt: clock.now(), except });
      if (job !== undefined) this.take(job, mark);
      return job !== undefined;
    } catch (error) {
      if (!(error instanceof UnreadableJobError)) throw error;
      this.giveUpUnreadable(error, mark);
      return true;
    }
  }

  private freePlaces(): number {
    const running = [...this.held.values()].filter((held) => held.takesPlace());
    return this.limits.jobsAtOnce - running.length - this.claims.size - this.tries;
  }

  /** Holds a claimed job until its end is saved. */
  private take(job: Job, mark: string): void {
    const { repository, timers, logger } = this.parts;
    // It was free when the claim was sent. That can be long ago when the answer is late.
    const isBusy = [...this.held.values()].some((other) => other.job.personId === job.personId);
    const parts = {
      repository,
      timers,
      logger,
      limits: this.limits,
      answers: this.answers,
      // The job gives up its place now, and a claim for it would be lost as well.
      onNoContact: () => {
        this.claimWaitMs = Math.max(this.claimWaitMs, this.limits.answerWithinMs);
      },
    };
    const held = new HeldJob(parts, job, { id: job.id, mark });
    this.held.set(mark, held);
    this.run(async () => {
      const outcome = await this.perform(job, held, isBusy);
      held.ended();
      const isSaved = await this.record(held.start, outcome);
      this.held.delete(mark);
      held.release();
      // When it was told to stop, the log has the reason already.
      if (!isSaved && !held.isToldToStop()) {
        logger.warn(
          'The end of a job was not saved: it was removed, another process took it for abandoned, ' +
            'or the database lost its start',
          { ...held.logFields, state: outcome.state },
        );
      }
    });
  }

  private giveUpUnreadable({ jobId, column, cause }: UnreadableJobError, mark: string): void {
    this.parts.logger.error('A job did not start: its record in the database could not be read', {
      jobId,
      ...(column === undefined ? {} : { column }),
      ...describeError(cause),
    });
    const failure = this.startedBefore.has(jobId) ? 'cut-off' : 'not-started';
    this.run(() => this.record({ id: jobId, mark }, failed(failure)));
  }

  private run(work: () => Promise<unknown>): void {
    const run = work().finally(() => {
      this.runs.delete(run);
    });
    this.runs.add(run);
  }

  private async perform(job: Job, held: HeldJob, isBusy: boolean): Promise<Outcome> {
    const { timers, logger, handlers } = this.parts;
    const fields = held.logFields;
    // First, so that nothing else says of such a job that it never started.
    if (this.startedBefore.has(job.id)) {
      logger.error(
        'A job did not start: it was started before, and the database has lost that. ' +
          'Check that Postgres keeps every change it has confirmed (docs/design.md, Packaging)',
        fields,
      );
      // It is new to the database alone. Nobody knows how far it came the first time.
      return failed('cut-off');
    }
    if (isBusy) {
      return this.notStarted(held, 'an earlier job of the same person goes on in this app');
    }
    if (this.stopping) return this.notStarted(held, 'the app is stopping');
    // Whatever is stored, the app sends nothing by itself.
    if (job.origin !== undefined && !isInARound(job.kind)) {
      return this.notStarted(held, 'nobody asked for it, and the app does not do that by itself');
    }
    const handler = Object.hasOwn(handlers, job.kind) ? handlers[job.kind] : undefined;
    if (handler === undefined) {
      return this.notStarted(held, 'this version of the app has no handler for its kind');
    }
    if (!isKnownToThisVersion(job)) {
      return this.notStarted(held, 'this version of the app does not know one of its arguments');
    }
    const refused = await this.whyNotAllowed(job, held);
    if (refused !== undefined) return failed(refused);
    // Last, because everything before it takes time, in which the job can be taken away.
    if (!(await held.confirm())) return this.notStarted(held, 'it was told to stop before that');
    this.startedBefore.add(job.id);
    // The database has just answered a change in time, so there is no reason to wait any longer.
    this.claimWaitMs = 0;
    this.claimAgainAt = 0;
    this.answered('starting jobs');

    const cancelLimit = timers.after(this.limits.timeoutMs, () => {
      held.tellToStop('time-limit');
    });
    try {
      const { outcome, exitCode: reported, failure } = await handler.run(job, held);
      const exitCode = isExitCode(reported) ? reported : undefined;
      // Nobody can tell from outside how far a job came that was told to stop. That is in the log.
      const stopped = held.whyStopped();
      if (stopped !== undefined) return failed(stopped, exitCode);
      if (outcome === 'done') return { state: 'done', exitCode };
      logger.warn('A job failed, as its handler says', {
        ...fields,
        ...(exitCode === undefined ? {} : { exitCode }),
      });
      return failed(failure ?? 'other', exitCode);
    } catch (error) {
      logger.warn('A job failed', { ...fields, ...describeError(error) });
      return failed(held.whyStopped() ?? jobFailureOf(error));
    } finally {
      cancelLimit();
    }
  }

  private notStarted(held: HeldJob, why: string): Outcome {
    this.parts.logger.warn(`A job did not start: ${why}`, held.logFields);
    return failed('not-started');
  }

  /**
   * Access can have been taken away since the job was queued (isolation rule 2). Undefined when the job may
   * run.
   */
  private async whyNotAllowed(job: Job, held: HeldJob): Promise<JobFailure | undefined> {
    const { access, logger } = this.parts;
    let decision: AccessDecision | undefined;
    // Nobody is named when that account was deleted. Without somebody to ask about, nothing runs.
    if (job.requestedBy !== undefined) {
      try {
        // As a user: being an admin gives no right to manage anybody.
        const actor = { accountId: job.requestedBy, role: 'user' } as const;
        const check = (): Promise<AccessDecision> =>
          access.authorise(actor, job.personId, 'manage');
        decision = await held.unlessOver(this.checkRight(check, held));
      } catch (error) {
        logger.warn('A job did not start: the right to manage the person could not be checked', {
          ...held.logFields,
          ...describeError(error),
        });
        return 'not-started';
      }
      if (decision === undefined) {
        this.notStarted(held, 'it was told to stop before that');
        return 'not-started';
      }
      if (decision.allowed) return undefined;
    }
    this.notStarted(held, 'whoever asked for it may not manage the person');
    return 'not-allowed';
  }

  /**
   * Asks a second time when the database was too slow. Not more often: each time that is not answered
   * keeps one of the few calls, and a job that runs needs one for its signs of life.
   */
  private async checkRight(
    check: () => Promise<AccessDecision>,
    held: HeldJob,
  ): Promise<AccessDecision> {
    // Whose the person is, what the account that asked may do, and whether it is active.
    const questions = 3;
    try {
      return await this.answers.ask(check, questions);
    } catch (error) {
      const isTooSlow = error instanceof NoAnswerError || error instanceof TooManyUnansweredError;
      if (!isTooSlow || held.isToldToStop()) throw error;
      this.parts.logger.warn(
        'The right to manage the person of a job could not be checked in time. Trying once more',
        { ...held.logFields, ...describeError(error) },
      );
      return this.answers.ask(check, questions);
    }
  }

  /**
   * Tries until the database answers. The person stays locked until then. False when the job was not
   * ours any more.
   */
  private async record(start: JobStart, outcome: Outcome): Promise<boolean> {
    const end: JobEnd = { ...outcome, finishedAt: this.parts.clock.now() };
    let mayBeSaved = false;
    for (;;) {
      try {
        const isSaved = await this.answers.ask(() => this.parts.repository.finish(start, end));
        this.answered('saving the end of a job');
        return isSaved || mayBeSaved;
      } catch (error) {
        mayBeSaved = true;
        this.notAnswered('saving the end of a job', error);
      }
      await new Promise<void>((resolve) => {
        this.parts.timers.after(this.limits.pollEveryMs, resolve);
      });
    }
  }

  /** Waits, unless the runner is told to stop. */
  private async pause(milliseconds: number): Promise<void> {
    if (this.stopping) return;
    await new Promise<void>((resolve) => {
      const end = (): void => {
        cancel();
        this.pauses.delete(end);
        resolve();
      };
      const cancel = this.parts.timers.after(milliseconds, end);
      this.pauses.add(end);
    });
  }

  private answered(what: Work): void {
    if (!this.unanswered.delete(what) || this.unanswered.size > 0) return;
    this.cancelAlarm();
    this.logged.clear();
    this.parts.logger.info('The job queue works again');
  }

  /** While the database is away. */
  private whatToDo(): string {
    const held = [...this.held.values()];
    // A restart would cut off a job that runs well while only new ones do not start.
    if (held.some((job) => job.takesPlace())) {
      return (
        'A job is still running, so let it end. If new jobs do not start after that, start the app ' +
        'again'
      );
    }
    // A restart would lose that it was done, and how it left the folder of the person (decision 0012).
    if (held.some((job) => job.waitsToBeSaved())) {
      return (
        'A job has ended, and that is not saved yet. Do not start the app again before the database ' +
        'works, or the job counts as failed'
      );
    }
    return 'If the rest of the app works, start the app again';
  }

  private notAnswered(what: Work, error: unknown): void {
    const { logger, timers } = this.parts;
    if (this.unanswered.size === 0) {
      this.cancelAlarm = timers.after(STANDS_STILL_AFTER_MS, () => {
        logger.error(
          'For 5 minutes the database has refused calls of the job queue or not answered them. New ' +
            `jobs may not start. ${this.whatToDo()}`,
          { during: [...this.unanswered].join(', ') },
        );
      });
    }
    this.unanswered.add(what);
    // It is tried every few seconds, so each cause is in the log only once.
    const cause = describeError(error);
    if (this.logged.has(JSON.stringify(cause))) return;
    this.logged.add(JSON.stringify(cause));
    logger.warn('The database refused or did not answer a call for the job queue. Trying again', {
      during: what,
      ...cause,
    });
  }
}

/** What both databases can store. Real exit codes are smaller. */
const isExitCode = (value: unknown): value is number =>
  Number.isInteger(value) && Math.abs(value as number) < 2 ** 31;

function isKnownToThisVersion(job: Job): boolean {
  try {
    checkJobArguments(job.arguments);
    return true;
  } catch {
    // It says only that there is one, and the log says that for this job.
    return false;
  }
}
