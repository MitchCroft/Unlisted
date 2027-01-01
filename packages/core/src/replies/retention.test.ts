import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KEPT_FOR_DAYS,
  isKeptFor,
  isShorter,
  lookAt,
  olderThan,
  retentionStep,
  type KeptFor,
} from './retention.js';

const STORED = new Date('2026-12-29T00:00:00Z');
const after = (days: number): Date => new Date(STORED.getTime() + days * 24 * 60 * 60 * 1000);

/** What a look on this day does with something that was stored on day 0, and noted on `noted`. */
const step = (day: number, noted?: number, keptFor?: KeptFor): string =>
  retentionStep(
    { storedAt: STORED, notedAt: noted === undefined ? undefined : after(noted) },
    lookAt(after(day), keptFor ?? DEFAULT_KEPT_FOR_DAYS),
  );

/** Looks on these days, as the app does, and says on which one the content went. */
function goesOn(days: Iterable<number>, keptForDays?: number): number | undefined {
  let noted: number | undefined;
  for (const day of days) {
    const next = step(day, noted, keptForDays);
    if (next === 'delete') return day;
    if (next === 'note') noted = day;
    if (next === 'forget-note') noted = undefined;
  }
  return undefined;
}

function* every(days: number, from = 0): Generator<number> {
  for (let day = from; day < 10_000; day += days) yield day;
}

describe('[retention] how long content is kept', () => {
  it('is 12 months unless somebody chooses another time', () => {
    expect(DEFAULT_KEPT_FOR_DAYS).toBe(365);
  });

  it.each([0.5, 1, 2, 3, 7])(
    'ends at the first look after its time, with a look every %d days',
    (days) => {
      const day = goesOn(every(days));
      expect(day).toBeGreaterThan(365);
      expect(day).toBeLessThanOrEqual(365 + days);
    },
  );

  it.each([7, 8, 30, 1_000])('also holds for %d days', (keptForDays) => {
    expect(goesOn(every(1), keptForDays)).toBe(keptForDays + 1);
  });

  it('ends three days later when the app was off for long, or keeps things for less time now', () => {
    expect(goesOn([0, 400, 401, 402, 403])).toBe(403);
    expect(goesOn(every(1, 100), 60)).toBe(103);
  });

  it.each([
    ['one look', [1, 4_000, 2, 3]],
    ['several looks within three days', [1, 4_000, 4_001, 4_002, 2, 3, 4]],
    ['two looks far apart', [1, 4_000, 2, 5_000, 3]],
  ])('is not cut short when the clock is wrong at %s', (_when, days) => {
    expect(goesOn(days)).toBeUndefined();
  });

  it('is left as it is by a look from before it was stored', () => {
    expect(step(-10_000)).toBe('leave');
    expect(step(-10_000, 360)).toBe('leave');
  });

  // Such a computer gets the time from the network, but only after the look at the start.
  it.each([
    ['1970', '1970-01-01T00:00:20Z', 1],
    ['2015', '2015-06-01T00:00:00Z', 1],
    ['some months before the reply came', '2026-06-01T00:00:00Z', 1],
    ['1970, every third day', '1970-01-01T00:00:20Z', 3],
  ])('ends on time when each start has a clock at %s', (_what, atStart, days) => {
    const wrong = (Date.parse(atStart) - STORED.getTime()) / (24 * 60 * 60 * 1000);
    const starts = [...every(days)].slice(0, 500);
    const day = goesOn(starts.flatMap((start) => [wrong, start + 0.1]));
    expect(day).toBeGreaterThan(365);
    expect(day).toBeLessThanOrEqual(365 + days);
  });

  it('notes again what was noted in the future', () => {
    expect(step(366, 4_000)).toBe('note');
  });

  it('begins again where nobody can tell when it was stored', () => {
    expect(retentionStep({ storedAt: undefined, notedAt: STORED }, lookAt(after(9), 7))).toBe(
      'start-again',
    );
  });

  it('begins again when it was stored by a clock from before there were letters', () => {
    const [first, right] = [new Date('1970-01-01T00:00:00Z'), after(1)];
    for (const notedAt of [undefined, first]) {
      expect(retentionStep({ storedAt: first, notedAt }, lookAt(right, 365))).toBe('start-again');
    }
    // Not by that clock itself, which would begin again each time.
    const later = (days: number): Date => new Date(first.getTime() + days * 24 * 60 * 60 * 1000);
    expect(retentionStep({ storedAt: first, notedAt: undefined }, lookAt(later(9), 365))).toBe(
      'leave',
    );
    expect(retentionStep({ storedAt: first, notedAt: later(360) }, lookAt(later(366), 365))).toBe(
      'delete',
    );
  });

  it('takes a time for a wrong one until the last moment of 2025, and not from 2026 on', () => {
    const at = (storedAt: string): string =>
      retentionStep({ storedAt: new Date(storedAt), notedAt: undefined }, lookAt(after(0), 365));
    expect(at('2025-12-31T23:59:59.999Z')).toBe('start-again');
    expect(at('2026-01-01T00:00:00.000Z')).toBe('note');
  });

  it('can end at most 8 days too early by one look with a wrong clock', () => {
    expect(goesOn([...every(1)].slice(0, 358).concat(4_000))).toBeUndefined();
    expect(goesOn([...every(1)].slice(0, 359).concat(4_000))).toBe(4_000);
  });

  it.each([7, 365, 36_500, 'until-deleted'])('can be %s', (keptFor) => {
    expect(isKeptFor(keptFor)).toBe(true);
  });

  it.each([-365, 0, 6, 7.5, 36_501, Infinity, NaN, '30', '', null, undefined, true])(
    'cannot be %s',
    (value) => {
      expect(isKeptFor(value)).toBe(false);
    },
  );

  it('never ends for what is kept until somebody deletes it, whatever the clock says', () => {
    for (const day of [-20_000, 0, 400, 4_000, 1_000_000]) {
      expect(step(day, undefined, 'until-deleted')).toBe('leave');
    }
    expect(step(4_000, 358, 'until-deleted')).toBe('forget-note');
  });

  it.each<[KeptFor, KeptFor | undefined, boolean]>([
    [30, 365, true],
    [365, 'until-deleted', true],
    [36_500, undefined, true],
    [365, 365, false],
    [730, 365, false],
    ['until-deleted', 365, false],
    ['until-deleted', 'until-deleted', false],
    ['until-deleted', undefined, false],
  ])('can let texts go when it is %s after %s: %s', (keptFor, before, is) => {
    expect(isShorter(keptFor, before)).toBe(is);
  });

  it('is over for the same texts that a question names', () => {
    const { from, before } = olderThan(30, after(30));
    expect([from, before]).toEqual([new Date('2026-01-01T00:00:00Z'), STORED]);
    expect(step(30, 20, 30)).toBe('leave');
    expect(step(30.001, 20, 30)).toBe('delete');
  });
});
