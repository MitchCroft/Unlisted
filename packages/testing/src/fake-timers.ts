import type { Timers } from '@unlisted/core';

interface Waiting {
  readonly due: number;
  readonly callback: () => void;
}

/**
 * Timers that only run when told to. They keep Node's order: by the time they are due, and then by
 * when they were set. Unlike Node, they never call late.
 */
export class FakeTimers implements Timers {
  private elapsed = 0;
  private readonly waiting = new Set<Waiting>();

  now(): number {
    return this.elapsed;
  }

  after(milliseconds: number, callback: () => void): () => void {
    const timer = { due: this.elapsed + milliseconds, callback };
    this.waiting.add(timer);
    return () => {
      this.waiting.delete(timer);
    };
  }

  /** How many are set, to show that none is left behind. */
  get count(): number {
    return this.waiting.size;
  }

  /**
   * Lets time pass, one timer after another. What a timer starts goes on as far as it can before the
   * next one is called, as long as it waits only for promises and for these timers.
   */
  async advance(milliseconds: number): Promise<void> {
    const end = this.elapsed + milliseconds;
    for (;;) {
      await settle();
      const [next] = [...this.waiting].sort((a, b) => a.due - b.due);
      if (next === undefined || next.due > end) break;
      this.elapsed = Math.max(this.elapsed, next.due);
      this.waiting.delete(next);
      next.callback();
    }
    this.elapsed = end;
    await settle();
  }
}

/** Lets everything that waits only for promises go on. */
const settle = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));
