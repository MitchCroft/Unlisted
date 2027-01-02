import { MOST_KEPT } from './allowance.js';

/**
 * So many in any stretch of this length, and no more. An `Allowance` gives tries back one by one, so it lets
 * nearly twice as many through in the first stretch. This is for what must not be more, such as mails.
 */
export class AtMost {
  /** When each of the last ones was. The key that was used last comes last. */
  private readonly taken = new Map<string, readonly number[]>();

  constructor(
    private readonly most: number,
    private readonly inMs: number,
  ) {}

  has(key: string, now: number): boolean {
    return this.waitFor(key, now) === 0;
  }

  /** How long until there is another one. 0 when there is one now. */
  waitFor(key: string, now: number): number {
    const recent = this.recent(key, now);
    const [oldest] = recent.slice(-this.most);
    return recent.length < this.most || oldest === undefined ? 0 : oldest + this.inMs - now;
  }

  take(key: string, now: number): void {
    const recent = this.recent(key, now);
    this.taken.delete(key);
    if (this.taken.size >= MOST_KEPT) this.makeRoom(now);
    this.taken.set(key, [...recent, now].slice(-this.most));
  }

  private recent(key: string, now: number): readonly number[] {
    return (this.taken.get(key) ?? []).filter((at) => now - at < this.inMs);
  }

  /** Forgets those that are over, and if that is not enough, the one that was not used for the longest time. */
  private makeRoom(now: number): void {
    for (const key of this.taken.keys()) {
      if (this.recent(key, now).length === 0) this.taken.delete(key);
    }
    const [oldest] = this.taken.keys();
    if (this.taken.size >= MOST_KEPT && oldest !== undefined) this.taken.delete(oldest);
  }
}
