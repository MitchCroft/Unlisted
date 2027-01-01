/** Of each kind, so that somebody who comes with many keys cannot fill the memory. */
export const MOST_KEPT = 10_000;

/**
 * Tries that come back one by one. For each key it keeps a single number: the moment at which all of them
 * are back.
 */
export class Allowance {
  private readonly allBackAt = new Map<string, number>();
  private readonly eachMs: number;

  /** So many at once, and then one more each time a part of `inMs` has passed. */
  constructor(
    private readonly tries: number,
    inMs: number,
  ) {
    this.eachMs = inMs / tries;
  }

  /** How long until there is a try again. 0 when there is one now. */
  waitFor(key: string, now: number): number {
    const missingMs = (this.allBackAt.get(key) ?? now) - now;
    return Math.max(0, missingMs - (this.tries - 1) * this.eachMs);
  }

  take(key: string, now: number): void {
    const allBackAt = Math.max(this.allBackAt.get(key) ?? now, now);
    if (!this.allBackAt.has(key) && this.allBackAt.size >= MOST_KEPT) this.makeRoom(now);
    this.allBackAt.set(key, allBackAt + this.eachMs);
  }

  giveBack(key: string): void {
    const allBackAt = this.allBackAt.get(key);
    if (allBackAt !== undefined) this.allBackAt.set(key, allBackAt - this.eachMs);
  }

  /** It has all its tries back. */
  forget(key: string): void {
    this.allBackAt.delete(key);
  }

  /** Forgets those that have all tries back, and if that is not enough, a tenth: those that have the most. */
  private makeRoom(now: number): void {
    const missing = [...this.allBackAt].filter(([, allBackAt]) => allBackAt > now);
    const kept = missing.sort(([, a], [, b]) => b - a).slice(0, MOST_KEPT * 0.9);
    this.allBackAt.clear();
    for (const [key, allBackAt] of kept) this.allBackAt.set(key, allBackAt);
  }
}
