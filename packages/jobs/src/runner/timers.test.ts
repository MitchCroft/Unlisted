import type { Timers } from '@unlisted/core';
import { FakeTimers } from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { NodeTimers } from './node-timers.js';

interface Harness {
  readonly timers: Timers;
  readonly pass: (milliseconds: number) => Promise<void>;
}

const fake = (): Harness => {
  const timers = new FakeTimers();
  return { timers, pass: (milliseconds) => timers.advance(milliseconds) };
};
const node = (): Harness => ({
  timers: new NodeTimers(),
  pass: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
});

/** Node may be a fraction of a millisecond early. */
const ROUNDING = 1;
const HOUR = 3_600_000;

describe.each([
  ['FakeTimers', fake],
  ['NodeTimers', node],
])('[job-cycle] Timers contract: %s', (_name, create) => {
  // On a busy machine every real timer can be late, so this never says how late.
  it('calls back once, in the order of the times and never too early', async () => {
    const { timers, pass } = create();
    const start = timers.now();
    const called: { readonly what: string; readonly after: number }[] = [];
    const call = (what: string) => (): void => {
      called.push({ what, after: timers.now() - start });
    };
    timers.after(60, call('late'));
    timers.after(20, call('early'));
    expect(called).toEqual([]);
    await pass(200);
    await pass(100);
    expect(called.map(({ what }) => what)).toEqual(['early', 'late']);
    expect(called[0]?.after).toBeGreaterThanOrEqual(20 - ROUNDING);
    expect(called[1]?.after).toBeGreaterThanOrEqual(60 - ROUNDING);
  });

  it('does not call back when that was taken back, also when it is taken back twice or too late', async () => {
    const { timers, pass } = create();
    const called: string[] = [];
    const cancel = timers.after(20, () => called.push('cancelled'));
    const tooLate = timers.after(5, () => called.push('called'));
    cancel();
    cancel();
    await pass(100);
    tooLate();
    expect(called).toEqual(['called']);
  });

  it('says how much time has passed', async () => {
    const { timers, pass } = create();
    const before = timers.now();
    await pass(50);
    const after = timers.now();
    expect(after - before).toBeGreaterThanOrEqual(50 - ROUNDING);
    expect(after - before).toBeLessThan(5000);
  });

  it('lets a callback set the next one', async () => {
    const { timers, pass } = create();
    let count = 0;
    const again = (): void => {
      count += 1;
      if (count < 3) timers.after(5, again);
    };
    timers.after(5, again);
    for (let i = 0; i < 100 && count < 3; i += 1) await pass(20);
    await pass(50);
    expect(count).toBe(3);
  });
});

describe('[job-cycle] NodeTimers', () => {
  it('goes on evenly when somebody sets the time of day', () => {
    const timers = new NodeTimers();
    const before = timers.now();
    try {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2040-01-01T00:00:00Z') });
      expect(timers.now() - before).toBeLessThan(HOUR);
      vi.setSystemTime(new Date('2001-01-01T00:00:00Z'));
      expect(timers.now()).toBeGreaterThanOrEqual(before);
    } finally {
      vi.useRealTimers();
    }
  });
});
