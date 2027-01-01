import type { Timers } from '@unlisted/core';

/** Below the minute after which many reverse proxies give up, so that the other looks still arrive. */
const LIMIT_MS = 50_000;

/**
 * One thing to look at, which may not answer, such as a network drive. Whoever asks while a look is under way
 * waits for the same one, also when it took too long for somebody before. So at most one is ever waiting, and
 * looking again and again cannot use up what the rest of the app needs to read files.
 */
export class OneLook<Found> {
  private underWay: Promise<Found> | undefined;

  constructor(
    private readonly timers: Timers,
    private readonly look: () => Promise<Found>,
  ) {}

  /** Fails when the look fails or takes too long. */
  async find(): Promise<Found> {
    this.underWay ??= this.look().finally(() => {
      this.underWay = undefined;
    });
    let forget: (() => void) | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      forget = this.timers.after(LIMIT_MS, () => {
        reject(new LookTookTooLong());
      });
    });
    try {
      return await Promise.race([this.underWay, tooLong]);
    } finally {
      forget?.();
    }
  }
}

/** The log shows only the name. */
class LookTookTooLong extends Error {
  override readonly name = 'LookTookTooLong';
}
