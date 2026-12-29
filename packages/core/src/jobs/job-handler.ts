import type { Job } from './job.js';

/** Tells a handler to stop. The runner passes an `AbortSignal`, a type that core does not have. */
export interface StopSignal {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface JobResult {
  readonly outcome: 'done' | 'failed';
  /** How the subprocess ended, when there was one. */
  readonly exitCode?: number;
}

/**
 * Does the jobs of one kind. The runner has checked by then that whoever asked for the job may still
 * manage the person, and no other job runs for that person until `run` settles.
 */
export interface JobHandler {
  /**
   * Settles only when everything it started has really ended, also after it was told to stop: the
   * person's next job may start at once, and would run beside a process that was left behind.
   *
   * Once `stop` is aborted, it ends as soon as it safely can. The job then counts as failed, whatever
   * is returned. Throwing also fails the job. The runner logs only the class and code of an error.
   */
  run(job: Job, stop: StopSignal): Promise<JobResult>;
}

/** The handler for each kind of job. A job without one fails. */
export type JobHandlers = Readonly<Partial<Record<Job['kind'], JobHandler>>>;
