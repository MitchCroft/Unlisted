export interface JobLimits {
  /** How many people's jobs run at the same time in this process. */
  readonly jobsAtOnce: number;
  /** After this long a job is told to stop. */
  readonly timeoutMs: number;
  /** How often to look for waiting jobs, and to try again when the database does not answer. */
  readonly pollEveryMs: number;
  /** How often a running job gives a sign of life. Every process on one database has to use the same. */
  readonly beatEveryMs: number;
  /**
   * How long to wait for the answer of the database to one call. It has to be shorter than
   * `beatEveryMs`, so that a few calls can fail before a job has to stop.
   */
  readonly answerWithinMs: number;
  /**
   * How many calls to the database may be without an answer at the same time. Each keeps a connection,
   * and the app has ten of them for everything it does.
   */
  readonly callsAtOnce: number;
  /**
   * How long `stop` waits for the jobs that it told to stop. It has to be longer than upstream gets to
   * end by itself (`STOP_GRACE_MS` in packages/upstream-adapter): a job that ends later stays marked as
   * running, and its person has to wait.
   */
  readonly stopWithinMs: number;
}

/** Letters leave two seconds apart, so a large batch is slow. Tests use shorter times. */
export const JOB_LIMITS: JobLimits = {
  jobsAtOnce: 2,
  timeoutMs: 30 * 60_000,
  pollEveryMs: 2_000,
  beatEveryMs: 15_000,
  answerWithinMs: 10_000,
  callsAtOnce: 3,
  // As long as the server gives its requests to end, so that both can be waited for side by side.
  stopWithinMs: 6_500,
};

/**
 * A job that has had no sign of life confirmed for this many intervals (1 minute) is told to stop,
 * because another process may soon take it for abandoned.
 */
export const GIVE_UP_AFTER_BEATS = 4;

/**
 * A job that shows no new sign of life in this many looks, one interval apart (2 minutes), is taken
 * for abandoned. It has to be well above `GIVE_UP_AFTER_BEATS`, so that a job that lost the database
 * has ended before the person's next one can start.
 */
export const ABANDONED_AFTER_LOOKS = 8;

/**
 * After a claim without an answer the next one waits, first as long as an answer may take, then twice
 * as long each time, up to this. It may have been saved, and if the answer never comes, that costs a
 * job that then fails without having run.
 */
export const LONGEST_WAIT_TO_CLAIM_MS = 5 * 60_000;

/** After this long without the database, the log says that the queue stands still. */
export const STANDS_STILL_AFTER_MS = 5 * 60_000;
