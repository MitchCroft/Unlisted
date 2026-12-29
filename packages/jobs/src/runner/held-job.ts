import type { Job, JobRepository, Logger, Timers } from '@unlisted/core';
import { GIVE_UP_AFTER_BEATS } from './job-limits.js';

export type StopReason = 'time-limit' | 'shutdown' | 'no-contact' | 'taken-away';

const WHY: Readonly<Record<StopReason, string>> = {
  'time-limit': 'it took too long',
  shutdown: 'the app is stopping',
  'no-contact': 'the database could not be told that it is still running',
  'taken-away': 'it was removed, or another process took it for abandoned',
};

/** How long a job may take to end after it was told to stop, before the operator hears about it. */
const SLOW_TO_STOP_MS = 60_000;

/**
 * This process's hold on a job. It gives the signs of life that keep other processes away from the
 * person, and tells the job to stop when they can no longer be relied on.
 *
 * It starts to count before the claim is sent, so that an answer that comes late counts as late: by
 * then another process may have taken the job for abandoned and started the person's next one.
 */
export class HeldJob {
  private readonly controller = new AbortController();
  private job: Job | undefined;
  private intervals = 0;
  /** The interval in which the last call that the database confirmed was sent. */
  private confirmed = 0;
  private hasEnded = false;
  private cancelBeat: () => void;
  private cancelAlarm: () => void = () => undefined;

  constructor(
    private readonly repository: JobRepository,
    private readonly timers: Timers,
    private readonly logger: Logger,
    private readonly beatEveryMs: number,
  ) {
    this.cancelBeat = this.scheduleBeat();
  }

  get stop(): AbortSignal {
    return this.controller.signal;
  }

  isToldToStop(): boolean {
    return this.stop.aborted;
  }

  /** Whether it takes one of the places for running jobs. One that does not stop must not block them. */
  takesPlace(): boolean {
    return !this.hasEnded && !this.isToldToStop();
  }

  claimed(job: Job): void {
    this.job = job;
  }

  tellToStop(reason: StopReason): void {
    if (this.hasEnded || this.isToldToStop()) return;
    const fields = { jobId: this.job?.id, kind: this.job?.kind };
    if (this.job !== undefined) {
      this.logger.warn(`A job was told to stop: ${WHY[reason]}`, fields);
      this.cancelAlarm = this.timers.after(SLOW_TO_STOP_MS, () => {
        this.logger.error(
          'A job goes on although it was told to stop. The person it is for has to wait until it ' +
            'ends. If it does not, start the app again',
          fields,
        );
      });
    }
    this.controller.abort();
  }

  /** Nothing of the job is running any more. */
  ended(): void {
    this.hasEnded = true;
    this.cancelAlarm();
  }

  /** The end is recorded, or there was no job to claim. */
  release(): void {
    this.ended();
    this.cancelBeat();
  }

  private scheduleBeat(): () => void {
    return this.timers.after(this.beatEveryMs, () => {
      this.cancelBeat = this.scheduleBeat();
      this.intervals += 1;
      if (this.intervals - this.confirmed >= GIVE_UP_AFTER_BEATS) this.tellToStop('no-contact');
      // Not awaited: a call without an answer must not keep the next one from being sent.
      if (this.job !== undefined) void this.giveSignOfLife(this.job, this.intervals);
    });
  }

  private async giveSignOfLife(job: Job, interval: number): Promise<void> {
    try {
      if (await this.repository.beat(job.id)) {
        this.confirmed = Math.max(this.confirmed, interval);
      } else {
        this.tellToStop('taken-away');
      }
    } catch {
      // It stays unconfirmed. That is what counts, whatever the reason.
    }
  }
}
