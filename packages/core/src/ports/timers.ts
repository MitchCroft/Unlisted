/**
 * Waits, measured by something that nobody can set, unlike the time of day from `Clock`. Use this for
 * limits and intervals, and `Clock` only to say when something happened.
 */
export interface Timers {
  /** Calls back once, after at least this long. The function it returns takes that back. */
  after(milliseconds: number, callback: () => void): () => void;
}
