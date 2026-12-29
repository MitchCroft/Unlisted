import type { Timers } from '@unlisted/core';
import { FakeTimers } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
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

describe.each([
  ['FakeTimers', fake],
  ['NodeTimers', node],
])('[job-cycle] Timers contract: %s', (_name, create) => {
  it('calls back once, in the order of the times', async () => {
    const { timers, pass } = create();
    const called: string[] = [];
    timers.after(60, () => called.push('late'));
    timers.after(20, () => called.push('early'));
    expect(called).toEqual([]);
    await pass(40);
    expect(called).toEqual(['early']);
    await pass(200);
    expect(called).toEqual(['early', 'late']);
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
    // Node may be a fraction of a millisecond early.
    expect(after - before).toBeGreaterThanOrEqual(49);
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
    await pass(200);
    expect(count).toBe(3);
  });
});
