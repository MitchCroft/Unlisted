import { describe, expect, it } from 'vitest';
import { asJobId } from '../ids.js';
import { JOB_FAILURES } from '../jobs/job-failure.js';
import { JOB_KINDS } from '../jobs/job.js';
import { asHowOften, type HowOften } from './how-often.js';
import { daysBetween, isDay, localTimeIn, type LocalTime } from './local-time.js';
import {
  atStep,
  firstRound,
  firstStep,
  isInARound,
  isMinuteOfARound,
  minuteFrom,
  stepAfter,
  whatIsDue,
  type MayInRound,
  type Round,
} from './round.js';

const at = (day: string, time = '12:00'): LocalTime => {
  const [hours, minutes] = time.split(':').map(Number);
  return { day, minute: (hours ?? 0) * 60 + (minutes ?? 0) };
};
/** Begins at 10:00, and the last one was on the second. */
const ROUND: Round = {
  ...{ minute: 600, begunOn: '2027-03-02', begunThatDay: 1, wroteNewOn: '2027-03-01' },
  ...{ jobId: undefined, behindSince: undefined },
};
const isDue = (now: LocalTime, howOften: HowOften = 'every-day', round = ROUND): boolean =>
  whatIsDue(round, now, howOften).due;

describe('[schedule] the minute of a person', () => {
  it('is spread over the day, between 8:00 and 20:00, and always the same for the same draw', () => {
    const ids = Array.from({ length: 2400 }, (_, index) => `made-up-${String(index)}`);
    const minutes = ids.map(minuteFrom);
    expect(minutes.every(isMinuteOfARound)).toBe(true);
    expect(ids.map(minuteFrom)).toEqual(minutes);
    const perHour = Array.from(
      { length: 12 },
      (_, hour) => minutes.filter((minute) => Math.floor(minute / 60) === 8 + hour).length,
    );
    // 200 each if it were quite even.
    expect(Math.min(...perHour)).toBeGreaterThan(140);
    expect(Math.max(...perHour)).toBeLessThan(260);
  });

  it.each([479, 1200, 600.5, Number.NaN, '600', null])('is not %s', (value) => {
    expect(isMinuteOfARound(value)).toBe(false);
  });
});

describe('[schedule] when the next round begins', () => {
  it('comes each day at the minute of the person, once', () => {
    expect(isDue(at('2027-03-02', '23:59'))).toBe(false);
    expect(isDue(at('2027-03-03', '9:59'))).toBe(false);
    expect(whatIsDue(ROUND, at('2027-03-03', '10:00'), 'every-day')).toEqual({
      due: true,
      round: { ...ROUND, begunOn: '2027-03-03' },
    });
  });

  it.each([
    ['every-three-days', '2027-03-04', '2027-03-05'],
    ['every-week', '2027-03-08', '2027-03-09'],
  ] as const)('comes %s when an admin chose that', (howOften, tooEarly, day) => {
    expect(isDue(at(tooEarly, '23:59'), howOften)).toBe(false);
    expect(isDue(at(day, '9:59'), howOften)).toBe(false);
    expect(isDue(at(day, '10:00'), howOften)).toBe(true);
  });

  it('comes twice a day, six hours apart, and a missed half is not made up for', () => {
    const begun = (now: LocalTime, round = ROUND) => {
      const next = whatIsDue(round, now, 'twice-a-day');
      return next.due ? next.round.begunThatDay : undefined;
    };
    // The minute of 10:00 becomes 9:00 and 15:00.
    expect(begun(at('2027-03-03', '8:59'))).toBeUndefined();
    expect(begun(at('2027-03-03', '9:00'))).toBe(1);
    const first = { ...ROUND, begunOn: '2027-03-03', begunThatDay: 1 };
    expect(begun(at('2027-03-03', '14:59'), first)).toBeUndefined();
    expect(begun(at('2027-03-03', '15:00'), first)).toBe(2);
    expect(begun(at('2027-03-03', '23:00'), { ...first, begunThatDay: 2 })).toBeUndefined();
    // The app came back in the afternoon.
    expect(begun(at('2027-03-03', '16:00'))).toBe(2);
  });

  it('is one round, at once, after the app was off for days', () => {
    const back = at('2027-03-20', '3:00');
    const next = whatIsDue(ROUND, back, 'every-day');
    expect(next).toMatchObject({ due: true, round: { begunOn: '2027-03-20' } });
    if (!next.due) return;
    expect(isDue(at('2027-03-20', '23:59'), 'every-day', next.round)).toBe(false);
    // And then again at the usual time.
    expect(isDue(at('2027-03-21', '9:59'), 'every-day', next.round)).toBe(false);
    expect(isDue(at('2027-03-21', '10:00'), 'every-day', next.round)).toBe(true);
  });

  it('waits a day when the clock was set back, and then goes by the clock as it is', () => {
    const ahead = { ...ROUND, begunOn: '2031-01-01', begunThatDay: 1 };
    const first = whatIsDue(ahead, at('2027-03-03'), 'every-day');
    expect(first).toEqual({
      due: false,
      isClockBehind: true,
      round: { ...ahead, behindSince: '2027-03-03' },
    });
    const behind = { ...ahead, behindSince: '2027-03-03' };
    expect(whatIsDue(behind, at('2027-03-03', '23:59'), 'every-day')).toEqual({ due: false });
    expect(isDue(at('2027-03-04', '9:59'), 'every-day', behind)).toBe(false);
    expect(whatIsDue(behind, at('2027-03-04', '10:00'), 'every-day')).toEqual({
      due: true,
      round: { ...ahead, begunOn: '2027-03-04', behindSince: undefined },
    });
  });

  it('starts nothing twice when the clock goes back once more, or is put right again', () => {
    const behind = { ...ROUND, begunOn: '2031-01-01', behindSince: '2027-03-03' };
    expect(whatIsDue(behind, at('2027-02-01'), 'every-day')).toMatchObject({
      due: false,
      round: { behindSince: '2027-02-01' },
    });
    expect(whatIsDue(behind, at('2031-01-01'), 'every-day')).toEqual({
      due: false,
      round: { ...behind, behindSince: undefined },
    });
  });
});

describe('[schedule] the clock on the wall', () => {
  const london = localTimeIn('Europe/London');

  it('shows the day and minute of the place, not of the computer', () => {
    expect(london(new Date('2027-07-01T23:30:00Z'))).toEqual(at('2027-07-02', '0:30'));
    const auckland = localTimeIn('Pacific/Auckland');
    expect(auckland(new Date('2026-12-31T11:00:00Z'))).toEqual(at('2027-01-01', '0:00'));
    expect(() => localTimeIn('Made/Up')).toThrow();
  });

  /** Looks every ten seconds from one moment to another, as the scheduler does. */
  const roundsBetween = (from: string, to: string, minute: number): string[] => {
    const begun: string[] = [];
    let round: Round = { ...ROUND, minute, begunOn: from.slice(0, 10) };
    for (let now = Date.parse(from); now < Date.parse(to); now += 10_000) {
      const next = whatIsDue(round, london(new Date(now)), 'every-day');
      if (!next.due) continue;
      round = next.round;
      begun.push(new Date(now).toISOString());
    }
    return begun;
  };

  it('gives each day one round, at the same time on the wall, when summer time begins and ends', () => {
    // The clock goes forward on the 28th of March, and back on the 31st of October.
    expect(roundsBetween('2027-03-26T12:00:00Z', '2027-03-30T00:00:00Z', 540)).toEqual([
      '2027-03-27T09:00:00.000Z',
      '2027-03-28T08:00:00.000Z',
      '2027-03-29T08:00:00.000Z',
    ]);
    expect(roundsBetween('2027-10-29T12:00:00Z', '2027-11-02T00:00:00Z', 540)).toEqual([
      '2027-10-30T08:00:00.000Z',
      '2027-10-31T09:00:00.000Z',
      '2027-11-01T09:00:00.000Z',
    ]);
  });

  it('counts days by the calendar, and knows a damaged one', () => {
    expect(daysBetween('2027-03-27', '2027-03-29')).toBe(2);
    expect(daysBetween('2027-03-01', '2027-02-28')).toBe(-1);
    expect(isDay('2027-03-01')).toBe(true);
    for (const value of ['2027-3-1', '2027-13-01', '', 5, null]) expect(isDay(value)).toBe(false);
  });
});

describe('[schedule] the steps of a round', () => {
  const ALL: MayInRound = { look: true, write: true, remindWithoutLook: false };
  const today = at('2027-03-03');
  const aWeekLater = at('2027-03-08');
  const looked = { kind: 'read_replies', state: 'done', failure: undefined } as const;

  it('looks first, then writes the reminders, and once a week to new companies', () => {
    expect(firstStep(ROUND, today, ALL)).toBe('read_replies');
    expect(stepAfter(looked, ROUND, today, ALL)).toBe('chase');
    expect(stepAfter(looked, ROUND, aWeekLater, ALL)).toBe('prepare');
    for (const kind of ['chase', 'prepare'] as const) {
      expect(stepAfter({ ...looked, kind }, ROUND, aWeekLater, ALL)).toBeUndefined();
    }
  });

  it('writes no reminders after a look that failed, whatever the reason', () => {
    for (const failure of [...JOB_FAILURES, undefined]) {
      const failed = { kind: 'read_replies', state: 'failed', failure } as const;
      expect(stepAfter(failed, ROUND, today, ALL)).toBeUndefined();
    }
  });

  it('writes to new companies when only the mailbox was the reason, and nothing after anything else', () => {
    const goesOn = JOB_FAILURES.filter(
      (failure) =>
        stepAfter({ kind: 'read_replies', state: 'failed', failure }, ROUND, aWeekLater, ALL) ===
        'prepare',
    );
    expect(new Set(goesOn)).toEqual(
      new Set([
        'wrong-password',
        'no-mailbox',
        'server-not-usable',
        'mailbox-not-read',
        'mailbox-stops-reading',
      ]),
    );
  });

  it('only looks without consent', () => {
    const may = { ...ALL, write: false };
    expect(firstStep(ROUND, aWeekLater, may)).toBe('read_replies');
    expect(stepAfter(looked, ROUND, aWeekLater, may)).toBeUndefined();
  });

  it('writes reminders without a look for somebody who sends by hand, and only for them', () => {
    const byHand = { look: false, write: true, remindWithoutLook: true };
    expect(firstStep(ROUND, today, byHand)).toBe('chase');
    expect(firstStep(ROUND, aWeekLater, byHand)).toBe('prepare');
    const notConnected = { ...byHand, remindWithoutLook: false };
    expect(firstStep(ROUND, today, notConnected)).toBeUndefined();
    expect(firstStep(ROUND, aWeekLater, notConnected)).toBe('prepare');
  });

  it('remembers when letters to new companies were asked for, so that they are not each day', () => {
    const id = asJobId('job-1');
    expect(atStep(ROUND, aWeekLater, 'chase', id)).toEqual({ ...ROUND, jobId: id });
    const asked = atStep(ROUND, aWeekLater, 'prepare', id);
    expect(asked).toEqual({ ...ROUND, jobId: id, wroteNewOn: '2027-03-08' });
    expect(stepAfter(looked, asked, at('2027-03-09'), ALL)).toBe('chase');
    // Written down with a clock that was years ahead.
    expect(stepAfter(looked, { ...ROUND, wroteNewOn: '2031-01-01' }, today, ALL)).toBe('prepare');
  });

  it('begins a day after the app first saw somebody, and with new companies a week after', () => {
    const now = at('2027-03-03', '8:00');
    const round = firstRound('made-up', now);
    for (const howOften of ['every-day', 'twice-a-day'] as const) {
      expect(isDue(at('2027-03-03', '23:59'), howOften, round)).toBe(false);
      expect(isDue(at('2027-03-04', '20:00'), howOften, round)).toBe(true);
    }
    expect(stepAfter(looked, round, at('2027-03-04'), ALL)).toBe('chase');
    expect(stepAfter(looked, round, at('2027-03-10'), ALL)).toBe('prepare');
  });

  it('has no job that sends, tests, or does anything else', () => {
    expect(JOB_KINDS.filter(isInARound)).toEqual(['prepare', 'read_replies', 'chase']);
  });

  it('comes every day when nobody chose, and when the choice is damaged', () => {
    for (const value of [undefined, null, '', 'often', 3])
      expect(asHowOften(value)).toBe('every-day');
    expect(asHowOften('every-week')).toBe('every-week');
  });
});
