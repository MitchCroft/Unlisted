import type { AccountId, JobId, PersonId } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { Job, JobKind } from '../jobs/job.js';

export interface NewJob {
  readonly id: JobId;
  readonly personId: PersonId;
  readonly kind: JobKind;
  readonly arguments: JobArguments;
  readonly requestedBy: AccountId;
  readonly createdAt: Date;
}

export interface JobEnd {
  readonly state: 'done' | 'failed';
  readonly exitCode: number | undefined;
  readonly finishedAt: Date;
}

/** A running job, and how many signs of life it has given. */
export interface RunningJob {
  readonly id: JobId;
  readonly beat: number;
}

/**
 * The job queue, shared by every process that uses the database. A person never has two running jobs:
 * the database itself refuses the second (docs/design.md, isolation rule 4).
 *
 * A call that fails may still have been saved, if only its answer was lost. Repeating `beat`, `finish`
 * or `failAbandoned` is harmless. A job whose claim got no answer is running with nobody to run it,
 * and is found by its missing signs of life.
 *
 * Errors never repeat a stored value.
 */
export interface JobRepository {
  /** Adds a waiting job, behind the person's others. Fails when the id is taken. */
  add(job: NewJob): Promise<void>;
  /** Undefined when this person has no such job. */
  find(personId: PersonId, jobId: JobId): Promise<Job | undefined>;
  /**
   * Marks the next waiting job as running and returns it. Each job is returned only once, whoever
   * asks. A person's jobs come in the order they were added, one at a time, and people take turns:
   * first whoever has had no job yet, then whoever's last one started longest ago. No clock plays a
   * part. Undefined when nothing can start now.
   */
  claimNext(startedAt: Date): Promise<Job | undefined>;
  listRunning(): Promise<readonly RunningJob[]>;
  /** Gives a sign of life for a running job. False when it is not running any more, or not there. */
  beat(jobId: JobId): Promise<boolean>;
  /**
   * Ends a running job, which lets the person's next one start. False, with nothing changed, when it
   * is not running any more: it was ended before, or removed with its person.
   */
  finish(jobId: JobId, end: JobEnd): Promise<boolean>;
  /** Ends a running job as failed, if it has given no sign of life since it was listed. */
  failAbandoned(job: RunningJob, finishedAt: Date): Promise<boolean>;
}
