import { describe, expect, it } from 'vitest';
import {
  LETTERS_A_DAY,
  lettersToday,
  mayGoToday,
  triesSince,
  type TodayNeeds,
  type Tries,
} from './daily-limit.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const tries = (beganAt: string, count: number, endedAt = beganAt): Tries => ({
  beganAt: new Date(beganAt),
  endedAt: new Date(endedAt),
  count,
  isOneMore: false,
});
const withOneMore = (...given: Parameters<typeof tries>): Tries => ({
  ...tries(...given),
  isOneMore: true,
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
      ...{ limit: 50, tried: 0, left: 50, isOneMoreUsed: false },
      ...{ firstLetters: 50, heldBack: 10, isOneMore: false, followUpsHeldBack: 0 },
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
      ...{ left: 0, firstLetters: 1, heldBack: 9, isOneMore: true, followUpsHeldBack: 0 },
    });
    expect(today({ tries: full, letters: firstLetters(10) })).toMatchObject({
      ...{ firstLetters: 0, heldBack: 10, isOneMore: false },
    });
  });

  it('does that once a day: then answers wait too, as long as a first letter waits', () => {
    const before = [tries('2026-12-31T08:00:00Z', 50), withOneMore('2026-12-31T09:00:00Z', 2)];
    const letters = [...answers(3), ...firstLetters(10)];
    expect(today({ tries: before, letters })).toMatchObject({
      ...{ firstLetters: 0, heldBack: 10, isOneMore: false, followUpsHeldBack: 3 },
    });
    // Nothing keeps these.
    expect(today({ tries: before, letters: answers(3) })).toMatchObject({
      ...{ firstLetters: 0, heldBack: 0, isOneMore: false, followUpsHeldBack: 0 },
    });
    // The next day all of it can go, and one more is there again.
    const now = new Date('2027-01-01T00:00:00Z');
    expect(today({ now, tries: before, letters })).toMatchObject({
      ...{ firstLetters: 10, heldBack: 0, followUpsHeldBack: 0 },
    });
    const full = [...before, tries('2027-01-01T00:00:00Z', 50)];
    expect(today({ now: new Date('2027-01-01T12:00:00Z'), tries: full, letters })).toMatchObject({
      ...{ firstLetters: 1, isOneMore: true, followUpsHeldBack: 0 },
    });
  });

  it('never lets more than 51 first letters go, however often somebody presses', () => {
    const before: Tries[] = [];
    let first = 0;
    for (let press = 0; press < 12; press += 1) {
      // The first time only first letters wait. Then a new answer is there each time.
      const followUps = press === 0 ? 0 : 1;
      const letters = [...answers(followUps), ...firstLetters(60)];
      const { firstLetters: go, followUpsHeldBack, isOneMore } = today({ tries: before, letters });
      expect(followUpsHeldBack).toBe(press < 2 ? 0 : 1);
      if (go === 0) continue;
      first += go;
      const at = new Date(NOW.getTime() - 60_000 + press);
      before.push({ beganAt: at, endedAt: at, count: go + followUps, isOneMore });
    }
    expect(first).toBe(51);
  });

  it('counts the one more letter for both days when that send was over midnight, or cut off', () => {
    const letters = [...answers(1), ...firstLetters(1)];
    const full = tries('2026-12-31T00:20:00Z', 50);
    const overMidnight = withOneMore('2026-12-30T23:50:00Z', 1, '2026-12-31T00:10:00Z');
    const cutOff = { ...withOneMore('2026-12-31T01:00:00Z', 1), endedAt: undefined };
    for (const before of [overMidnight, cutOff]) {
      expect(today({ tries: [full, before], letters }).followUpsHeldBack).toBe(1);
    }
    const yesterday = withOneMore('2026-12-30T22:00:00Z', 1);
    expect(today({ tries: [full, yesterday], letters }).isOneMore).toBe(true);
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

describe('[review-approve] what a page works out while somebody sets letters aside', () => {
  it('is what the job then does', () => {
    const before = [tries('2026-12-31T08:00:00Z', 49)];
    for (const [followUps, first] of [
      [0, 3],
      [2, 3],
      [2, 0],
    ] as const) {
      const letters = [...answers(followUps), ...firstLetters(first)];
      const {
        limit: _,
        tried: __,
        left,
        isOneMoreUsed,
        ...share
      } = today({
        tries: before,
        letters,
      });
      expect(mayGoToday({ left, isOneMoreUsed }, letters)).toEqual(share);
    }
    const used = [withOneMore('2026-12-31T08:00:00Z', 50)];
    expect(today({ tries: used, letters: [] })).toMatchObject({ left: 0, isOneMoreUsed: true });
  });
});
