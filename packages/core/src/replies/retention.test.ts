import { describe, expect, it } from 'vitest';
import { DEFAULT_KEPT_FOR_DAYS, isKeptFor, lookAt, retentionStep } from './retention.js';

const STORED = new Date('2026-12-29T00:00:00Z');
const after = (days: number): Date => new Date(STORED.getTime() + days * 24 * 60 * 60 * 1000);

/** What a look on this day does with something that was stored on day 0, and noted on `noted`. */
const step = (day: number, noted?: number, keptForDays?: number): string =>
  retentionStep(
    { storedAt: STORED, notedAt: noted === undefined ? undefined : after(noted) },
    lookAt(after(day), keptForDays ?? DEFAULT_KEPT_FOR_DAYS),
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
  it('is 12 months unless the operator says something else', () => {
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

  it('does not end while the clock is behind', () => {
    expect(step(-10_000)).toBe('leave');
    expect(step(-10_000, 360)).toBe('forget-note');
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

  it('can end at most 8 days too early by one look with a wrong clock', () => {
    expect(goesOn([...every(1)].slice(0, 358).concat(4_000))).toBeUndefined();
    expect(goesOn([...every(1)].slice(0, 359).concat(4_000))).toBe(4_000);
  });

  it.each([7, 365, 36_500])('can be set to %d days', (days) => {
    expect(isKeptFor(days)).toBe(true);
  });

  it.each([-365, 0, 6, 7.5, 36_501, Infinity, NaN])('cannot be set to %d days', (days) => {
    expect(isKeptFor(days)).toBe(false);
  });
});
