import type { Timers } from '@unlisted/core';

/** The class name is what the log shows. */
export class NoAnswerError extends Error {
  constructor() {
    super('The database did not answer in time');
  }
}

/**
 * Stops waiting for a database call that gets no answer, so that one lost answer cannot hold up a
 * person or the whole queue. The call itself cannot be taken back, and may be saved all the same.
 */
export class AnswerLimit {
  constructor(
    private readonly timers: Timers,
    readonly limitMs: number,
  ) {}

  async within<T>(call: Promise<T>): Promise<T> {
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<never>((_resolve, reject) => {
      cancel = this.timers.after(this.limitMs, () => {
        reject(new NoAnswerError());
      });
    });
    try {
      return await Promise.race([call, timeUp]);
    } finally {
      cancel();
    }
  }
}
