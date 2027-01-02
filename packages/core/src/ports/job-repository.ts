import type { AccountId, JobId, PersonId } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { JobFailure } from '../jobs/job-failure.js';
import type { Job, JobKind, JobOrigin } from '../jobs/job.js';

export interface NewJob {
  readonly id: JobId;
  readonly personId: PersonId;
  readonly kind: JobKind;
  readonly arguments: JobArguments;
  readonly requestedBy: AccountId;
  /** As in `Job`. */
  readonly origin?: JobOrigin;
  readonly createdAt: Date;
}

export interface JobClaim {
  /** A new random value for each claim. See `JobStart`. */
  readonly mark: string;
  readonly startedAt: Date;
  /**
   * People whose jobs must stay in the queue, because the caller still works for them. The database
   * may not know that: another process may have ended their job, or the start of it was forgotten.
   */
  readonly except: readonly PersonId[];
}

/**
 * One start of a job. Its mark tells it from any other start of the same job, which there can be when
 * a database lost a change that it had confirmed. Whoever has the old mark is refused then.
 */
export interface JobStart {
  readonly id: JobId;
  readonly mark: string;
}

/**
 * A running job, and how many signs of life it has given. 0 means that it was claimed and that nobody has
 * asked since whether it is still theirs, which is what has to come before the work begins.
 */
export interface RunningJob extends JobStart {
  readonly beat: number;
}

export type JobEnd = {
  readonly exitCode: number | undefined;
  readonly finishedAt: Date;
} & ({ readonly state: 'done' } | { readonly state: 'failed'; readonly failure: JobFailure });

/** A failed job about which nobody was told yet. */
export interface UntoldJob extends Pick<Job, 'id' | 'personId' | 'origin'> {
  readonly failure: JobFailure;
}

/**
 * A job was claimed, and its record cannot be read back, for example because it is damaged. The job is
 * marked as running, and whoever claimed it has to end it. Holds no stored value.
 */
export class UnreadableJobError extends Error {
  constructor(
    readonly jobId: JobId,
    /** The damaged column, when that is known. */
    readonly column: string | undefined,
    options: { readonly cause: unknown },
  ) {
    super('The record of a job cannot be read', options);
  }
}

/**
 * The job queue, shared by every process that uses the database. A person never has two running jobs:
 * the database itself refuses the second (docs/design.md, isolation rule 4).
 *
 * A call that fails may still have been saved, if only its answer was lost. Repeating `tryToSave`,
 * `beat`, `finish`, `failAbandoned` or `markTold` is harmless. A job whose claim got no answer is running with
 * nobody to run it, and is found by its missing signs of life.
 *
 * The reason of a failed job is a word from `JOB_FAILURES`. Whatever else is passed on or stored is `other`.
 *
 * Errors never repeat a stored value.
 */
export interface JobRepository {
  /**
   * Adds a waiting job, behind the person's others. Fails when the id is taken, and throws a
   * `JobArgumentError` when the arguments could hold personal data.
   */
  add(job: NewJob): Promise<void>;
  /** Undefined when this person has no such job. */
  find(personId: PersonId, jobId: JobId): Promise<Job | undefined>;
  /**
   * The jobs of this person that were asked for last, the newest first, and no more than `atMost`. One that
   * is damaged is left out, and does not keep the others from being read.
   */
  listNewest(personId: PersonId, atMost: number): Promise<readonly Job[]>;
  /**
   * Marks the next waiting job as running and returns it. Each job is returned only once, whoever
   * asks. A person's jobs come in the order they were added, one at a time, and people take turns:
   * first whoever has had no job yet, then whoever's last one started longest ago. No clock plays a
   * part. Undefined when nothing can start now. Fails with an `UnreadableJobError` when the job is
   * marked as running and its record cannot be read.
   */
  claimNext(claim: JobClaim): Promise<Job | undefined>;
  /**
   * Saves the job that `claimNext` would return now once more as it is, and leaves it in the queue. An
   * answer shows that the database saves changes. A call that only reads does not: a database that
   * holds up every change can go on answering those. False when nothing can start now, or when
   * another call is just changing that job. Then nothing was saved, and the answer shows nothing.
   */
  tryToSave(except: JobClaim['except']): Promise<boolean>;
  listRunning(): Promise<readonly RunningJob[]>;
  /**
   * Gives a sign of life. False when this start of the job is not running any more: it was ended,
   * removed with its person, or forgotten.
   */
  beat(start: JobStart): Promise<boolean>;
  /**
   * Ends a running job, which lets the person's next one start. False, with nothing changed, when this
   * start of it is not running any more.
   */
  finish(start: JobStart, end: JobEnd): Promise<boolean>;
  /** Ends a running job as failed, if it has given no sign of life since it was listed. */
  failAbandoned(job: RunningJob, finishedAt: Date, failure: JobFailure): Promise<boolean>;
  /**
   * Failed jobs until `markTold` is called for them, the one that ended first in front. Those from before
   * the app noted reasons are never among them.
   */
  listUntold(): Promise<readonly UntoldJob[]>;
  /**
   * When people were last told, up to `now`, that a job of the schedule failed for this person and for this
   * reason. Undefined when they never were.
   */
  lastTold(personId: PersonId, failure: JobFailure, now: Date): Promise<Date | undefined>;
  /**
   * `at` is when they had the message that is about this job. Harmless when it was called before, and for a job
   * that is gone.
   */
  markTold(jobId: JobId, at: Date): Promise<void>;
}
