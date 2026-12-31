import { describe, expect, it } from 'vitest';
import { removableBefore } from './retention.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const FIRST_DAY = new Date('2027-01-01T00:00:00Z');
const day = (days: number): Date => new Date(FIRST_DAY.getTime() + days * DAY_MS);
const dayOf = (time: Date): number => (time.getTime() - FIRST_DAY.getTime()) / DAY_MS;

/** The trail has an entry on each of these days. Gives the day before which the entries can go. */
async function cutoff(
  days: number,
  now: number,
  entries: Iterable<number>,
): Promise<number | undefined> {
  const times = [...entries].map(day);
  const before = await removableBefore(days, day(now), (until) =>
    Promise.resolve(
      times.filter((time) => time <= until).sort((a, b) => b.getTime() - a.getTime())[0],
    ),
  );
  return before && dayOf(before);
}

function* every(step: number, until: number, from = 0): Generator<number> {
  for (let each = from; each <= until; each += step) yield each;
}

describe('[audit-trail] how long an entry is kept', () => {
  it.each([
    ['every day', 1, 394],
    ['every three days', 3, 393],
    ['every week', 7, 385],
  ])(
    'is the chosen time and a little more when there are entries %s',
    async (_when, step, today) => {
      // The entries themselves say that it is at least that day.
      expect(await cutoff(365, 400, every(step, 400))).toBe(today - 365);
    },
  );

  it('is as long as the operator says', async () => {
    expect(await cutoff(7, 400, every(1, 400))).toBe(394 - 7);
    expect(await cutoff(36_500, 400, every(1, 400))).toBe(394 - 36_500);
  });

  it.each([0, 1, 6, -1, 7.5, 36_501, Number.NaN, Infinity, -Infinity, Number.MAX_VALUE])(
    'is never %d days',
    async (days) => {
      await expect(cutoff(days, 400, every(1, 400))).rejects.toThrow(RangeError);
    },
  );

  it('has no end before there are entries that say how late it is', async () => {
    expect(await cutoff(365, 400, [])).toBeUndefined();
    expect(await cutoff(365, 400, [400])).toBeUndefined();
    expect(await cutoff(365, 400, [398, 399, 400])).toBeUndefined();
    // One could have been written while the clock was wrong.
    expect(await cutoff(365, 4_000, [0, 1, 2])).toBeUndefined();
    expect(await cutoff(365, 400, [0, 398, 399, 400])).toBeUndefined();
  });

  it('grows by up to two months when something is written once a month', async () => {
    expect(await cutoff(365, 419, every(30, 419))).toBe(360 - 365);
    expect(await cutoff(365, 423, every(30, 423))).toBe(390 - 365);
  });

  it('goes on when an app is used again after years', async () => {
    const before = [...every(1, 20)];
    expect(await cutoff(365, 1_000, [...before, 1_000])).toBeLessThan(0);
    expect(await cutoff(365, 1_004, [...before, 1_000])).toBeLessThan(0);
    expect(await cutoff(365, 1_007, [...before, 1_000, 1_003])).toBe(1_000 - 365);
  });
});

describe('[audit-trail] a wrong clock', () => {
  const used = [...every(1, 100)];

  it('cuts nothing short when it is years ahead', async () => {
    expect(await cutoff(365, 5_000, used)).toBe(97 - 365);
  });

  it('cuts nothing short when entries were written with it', async () => {
    const wrong = [5_000, 5_000.01, 5_002.9];
    expect(await cutoff(365, 5_002.99, [...used, ...wrong])).toBe(97 - 365);
    // It is right again. Entries from the future say nothing.
    expect(await cutoff(365, 101, [...used, ...wrong])).toBe(95 - 365);
  });

  it('cuts nothing short when it is years ahead once more, much later', async () => {
    expect(await cutoff(365, 9_000, [...used, 5_000, 9_000])).toBe(100 - 365);
  });

  it('is believed after two entries that are 3 days apart, and 3 more days', async () => {
    expect(await cutoff(365, 5_005.9, [...used, 5_000, 5_003])).toBe(100 - 365);
    expect(await cutoff(365, 5_006, [...used, 5_000, 5_003])).toBe(5_000 - 365);
  });

  it('removes less, and never more, when it is behind', async () => {
    expect(await cutoff(365, 50, used)).toBe(44 - 365);
    expect(await cutoff(365, -10_000, used)).toBeUndefined();
  });

  it('that gives no time at all removes nothing', async () => {
    expect(await cutoff(365, Number.NaN, used)).toBeUndefined();
  });
});
