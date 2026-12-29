/**
 * Time measured by something that nobody can set, unlike the time of day from `Clock`. Use this for
 * limits and intervals, and `Clock` only to say when something happened.
 */
export interface Timers {
  /**
   * Milliseconds since some moment in the past. Only the difference between two of them means
   * something. It goes on while the process is stopped, so it shows afterwards that time has passed.
   * It may stand still while the whole machine sleeps, as Linux says of the clock that Node uses.
   */
  now(): number;
  /** Calls back once, after at least this long. The function it returns takes that back. */
  after(milliseconds: number, callback: () => void): () => void;
}
