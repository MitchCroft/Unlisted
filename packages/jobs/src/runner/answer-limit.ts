import type { Timers } from '@unlisted/core';

/** The call was sent, and may have been saved. The class names are what the log shows. */
export class NoAnswerError extends Error {
  constructor() {
    super('The database did not answer in time');
  }
}

/** The call was not sent. */
export class TooManyUnansweredError extends Error {
  constructor() {
    super('The database has not answered the calls before this one');
  }
}

/**
 * Every call of the job queue to the database goes through here. It stops waiting for one that gets
 * no answer, so that one lost answer cannot hold up a person or the whole queue. It cannot take the
 * call back, and an open call keeps a connection. So only a few are out at the same time, and the rest
 * of the app always finds a connection.
 */
export class AnswerLimit {
  /** Calls without an answer, also those that nobody waits for any more. */
  private out = 0;
  /** In the order in which they came. */
  private readonly waiting = new Set<() => void>();

  constructor(
    private readonly timers: Timers,
    readonly limitMs: number,
    private readonly atOnce: number,
  ) {}

  /**
   * Sends the call as soon as it may, and then waits for its answer, each for at most `limitMs`. A call
   * that asks the database several questions, one after the other, has that long for each of them.
   *
   * What a call says after it was given up is dropped, also when it is an error. Whoever asked has
   * heard `NoAnswerError` and has logged that where it matters, and it is the same outage. A claim
   * looks at its late answer itself.
   */
  async ask<T>(call: () => Promise<T>, questions = 1): Promise<T> {
    await this.turn();
    let cancel: () => void = () => undefined;
    const timeUp = new Promise<never>((_resolve, reject) => {
      cancel = this.timers.after(questions * this.limitMs, () => {
        reject(new NoAnswerError());
      });
    });
    try {
      return await Promise.race([this.send(call), timeUp]);
    } finally {
      cancel();
    }
  }

  private async send<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } finally {
      this.giveTurn();
    }
  }

  private async turn(): Promise<void> {
    if (this.out < this.atOnce) {
      this.out += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const go = (): void => {
        cancel();
        resolve();
      };
      const cancel = this.timers.after(this.limitMs, () => {
        this.waiting.delete(go);
        reject(new TooManyUnansweredError());
      });
      this.waiting.add(go);
    });
  }

  /** Passes the place of an answered call on to the one that has waited longest. */
  private giveTurn(): void {
    const [next] = this.waiting;
    if (next === undefined) {
      this.out -= 1;
    } else {
      this.waiting.delete(next);
      next();
    }
  }
}
