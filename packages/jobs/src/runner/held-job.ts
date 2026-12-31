import { JOB_KINDS } from '@unlisted/core';
import type {
  Job,
  JobFailure,
  JobHold,
  JobRepository,
  JobStart,
  Logger,
  StopSignal,
  Timers,
} from '@unlisted/core';
import type { AnswerLimit } from './answer-limit.js';
import { describeError } from './describe-error.js';
import { GIVE_UP_AFTER_BEATS, type JobLimits } from './job-limits.js';

export type StopReason = 'time-limit' | 'shutdown' | 'no-contact' | 'taken-away';

const WHY: Readonly<Record<StopReason, string>> = {
  'time-limit': 'it took too long',
  shutdown: 'the app is stopping',
  'no-contact': 'the database could not be told that it is still running',
  'taken-away':
    'it was removed, another process took it for abandoned, or the database lost its start',
};

/** What the record of a job says that was told to stop while it was at work. */
const FAILURE: Readonly<Record<StopReason, JobFailure>> = {
  'time-limit': 'took-too-long',
  shutdown: 'app-stopped',
  'no-contact': 'cut-off',
  'taken-away': 'cut-off',
};

/** How long a job may take to end after it was told to stop, before the operator hears about it. */
const SLOW_TO_STOP_MS = 60_000;

export interface HeldJobParts {
  readonly repository: JobRepository;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly limits: JobLimits;
  readonly answers: AnswerLimit;
  /** Called when the database has confirmed no sign of life for so long that the job has to stop. */
  readonly onNoContact: () => void;
}

/**
 * This process's hold on a job. It gives the signs of life that keep other processes away from the
 * person, and tells the job to stop when they can no longer be relied on.
 *
 * What counts is when a call was sent that the database confirmed, not when the answer came: another
 * process may have taken the job for abandoned in between.
 */
export class HeldJob implements JobHold {
  /** What the log says about the job. The kind comes from the database, where it can be anything. */
  readonly logFields: Readonly<Record<string, string>>;
  private readonly controller = new AbortController();
  /** Settles when the job is told to stop, or has ended. */
  private readonly over: Promise<undefined>;
  private setOver: () => void = () => undefined;
  private hasEnded = false;
  /** Set once it was told to stop. */
  private failure: JobFailure | undefined;
  /** Until the database says yes for the first time, only when this began. Nothing runs before that. */
  private confirmedAt: number;
  /** Why the last sign of life was not confirmed, for the log. */
  private lastFailure: Readonly<Record<string, string>> = {};
  private cancelBeat: () => void;
  private cancelDeadline: () => void = () => undefined;
  private cancelAlarm: () => void = () => undefined;

  constructor(
    private readonly parts: HeldJobParts,
    readonly job: Job,
    readonly start: JobStart,
  ) {
    const kind = JOB_KINDS.find((known) => known === job.kind) ?? 'unknown';
    this.logFields = { jobId: job.id, kind };
    this.confirmedAt = parts.timers.now();
    this.over = new Promise((resolve) => {
      this.setOver = () => {
        resolve(undefined);
      };
    });
    this.cancelBeat = this.scheduleBeat();
    this.setDeadline();
  }

  get stop(): StopSignal {
    return this.controller.signal;
  }

  async confirm(): Promise<boolean> {
    const { timers, limits } = this.parts;
    while (!this.isOver()) {
      if (await this.unlessOver(this.giveSignOfLife())) return !this.isOver();
      let cancel: () => void = () => undefined;
      const pause = new Promise<void>((resolve) => {
        cancel = timers.after(limits.pollEveryMs, resolve);
      });
      await this.unlessOver(pause);
      cancel();
    }
    return false;
  }

  isToldToStop(): boolean {
    return this.controller.signal.aborted;
  }

  /** Why it failed if it was at work when it was told to stop. Undefined when nobody told it to. */
  whyStopped(): JobFailure | undefined {
    return this.failure;
  }

  /** Whether it takes one of the places for running jobs. One that does not stop must not block them. */
  takesPlace(): boolean {
    return !this.isOver();
  }

  /** Whether it has done all it had to, and only its end is not saved yet. */
  waitsToBeSaved(): boolean {
    return this.hasEnded;
  }

  tellToStop(reason: StopReason): void {
    if (this.isOver()) return;
    const { logger, timers } = this.parts;
    logger.warn(`A job was told to stop: ${WHY[reason]}`, {
      ...this.logFields,
      ...(reason === 'no-contact' ? this.lastFailure : {}),
    });
    this.cancelAlarm = timers.after(SLOW_TO_STOP_MS, () => {
      logger.error(
        'A job goes on although it was told to stop. The person it is for has to wait until it ' +
          'ends. If it does not, start the app again',
        this.logFields,
      );
    });
    this.failure = FAILURE[reason];
    this.controller.abort();
    this.setOver();
  }

  /** Undefined as soon as the job is over, whatever the work does. */
  unlessOver<T>(work: Promise<T>): Promise<T | undefined> {
    return Promise.race([work, this.over]);
  }

  /** Nothing of the job is running any more. The signs of life go on until `release`. */
  ended(): void {
    this.hasEnded = true;
    this.setOver();
    this.cancelAlarm();
    this.cancelDeadline();
  }

  /** The end is recorded. */
  release(): void {
    this.cancelBeat();
  }

  private isOver(): boolean {
    return this.hasEnded || this.isToldToStop();
  }

  private scheduleBeat(): () => void {
    const { timers, limits } = this.parts;
    return timers.after(limits.beatEveryMs, () => {
      this.cancelBeat = this.scheduleBeat();
      void this.giveSignOfLife();
    });
  }

  /** The job has to stop when nothing is confirmed until then. After a freeze that is at once. */
  private setDeadline(): void {
    const { timers, limits } = this.parts;
    this.cancelDeadline();
    if (this.hasEnded) return;
    const at = this.confirmedAt + GIVE_UP_AFTER_BEATS * limits.beatEveryMs;
    this.cancelDeadline = timers.after(Math.max(0, at - timers.now()), () => {
      this.parts.onNoContact();
      this.tellToStop('no-contact');
    });
  }

  /** True when the database has just confirmed that the job is ours. Never fails. */
  private async giveSignOfLife(): Promise<boolean> {
    const { repository, timers, answers } = this.parts;
    // Set again when it is sent, because it may first have to wait for its turn.
    let sentAt = timers.now();
    const beat = (): Promise<boolean> => {
      sentAt = timers.now();
      return repository.beat(this.start);
    };
    try {
      if (!(await answers.ask(beat))) {
        this.tellToStop('taken-away');
        return false;
      }
    } catch (error) {
      // One that fails does no harm, so it is in the log only if the job has to stop because of it.
      this.lastFailure = describeError(error);
      return false;
    }
    this.lastFailure = {};
    if (sentAt > this.confirmedAt) {
      this.confirmedAt = sentAt;
      this.setDeadline();
    }
    // In a process that was frozen meanwhile, the answer can be old although nothing had to wait.
    return timers.now() - sentAt < answers.limitMs;
  }
}
