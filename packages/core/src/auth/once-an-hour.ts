import type { Timers } from '../ports/timers.js';

const HOUR_MS = 60 * 60_000;

/** For a log entry that strangers can bring about, so that they cannot fill the log with it. */
export class OnceAnHour {
  private last: number | undefined;

  constructor(private readonly timers: Pick<Timers, 'now'>) {}

  /** Does nothing if it has done something less than an hour ago. */
  run(work: () => void): void {
    const now = this.timers.now();
    if (this.last !== undefined && now - this.last < HOUR_MS) return;
    this.last = now;
    work();
  }
}
