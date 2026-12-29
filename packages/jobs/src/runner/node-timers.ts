import type { Timers } from '@unlisted/core';

/** Node measures these by the time since the machine started, so setting the clock does not move them. */
export class NodeTimers implements Timers {
  after(milliseconds: number, callback: () => void): () => void {
    const timer = setTimeout(callback, milliseconds);
    return () => {
      clearTimeout(timer);
    };
  }
}
