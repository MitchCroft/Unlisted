import { FakeTimers } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { MOST_KEPT } from '../limits/allowance.js';
import { SignInLimits, TRIES } from './sign-in-limits.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ANN = 'ann@example.org';

describe('[sign-in-limits] tries to sign in', () => {
  let timers: FakeTimers;
  let limits: SignInLimits;
  beforeEach(() => {
    timers = new FakeTimers();
    limits = new SignInLimits(timers);
  });

  /** How many of so many failed tries get through. */
  const through = (howMany: number, next: (index: number) => readonly [string, string]): number =>
    Array.from({ length: howMany }, (_, index) => limits.take(...next(index))).filter(
      ({ ok }) => ok,
    ).length;

  it('are 5 with one address, and then one more every 3 minutes', async () => {
    expect(through(10, () => [ANN, 'here'])).toBe(5);
    expect(limits.take(ANN, 'here')).toEqual({ ok: false, seconds: 180 });
    await timers.advance(3 * MINUTE - 1);
    expect(limits.take(ANN, 'here')).toEqual({ ok: false, seconds: 1 });
    await timers.advance(1);
    expect(through(5, () => [ANN, 'here'])).toBe(1);
    await timers.advance(15 * MINUTE);
    expect(through(10, () => [ANN, 'here'])).toBe(5);
    // No more than that after a long time either.
    await timers.advance(DAY);
    expect(through(10, () => [ANN, 'here'])).toBe(5);
  });

  it('are 20 by one visitor, whatever addresses they try', async () => {
    const other = (index: number): readonly [string, string] => [
      `${String(index)}@example.org`,
      'here',
    ];
    expect(through(50, other)).toBe(20);
    await timers.advance(15 * MINUTE);
    expect(through(50, (index) => other(100 + index))).toBe(20);
  });

  it('are 50 with one address by all visitors together', async () => {
    expect(through(100, (index) => [ANN, String(index)])).toBe(50);
    await timers.advance(MINUTE);
    expect(through(100, (index) => [ANN, String(1000 + index)])).toBe(3);
  });

  it('do not make a wait longer while it goes on', async () => {
    through(5, () => [ANN, 'here']);
    for (let second = 0; second < 179; second += 1) {
      await timers.advance(1000);
      expect(limits.take(ANN, 'here').ok).toBe(false);
    }
    await timers.advance(1000);
    expect(limits.take(ANN, 'here').ok).toBe(true);
  });

  it('by one visitor keep no other one waiting', () => {
    through(100, () => [ANN, 'stranger']);
    through(100, (index) => [`${String(index)}@example.org`, 'stranger']);
    expect(limits.take(ANN, 'home').ok).toBe(true);
    expect(limits.take('ben@example.org', 'home').ok).toBe(true);
  });

  it('by many visitors do not keep somebody out who has signed in from there before', async () => {
    const signIn = limits.take(ANN, 'home');
    if (signIn.ok) signIn.succeeded();
    through(100, (index) => [ANN, String(index)]);
    expect(limits.take(ANN, 'elsewhere').ok).toBe(false);
    // Not without a limit, because that could be somebody else at the same place.
    expect(through(10, () => [ANN, 'home'])).toBe(5);
    await timers.advance(30 * DAY);
    through(100, (index) => [ANN, String(index)]);
    expect(limits.take(ANN, 'home').ok).toBe(false);
  });

  // What decision 0017 says about the third limit.
  it('from about a dozen places keep everybody waiting who is new, as long as they go on', async () => {
    const signIn = limits.take(ANN, 'home');
    if (signIn.ok) signIn.succeeded();
    for (let minute = 0; minute < 120; minute += 1) {
      for (let place = 0; place < 12; place += 1) limits.take(ANN, `stranger-${String(place)}`);
      if (minute >= 60) expect(limits.take(ANN, `new-${String(minute)}`).ok).toBe(false);
      await timers.advance(MINUTE);
    }
    expect(limits.take(ANN, 'home').ok).toBe(true);
    // A restart forgets who is known.
    const restarted = new SignInLimits(timers);
    for (let index = 0; index < 50; index += 1) restarted.take(ANN, String(index));
    expect(restarted.take(ANN, 'home').ok).toBe(false);
  });

  describe('in a browser that is known', () => {
    it('are 5, and then one more every 3 minutes, wherever it is', async () => {
      const from = (index: number) => `place-${String(index)}`;
      const tries = Array.from({ length: 10 }, (_, index) => limits.take(ANN, from(index), 'one'));
      expect(tries.filter(({ ok }) => ok)).toHaveLength(5);
      expect(limits.take(ANN, 'one more place', 'one')).toEqual({ ok: false, seconds: 180 });
      await timers.advance(3 * MINUTE);
      expect(limits.take(ANN, 'here', 'one').ok).toBe(true);
      expect(limits.take(ANN, 'here', 'one').ok).toBe(false);
    });

    it('are there after strangers have used up all that there are for the address', () => {
      through(100, (index) => [ANN, String(index)]);
      expect(limits.take(ANN, 'a new place').ok).toBe(false);
      expect(limits.take(ANN, 'a new place', 'one').ok).toBe(true);
    });

    it('are not used up by a stranger in the same network, until that one has tried very often', () => {
      through(5, () => [ANN, 'here']);
      expect(limits.take(ANN, 'here').ok).toBe(false);
      expect(limits.take(ANN, 'here', 'one').ok).toBe(true);
      through(50, (index) => [`${String(index)}@example.org`, 'here']);
      expect(limits.take(ANN, 'here', 'one').ok).toBe(false);
    });

    it('count for that browser alone, and still for the visitor', () => {
      for (let index = 0; index < 5; index += 1) limits.take(ANN, 'here', 'one');
      expect(limits.take(ANN, 'here', 'another').ok).toBe(true);
      // They took nothing from the tries of strangers with this address.
      expect(through(60, (index) => [ANN, String(index)])).toBe(50);
      expect(through(50, (index) => [`${String(index)}@example.org`, 'here'])).toBe(14);
    });

    it('do not count when they worked', () => {
      for (let round = 0; round < 100; round += 1) {
        const attempt = limits.take(ANN, 'here', 'one');
        expect(attempt.ok).toBe(true);
        if (attempt.ok) attempt.succeeded();
      }
    });
  });

  it('that worked do not count', () => {
    for (let round = 0; round < 100; round += 1) {
      const attempt = limits.take(ANN, 'here');
      expect(attempt.ok).toBe(true);
      if (attempt.ok) attempt.succeeded();
    }
    expect(through(10, () => [ANN, 'here'])).toBe(5);
  });

  it('that worked with an account of their own give nobody more tries with another one', () => {
    let tries = 0;
    for (let round = 0; round < 100; round += 1) {
      if (limits.take(`${String(round)}@example.org`, 'here').ok) tries += 1;
      const own = limits.take('mallory@example.org', 'here');
      if (own.ok) own.succeeded();
    }
    expect(tries).toBe(TRIES.perVisitor);
  });

  it('that could not be checked do not count', () => {
    for (let round = 0; round < 100; round += 1) {
      const attempt = limits.take(ANN, 'here');
      expect(attempt.ok).toBe(true);
      if (attempt.ok) attempt.notChecked();
    }
  });

  it('count at once, so many at the same moment do not get through', () => {
    const open = Array.from({ length: 10 }, () => limits.take(ANN, 'here'));
    expect(open.filter(({ ok }) => ok)).toHaveLength(5);
  });

  it('by visitors that nobody knows count together', () => {
    const tries = Array.from({ length: 30 }, (_, index) =>
      limits.take(`${String(index)}@example.org`, undefined),
    );
    expect(tries.filter(({ ok }) => ok)).toHaveLength(20);
  });

  it('from very many places fill no memory, and those who wait are not forgotten first', async () => {
    through(1, () => [ANN, 'first']);
    await timers.advance(1);
    through(5, () => [ANN, 'here']);
    through(MOST_KEPT, (index) => [`${String(index)}@example.org`, `place-${String(index)}`]);
    // All 5 again, so the one from before was forgotten to make room.
    expect(through(10, () => [ANN, 'first'])).toBe(5);
    expect(limits.take(ANN, 'here').ok).toBe(false);
  });

  it('that worked are kept only for the last visitors, as many as fit', () => {
    const signIn = (login: string): void => {
      const attempt = limits.take(login, 'here');
      if (attempt.ok) attempt.succeeded();
    };
    signIn(ANN);
    for (let index = 1; index < MOST_KEPT; index += 1) signIn(`${String(index)}@example.org`);
    through(50, (index) => [ANN, String(index)]);
    expect(limits.take(ANN, 'here').ok).toBe(true);
    signIn('one-more@example.org');
    expect(limits.take(ANN, 'here').ok).toBe(false);
  });
});
