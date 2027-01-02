import { describe, expect, it } from 'vitest';
import { MOST_KEPT } from './allowance.js';
import { AtMost } from './at-most.js';

describe('[abuse-limits] at most so many in any stretch of time', () => {
  it('lets no more through in any hour, wherever the hour begins', () => {
    const limit = new AtMost(3, 60);
    const through: number[] = [];
    for (let now = 0; now < 300; now += 1) {
      if (!limit.has('one', now)) continue;
      limit.take('one', now);
      through.push(now);
    }
    for (const begins of through) {
      const within = through.filter((at) => at >= begins && at < begins + 60);
      expect(within.length).toBeLessThanOrEqual(3);
    }
    expect(through).toEqual([0, 1, 2, 60, 61, 62, 120, 121, 122, 180, 181, 182, 240, 241, 242]);
  });

  it('says how long it takes until there is another one', () => {
    const limit = new AtMost(2, 60);
    limit.take('one', 10);
    expect(limit.waitFor('one', 20)).toBe(0);
    limit.take('one', 20);
    expect(limit.waitFor('one', 30)).toBe(40);
    expect(limit.waitFor('one', 70)).toBe(0);
  });

  it('counts each key by itself', () => {
    const limit = new AtMost(1, 60);
    limit.take('one', 0);
    expect([limit.has('one', 1), limit.has('two', 1)]).toEqual([false, true]);
  });

  it('keeps no more keys than its bound, and forgets first what was used longest ago', () => {
    const limit = new AtMost(1, 60);
    for (let key = 0; key <= MOST_KEPT; key += 1) limit.take(String(key), 0);
    expect(limit.has('0', 1)).toBe(true);
    expect(limit.has('1', 1)).toBe(false);
    expect(limit.has(String(MOST_KEPT), 1)).toBe(false);
  });
});
