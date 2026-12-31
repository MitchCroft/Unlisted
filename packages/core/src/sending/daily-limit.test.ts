import { describe, expect, it } from 'vitest';
import {
  LETTERS_A_DAY,
  lettersToday,
  triesSince,
  type TodayNeeds,
  type Tries,
} from './daily-limit.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const tries = (beganAt: string, count: number, endedAt = beganAt): Tries => ({
  beganAt: new Date(beganAt),
  endedAt: new Date(endedAt),
  count,
});
const firstLetters = (count: number): TodayNeeds['letters'] =>
  Array.from({ length: count }, () => ({ byHandOnly: false }));
const answers = (count: number): TodayNeeds['letters'] =>
  Array.from({ length: count }, () => ({ followUp: 'reminder', byHandOnly: false }));

const today = (more: Partial<TodayNeeds>): ReturnType<typeof lettersToday> =>
  lettersToday({
    now: NOW,
    timeZone: 'UTC',
    limit: LETTERS_A_DAY,
    tries: [],
    letters: [],
    ...more,
  });

describe('[review-approve] at most 50 letters in a day', () => {
  it('holds back the first letters above that, and says how many wait', () => {
    expect(today({ letters: firstLetters(60) })).toEqual({
      ...{ limit: 50, tried: 0, left: 50 },
      ...{ firstLetters: 50, heldBack: 10, isOneMore: false },
    });
    expect(today({ letters: firstLetters(50) })).toMatchObject({ firstLetters: 50, heldBack: 0 });
  });

  it('counts what was tried on the same day, refused letters included', () => {
    const before = [
      tries('2026-12-31T00:00:00Z', 20),
      tries('2026-12-31T11:00:00Z', 15),
      tries('2026-12-30T23:59:59Z', 9),
    ];
    expect(today({ tries: before, letters: firstLetters(30) })).toMatchObject({
      ...{ tried: 35, left: 15, firstLetters: 15, heldBack: 15 },
    });
  });

  it('never holds back an answer or a reminder, and counts them', () => {
    const letters = [...answers(48), ...firstLetters(10)];
    expect(today({ letters })).toMatchObject({ firstLetters: 2, heldBack: 8, isOneMore: false });
    // Without a first letter, all of them go, however many there are.
    expect(today({ letters: answers(70) })).toMatchObject({ firstLetters: 0, heldBack: 0 });
  });

  it('lets one first letter go along when answers could not go without it', () => {
    const full = [tries('2026-12-31T08:00:00Z', 50)];
    const letters = [...answers(1), ...firstLetters(10)];
    expect(today({ tries: full, letters })).toMatchObject({
      ...{ left: 0, firstLetters: 1, heldBack: 9, isOneMore: true },
    });
    expect(today({ tries: full, letters: firstLetters(10) })).toMatchObject({
      ...{ firstLetters: 0, heldBack: 10, isOneMore: false },
    });
  });

  it('leaves out letters that the person sends by hand', () => {
    const byHand = { byHandOnly: true };
    const letters = [byHand, { ...byHand, followUp: 'reminder' }, ...firstLetters(1)];
    expect(today({ letters, limit: 1 })).toMatchObject({ firstLetters: 1, heldBack: 0 });
  });

  it('begins the day where the operator says, also when the clock changes there', () => {
    // 11 in the morning of the 1st in Auckland, and still the 31st in London and Los Angeles.
    const now = new Date('2026-12-31T22:00:00Z');
    const before = [tries('2026-12-31T10:30:00Z', 5), tries('2026-12-31T11:30:00Z', 7)];
    const triedIn = (timeZone: string): number => today({ now, timeZone, tries: before }).tried;
    expect(triedIn('Pacific/Auckland')).toBe(7);
    expect(triedIn('Europe/London')).toBe(12);
    // Midnight was at 23:00 UTC before that night, and at 22:00 UTC a day later.
    const evening = [tries('2026-03-28T22:30:00Z', 1), tries('2026-03-28T23:30:00Z', 2)];
    const inBerlin = { timeZone: 'Europe/Berlin', tries: evening };
    expect(today({ now: new Date('2026-03-29T21:59:00Z'), ...inBerlin }).tried).toBe(2);
    expect(today({ now: new Date('2026-03-29T22:00:00Z'), ...inBerlin }).tried).toBe(0);
    expect(() => today({ timeZone: 'Nowhere/None' })).toThrow(RangeError);
  });

  it('counts a send over midnight for both days, and one that was cut off for the day it began', () => {
    const overMidnight = tries('2026-12-30T23:50:00Z', 4, '2026-12-31T00:10:00Z');
    const { endedAt: _, ...begun } = tries('2026-12-31T01:00:00Z', 3);
    expect(today({ tries: [overMidnight, { ...begun, endedAt: undefined }] }).tried).toBe(7);
  });

  it('still counts what was sent when the clock was set back since', () => {
    expect(today({ tries: [tries('2027-01-03T12:00:00Z', 6)] }).tried).toBe(6);
  });

  it('needs the sends of the last two days, wherever the day begins', () => {
    expect(triesSince(NOW)).toEqual(new Date('2026-12-29T12:00:00Z'));
  });
});
