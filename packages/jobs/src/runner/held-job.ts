import type {
  Job,
  JobHold,
  JobRepository,
  JobStart,
  Logger,
  StopSignal,
  Timers,
} from '@unlisted/core';
import type { AnswerLimit } from './answer-limit.js';
import { GIVE_UP_AFTER_BEATS, type JobLimits } from './job-limits.js';

export type StopReason = 'time-limit' | 'shutdown' | 'no-contact' | 'taken-away';

const WHY: Readonly<Record<StopReason, string>> = {
  'time-limit': 'it took too long',
  shutdown: 'the app is stopping',
  'no-contact': 'the database could not be told that it is still running',
  'taken-away':
    'it was removed, another process took it for abandoned, or the database lost its start',
};

/** How long a job may take to end after it was told to stop, before the operator hears about it. */
const SLOW_TO_STOP_MS = 60_000;

export interface HeldJobParts {
  readonly repository: JobRepository;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly limits: JobLimits;
  readonly answers: AnswerLimit;
}

/**
 * This process's hold on a job. It gives the signs of life that keep other processes away from the
 * person, and tells the job to stop when they can no longer be relied on.
 *
 * What counts is when a call was sent that the database confirmed, not when the answer came: another
 * process may have taken the job for abandoned in between.
 */
export class HeldJob implements JobHold {
  private readonly controller = new AbortController();
  private readonly stopped: Promise<undefined>;
  private hasEnded = false;
  private cancelBeat: () => void;
  private cancelDeadline: () => void = () => undefined;
  private cancelAlarm: () => void = () => undefined;

  constructor(
    private readonly parts: HeldJobParts,
    readonly job: Job,
    readonly start: JobStart,
    /** When the claim was sent, by `Timers`. */
    private confirmedAt: number,
  ) {
    this.stopped = new Promise((resolve) => {
      this.controller.signal.addEventListener('abort', () => {
        resolve(undefined);
      });
    });
    this.cancelBeat = this.scheduleBeat();
    this.setDeadline();
  }

  get stop(): StopSignal {
    return this.controller.signal;
  }

  async confirm(): Promise<boolean> {
    const { timers, limits } = this.parts;
    while (!this.isToldToStop()) {
      if (await this.unlessStopped(this.giveSignOfLife())) return !this.isToldToStop();
      let cancel: () => void = () => undefined;
      const pause = new Promise<void>((resolve) => {
        cancel = timers.after(limits.pollEveryMs, resolve);
      });
      await this.unlessStopped(pause);
      cancel();
    }
    return false;
  }

  isToldToStop(): boolean {
    return this.controller.signal.aborted;
  }

  /** Whether it takes one of the places for running jobs. One that does not stop must not block them. */
  takesPlace(): boolean {
    return !this.hasEnded && !this.isToldToStop();
  }

  tellToStop(reason: StopReason): void {
    if (this.hasEnded || this.isToldToStop()) return;
    const { logger, timers } = this.parts;
    const fields = { jobId: this.job.id, kind: this.job.kind };
    logger.warn(`A job was told to stop: ${WHY[reason]}`, fields);
    this.cancelAlarm = timers.after(SLOW_TO_STOP_MS, () => {
      logger.error(
        'A job goes on although it was told to stop. The person it is for has to wait until it ' +
          'ends. If it does not, start the app again',
        fields,
      );
    });
    this.controller.abort();
  }

  /** Nothing of the job is running any more. The signs of life go on until `release`. */
  ended(): void {
    this.hasEnded = true;
    this.cancelAlarm();
    this.cancelDeadline();
  }

  /** The end is recorded. */
  release(): void {
    this.cancelBeat();
  }

  /** Undefined as soon as the job is told to stop, whatever the work does. */
  private unlessStopped<T>(work: Promise<T>): Promise<T | undefined> {
    return Promise.race([work, this.stopped]);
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
      this.tellToStop('no-contact');
    });
  }

  /** True when the database has just confirmed that the job is ours. Never fails. */
  private async giveSignOfLife(): Promise<boolean> {
    const { repository, timers, answers } = this.parts;
    const sentAt = timers.now();
    try {
      if (!(await answers.within(repository.beat(this.start)))) {
        this.tellToStop('taken-away');
        return false;
      }
    } catch {
      // It stays unconfirmed. That is what counts, whatever the reason.
      return false;
    }
    if (sentAt > this.confirmedAt) {
      this.confirmedAt = sentAt;
      this.setDeadline();
    }
    // In a process that was frozen meanwhile, the answer can be old although nothing had to wait.
    return timers.now() - sentAt < answers.limitMs;
  }
}
