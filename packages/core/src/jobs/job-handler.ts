import type { Happened } from '../events/raise-events.js';
import type { MailProblem } from '../ports/upstream.js';
import type { JobFailure } from './job-failure.js';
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
  /**
   * Why it failed, when the handler knows. `not-started` only when it is certain that upstream was not
   * called. A job that was told to stop has the reason for that instead.
   */
  readonly failure?: JobFailure;
  /** Why sending or reading mail ended early. `AfterJobs` decides whether the mailbox needs the person. */
  readonly stopped?: MailProblem;
  /**
   * What only the handler knows and the record does not say, such as what a reply was about. Everything
   * else is told by itself: see `whatHappened`.
   */
  readonly happened?: readonly Happened[];
  /**
   * Has to be saved before the stored list of requests is brought up to date, such as the letters that went
   * (`RequestRepository.addSent`). When it fails, the list waits, and both are done later.
   *
   * It can be called again after a call that seemed to fail, also after one whose answer was lost. So it has
   * to save the same thing once, however often it is called.
   */
  readonly saveFirst?: () => Promise<unknown>;
}

/** What a handler gets to keep to the rules while it runs. Pass it on to whatever starts upstream. */
export interface JobHold {
  /** Is aborted once the job has to end: it took too long, the app stops, or it was taken away. */
  readonly stop: StopSignal;
  /**
   * Asks the database whether this job still has its person. Ask before every call of upstream, and
   * make the call only after a yes. A process that was frozen, or cut off from the database, may have
   * lost its job without knowing it, and somebody else may be working in the same folder.
   *
   * While the database does not answer, this goes on asking. It gives up when the job is told to stop,
   * or has ended, so false always means: call nothing more, and end.
   */
  confirm(): Promise<boolean>;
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
   * Once `hold.stop` is aborted, it ends as soon as it safely can. The job then counts as failed,
   * whatever is returned. Throwing also fails the job. The runner logs only the class and code of an
   * error.
   *
   * A handler raises no events itself. `AfterJobs` tells people what a job did, and the runner that it
   * failed (`job_failed`), each once.
   */
  run(job: Job, hold: JobHold): Promise<JobResult>;
}

/** The handler for each kind of job. A job without one fails. */
export type JobHandlers = Readonly<Partial<Record<Job['kind'], JobHandler>>>;
