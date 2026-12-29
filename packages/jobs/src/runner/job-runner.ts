import type {
  AccessService,
  Clock,
  IdGenerator,
  Job,
  JobEnd,
  JobHandler,
  JobHandlers,
  JobId,
  JobRepository,
  JobStart,
  Logger,
  Timers,
} from '@unlisted/core';
import { AbandonedJobs } from './abandoned-jobs.js';
import { AnswerLimit } from './answer-limit.js';
import { describeError } from './describe-error.js';
import { HeldJob } from './held-job.js';
import { JOB_LIMITS, type JobLimits } from './job-limits.js';

export interface JobRunnerParts {
  readonly repository: JobRepository;
  readonly access: AccessService;
  readonly handlers: JobHandlers;
  readonly clock: Clock;
  readonly timers: Timers;
  /** For the marks that tell one start of a job from another. */
  readonly ids: IdGenerator;
  readonly logger: Logger;
  /** Tests use shorter times. */
  readonly limits?: Partial<JobLimits>;
}

type Outcome = Omit<JobEnd, 'finishedAt'>;
type Work = 'claim' | 'look' | 'record';

const FAILED: Outcome = { state: 'failed', exitCode: undefined };

/**
 * Runs the jobs in the queue: a few at a time, and never two for one person (docs/design.md, isolation
 * rule 4). Several processes can each have a runner on one database.
 *
 * - A person is free again only when their job has really ended, also after it was told to stop.
 * - A job is started once, by the runner that claimed it. Whatever goes wrong after the claim, it ends
 *   as failed, and only a person starts it again.
 * - Right before a job starts, the database confirms that it is still ours.
 * - Whether a process is still there is told by signs of life, never by the time of day.
 *
 * What has to happen before or after every job, while the person is still locked, belongs around the
 * handlers that are passed in.
 */
export class JobRunner {
  private readonly limits: JobLimits;
  private readonly answers: AnswerLimit;
  private readonly abandoned: AbandonedJobs;
  /** By their marks. A job is here from its claim until its end is saved. */
  private readonly held = new Map<string, HeldJob>();
  /**
   * Every job that this process has started. A database can lose the start of a job, and then the job
   * waits again as if nothing had happened. It grows by some 100 bytes with each job, until a restart.
   */
  private readonly startedBefore = new Set<JobId>();
  private readonly runs = new Set<Promise<void>>();
  private loops: readonly Promise<void>[] = [];
  private stopping = false;
  private readonly pauses = new Set<() => void>();
  /** What did not work when it was last tried. */
  private readonly unanswered = new Set<Work>();

  constructor(private readonly parts: JobRunnerParts) {
    const { repository, clock, logger, timers } = parts;
    this.limits = { ...JOB_LIMITS, ...parts.limits };
    this.answers = new AnswerLimit(timers, this.limits.answerWithinMs);
    this.abandoned = new AbandonedJobs(repository, clock, logger, this.answers);
  }

  /** Call it once, when the database is open and the person folders are set up. */
  start(): void {
    this.loops = [
      this.repeat('claim', this.limits.pollEveryMs, () => this.startWaitingJobs()),
      this.repeat('look', this.limits.beatEveryMs, () =>
        this.abandoned.look((mark) => this.held.has(mark)),
      ),
    ];
  }

  /**
   * Starts no more jobs, tells the running ones to stop, and waits for them. They count as failed.
   * Jobs that have not started stay in the queue.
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
    return allEnded;
  }

  private async settled(): Promise<true> {
    await Promise.all(this.loops);
    // Nothing starts any more. A late answer can still add a run here, but that one only records.
    await Promise.all(this.runs);
    return true;
  }

  private async repeat(what: Work, everyMs: number, work: () => Promise<void>): Promise<void> {
    while (!this.stopping) {
      try {
        await work();
        this.answered(what);
      } catch (error) {
        this.notAnswered(what, error);
      }
      await this.pause(everyMs);
    }
  }

  private async startWaitingJobs(): Promise<void> {
    const { repository, clock, timers, ids } = this.parts;
    // A claim that was saved and not answered costs a job, which then fails without having run. So
    // after one, first see whether the database answers at all.
    if (this.unanswered.has('claim')) await this.answers.within(repository.listRunning());
    while (!this.stopping && this.freePlaces() > 0) {
      const mark = ids.newId();
      const sentAt = timers.now();
      // Nobody whom this process still works for, whatever the database says about their job.
      const except = [...new Set([...this.held.values()].map(({ job }) => job.personId))];
      const claim = repository.claimNext({ mark, startedAt: clock.now(), except });
      let job: Job | undefined;
      try {
        job = await this.answers.within(claim);
      } catch (error) {
        // It may have been saved all the same. The job is not started then: if the answer still comes,
        // the job ends as failed, and if not, it is found by its missing signs of life.
        void claim.then(
          (late) => {
            if (late !== undefined) this.take(late, mark, sentAt, () => this.notStarted(late));
          },
          () => undefined,
        );
        throw error;
      }
      if (job === undefined) return;
      this.take(job, mark, sentAt, (claimed, held) => this.perform(claimed, held));
    }
  }

  private freePlaces(): number {
    return (
      this.limits.jobsAtOnce - [...this.held.values()].filter((held) => held.takesPlace()).length
    );
  }

  /** Holds a claimed job until its end is saved. */
  private take(
    job: Job,
    mark: string,
    sentAt: number,
    work: (job: Job, held: HeldJob) => Outcome | Promise<Outcome>,
  ): void {
    const { repository, timers, logger, clock } = this.parts;
    const parts = { repository, timers, logger, limits: this.limits, answers: this.answers };
    const held = new HeldJob(parts, job, { id: job.id, mark }, sentAt);
    this.held.set(mark, held);
    const finishIt = async (): Promise<void> => {
      const outcome = await work(job, held);
      held.ended();
      await this.record(held.start, { ...outcome, finishedAt: clock.now() });
      this.held.delete(mark);
      held.release();
    };
    const run = finishIt().finally(() => {
      this.runs.delete(run);
    });
    this.runs.add(run);
  }

  private async perform(job: Job, held: HeldJob): Promise<Outcome> {
    const { timers, logger, handlers } = this.parts;
    const fields = { jobId: job.id, kind: job.kind };
    const handler: JobHandler | undefined = handlers[job.kind];
    if (handler === undefined) {
      logger.warn(
        'A job did not start: this version of the app has no handler for its kind',
        fields,
      );
      return FAILED;
    }
    if (this.startedBefore.has(job.id)) {
      logger.error(
        'A job did not start: it was started before, and the database has lost that. ' +
          'Check that Postgres keeps every change it has confirmed (docs/design.md, Packaging)',
        fields,
      );
      return FAILED;
    }
    if (!(await this.mayRun(job, fields))) return FAILED;
    // Last, because everything before it takes time, in which the job can be taken away.
    if (this.stopping || !(await held.confirm())) return this.notStarted(job);
    this.startedBefore.add(job.id);

    const cancelLimit = timers.after(this.limits.timeoutMs, () => {
      held.tellToStop('time-limit');
    });
    try {
      const { outcome, exitCode } = await handler.run(job, held);
      return {
        // Nobody can tell from outside how far a job came that was told to stop.
        state: outcome === 'done' && !held.isToldToStop() ? 'done' : 'failed',
        exitCode: isExitCode(exitCode) ? exitCode : undefined,
      };
    } catch (error) {
      logger.warn('A job failed', { ...fields, ...describeError(error) });
      return FAILED;
    } finally {
      cancelLimit();
    }
  }

  private notStarted({ id, kind }: Job): Outcome {
    this.parts.logger.warn(
      'A job did not start: the app is stopping, or the database took too long to answer',
      { jobId: id, kind },
    );
    return FAILED;
  }

  /** Access can have been taken away since the job was queued (isolation rule 2). */
  private async mayRun(job: Job, fields: Readonly<Record<string, unknown>>): Promise<boolean> {
    const { access, logger } = this.parts;
    // Nobody is named when that account was deleted. Without somebody to ask about, nothing runs.
    if (job.requestedBy !== undefined) {
      try {
        // As a user: being an admin gives no right to manage anybody.
        const actor = { accountId: job.requestedBy, role: 'user' } as const;
        const decision = access.authorise(actor, job.personId, 'manage');
        if ((await this.answers.within(decision)).allowed) return true;
      } catch (error) {
        logger.warn('A job did not start: the right to manage the person could not be checked', {
          ...fields,
          ...describeError(error),
        });
        return false;
      }
    }
    logger.warn('A job did not start: whoever asked for it may not manage the person', fields);
    return false;
  }

  /** Tries until the database answers. The person stays locked until then. */
  private async record(start: JobStart, end: JobEnd): Promise<void> {
    for (;;) {
      try {
        // False when an earlier try was saved after all, or when the job is not ours any more.
        await this.answers.within(this.parts.repository.finish(start, end));
        this.answered('record');
        return;
      } catch (error) {
        this.notAnswered('record', error);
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
    if (this.unanswered.delete(what) && this.unanswered.size === 0) {
      this.parts.logger.info('The job queue works again');
    }
  }

  private notAnswered(what: Work, error: unknown): void {
    if (this.unanswered.size === 0) {
      this.parts.logger.warn(
        'The database refused or did not answer a call for the job queue. Trying again',
        describeError(error),
      );
    }
    this.unanswered.add(what);
  }
}

/** What both databases can store. Real exit codes are smaller. */
const isExitCode = (value: unknown): value is number =>
  Number.isInteger(value) && Math.abs(value as number) < 2 ** 31;
