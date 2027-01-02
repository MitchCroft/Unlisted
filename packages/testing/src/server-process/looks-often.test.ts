import { describe, expect, it } from 'vitest';
import { JOB_LIMITS, LOOK_EVERY_MS } from '../../../jobs/src/index.js';
import { FakeTimers } from '../fake-timers.js';
import { LOOKS_EVERY_MS, LooksOften } from './looks-often.test-helper.js';

describe('[job-cycle] the timers with which tests of the whole app look for jobs more often', () => {
  /** The milliseconds after which each of these waits is over. */
  const lasting = async (timers: LooksOften, fake: FakeTimers, waits: readonly number[]) => {
    const began = fake.now();
    const over: number[] = [];
    for (const [index, wait] of waits.entries()) {
      timers.after(wait, () => (over[index] = timers.now() - began));
    }
    await fake.advance(60_000);
    return over;
  };

  it('shorten the wait between two looks for a daily round', async () => {
    const fake = new FakeTimers();
    expect(await lasting(new LooksOften(fake), fake, [LOOK_EVERY_MS])).toEqual([LOOKS_EVERY_MS]);
  });

  it('shorten the wait between two looks, and no other', async () => {
    const fake = new FakeTimers();
    const others = [
      0,
      JOB_LIMITS.pollEveryMs - 1,
      JOB_LIMITS.pollEveryMs + 1,
      6_500,
      LOOK_EVERY_MS + 1,
    ];
    const waits = [JOB_LIMITS.pollEveryMs, ...others];
    expect(await lasting(new LooksOften(fake), fake, waits)).toEqual([LOOKS_EVERY_MS, ...others]);
    expect(LOOKS_EVERY_MS).toBeLessThan(JOB_LIMITS.pollEveryMs);
  });

  // A job that is told to stop gets as long as that to save what it did.
  it('shorten nothing from the moment that the app stops', async () => {
    const fake = new FakeTimers();
    const timers = new LooksOften(fake);
    timers.appStops();
    const wait = JOB_LIMITS.pollEveryMs;
    expect(await lasting(timers, fake, [wait])).toEqual([wait]);
  });

  it('can be taken back', async () => {
    const fake = new FakeTimers();
    let isCalled = false;
    new LooksOften(fake).after(JOB_LIMITS.pollEveryMs, () => (isCalled = true))();
    await fake.advance(60_000);
    expect(isCalled).toBe(false);
  });
});
