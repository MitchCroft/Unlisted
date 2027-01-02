import type { Timers } from '@unlisted/core';
import { JOB_LIMITS } from '../../../jobs/src/index.js';

/** Instead of every 2 seconds, so that a test does not wait that long before nearly every job. */
export const LOOKS_EVERY_MS = 100;

/**
 * For the worker of an app that a test puts together: it looks for a new job often, and every other limit
 * and wait is the real one. A wait is known by its length. Two others are as long: the next try when the
 * database did not answer, which no test with these timers is about, and what a job may take to save what
 * it did when the app stops. So nothing is shortened from then on.
 *
 * `jobs.test.ts` and `crash.test.ts` start the server itself, which looks as often as it does for everybody.
 */
export class LooksOften implements Timers {
  private isStopping = false;

  constructor(private readonly timers: Timers) {}

  /** Call it before the worker is told to stop. */
  appStops(): void {
    this.isStopping = true;
  }

  now(): number {
    return this.timers.now();
  }

  after(milliseconds: number, callback: () => void): () => void {
    const isLook = milliseconds === JOB_LIMITS.pollEveryMs && !this.isStopping;
    return this.timers.after(isLook ? LOOKS_EVERY_MS : milliseconds, callback);
  }
}
