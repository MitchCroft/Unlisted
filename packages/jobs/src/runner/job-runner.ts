import type {
  AccessService,
  Clock,
  Job,
  JobEnd,
  JobHandler,
  JobHandlers,
  JobId,
  JobRepository,
  Logger,
  Timers,
} from '@unlisted/core';
import { AbandonedJobs } from './abandoned-jobs.js';
import { describeError } from './describe-error.js';
import { HeldJob } from './held-job.js';
import { JOB_LIMITS, type JobLimits } from './job-limits.js';

export interface JobRunnerParts {
  readonly repository: JobRepository;
  readonly access: AccessService;
  readonly handlers: JobHandlers;
  readonly clock: Clock;
  readonly timers: Timers;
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
 * - Whether a process is still there is told by signs of life, never by the time of day.
 *
 * What has to happen before or after every job, while the person is still locked, belongs around the
 * handlers that are passed in.
 */
export class JobRunner {
  private readonly limits: JobLimits;
  private readonly abandoned: AbandonedJobs;
  private readonly held = new Map<JobId, HeldJob>();
  private readonly runs = new Set<Promise<void>>();
  private loops: readonly Promise<void>[] = [];
  private stopping = false;
  private readonly pauses = new Set<() => void>();
  /** What the database did not answer to when it was last tried. */
  private readonly unanswered = new Set<Work>();

  constructor(private readonly parts: JobRunnerParts) {
    const { repository, clock, logger } = parts;
    this.limits = { ...JOB_LIMITS, ...parts.limits };
    this.abandoned = new AbandonedJobs(repository, clock, logger);
  }

  /** Call it once, when the database is open and the person folders are set up. */
  start(): void {
    this.loops = [
      this.repeat('claim', this.limits.pollEveryMs, () => this.startWaitingJobs()),
      this.repeat('look', this.limits.beatEveryMs, () =>
        this.abandoned.look((id) => this.held.has(id)),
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
    // Complete by now, because only the loops start runs.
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
    while (!this.stopping && this.freePlaces() > 0) {
      const { repository, clock, timers, logger } = this.parts;
      const held = new HeldJob(repository, timers, logger, this.limits.beatEveryMs);
      let job: Job | undefined;
      try {
        job = await repository.claimNext(clock.now());
      } finally {
        if (job === undefined) held.release();
      }
      if (job === undefined) return;
      held.claimed(job);
      this.held.set(job.id, held);
      const run = this.run(job, held).finally(() => {
        this.runs.delete(run);
      });
      this.runs.add(run);
    }
  }

  private freePlaces(): number {
    return (
      this.limits.jobsAtOnce - [...this.held.values()].filter((held) => held.takesPlace()).length
    );
  }

  private async run(job: Job, held: HeldJob): Promise<void> {
    const outcome = await this.perform(job, held);
    held.ended();
    await this.record(job, { ...outcome, finishedAt: this.parts.clock.now() });
    this.held.delete(job.id);
    held.release();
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
    if (!(await this.mayRun(job, fields))) return FAILED;
    if (this.stopping || held.isToldToStop()) {
      logger.warn(
        'A job did not start: the app is stopping, or the database took too long to answer',
        fields,
      );
      return FAILED;
    }

    const cancelLimit = timers.after(this.limits.timeoutMs, () => {
      held.tellToStop('time-limit');
    });
    try {
      const { outcome, exitCode } = await handler.run(job, held.stop);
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

  /** Access can have been taken away since the job was queued (isolation rule 2). */
  private async mayRun(job: Job, fields: Readonly<Record<string, unknown>>): Promise<boolean> {
    const { access, logger } = this.parts;
    // Nobody is named when that account was deleted. Without somebody to ask about, nothing runs.
    if (job.requestedBy !== undefined) {
      try {
        // As a user: being an admin gives no right to manage anybody.
        const actor = { accountId: job.requestedBy, role: 'user' } as const;
        if ((await access.authorise(actor, job.personId, 'manage')).allowed) return true;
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
  private async record(job: Job, end: JobEnd): Promise<void> {
    for (;;) {
      try {
        // False when an earlier try was saved after all, or when the job is not there any more.
        await this.parts.repository.finish(job.id, end);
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
      this.parts.logger.info('The job queue can be reached again');
    }
  }

  private notAnswered(what: Work, error: unknown): void {
    if (this.unanswered.size === 0) {
      this.parts.logger.warn(
        'Cannot reach the job queue. Trying again until it answers',
        describeError(error),
      );
    }
    this.unanswered.add(what);
  }
}

/** What both databases can store. Real exit codes are smaller. */
const isExitCode = (value: unknown): value is number =>
  Number.isInteger(value) && Math.abs(value as number) < 2 ** 31;
