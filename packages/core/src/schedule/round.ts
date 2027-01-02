import type { JobId } from '../ids.js';
import type { JobFailure } from '../jobs/job-failure.js';
import type { Job, JobKind } from '../jobs/job.js';
import { DAYS_BETWEEN, type HowOften } from './how-often.js';
import { daysBetween, type Day, type LocalTime } from './local-time.js';

/**
 * The only jobs that the app starts by itself. Each of them looks or writes, and none can send: what is
 * written waits until somebody has looked at it. `JobRunner` refuses any other job of the schedule, so what is
 * stored cannot make one.
 */
export const KINDS_IN_A_ROUND = ['read_replies', 'prepare', 'chase'] as const;
export type KindInARound = (typeof KINDS_IN_A_ROUND)[number];

export const isInARound = (kind: JobKind): kind is KindInARound =>
  KINDS_IN_A_ROUND.some((each) => each === kind);

/** Rounds begin between 8:00 and 20:00, so that they are spread, and so that most messages come by day. */
const FIRST_MINUTE = 8 * 60;
const MINUTES = 12 * 60;
const HALF = MINUTES / 2;
/** Letters to new companies are written once in so many days. */
const WEEK = 7;

/** Where the daily round of one person stands. */
export interface Round {
  /** The minute of the day at which it begins. Drawn once. */
  readonly minute: number;
  /** The day on which the last one began. For somebody new, the day on which the app first saw them. */
  readonly begunOn: Day;
  /** How many of that day are over or have begun. More than one only with `twice-a-day`. */
  readonly begunThatDay: number;
  /** When letters to new companies were last asked for. */
  readonly wroteNewOn: Day;
  /** The job that it is at. Undefined between two rounds. */
  readonly jobId: JobId | undefined;
  /** The day on which the app saw that the clock is behind `begunOn`. Undefined while it is not. */
  readonly behindSince: Day | undefined;
}

/** Draws the minute from an id, which is random (`IdGenerator`). */
export function minuteFrom(id: string): number {
  // FNV-1a, which spreads ids that are nearly the same.
  let hash = 0x811c9dc5;
  for (const sign of id) hash = Math.imul(hash ^ (sign.codePointAt(0) ?? 0), 0x01000193) >>> 0;
  return FIRST_MINUTE + (hash % MINUTES);
}

export const isMinuteOfARound = (value: unknown): value is number =>
  Number.isInteger(value) &&
  (value as number) >= FIRST_MINUTE &&
  (value as number) < FIRST_MINUTE + MINUTES;

/**
 * For somebody whom the schedule has not seen before. The set-up has just written letters, or somebody did by
 * hand before there was a schedule. So the first round comes the next day, and new companies in a week.
 */
export const firstRound = (id: string, { day }: LocalTime): Round => ({
  minute: minuteFrom(id),
  begunOn: day,
  begunThatDay: 2,
  wroteNewOn: day,
  ...{ jobId: undefined, behindSince: undefined },
});

export type WhatIsDue =
  /** Save this one as the round that begins now. */
  | { readonly due: true; readonly round: Round }
  /** Save `round` if there is one. */
  | { readonly due: false; readonly round?: Round; readonly isClockBehind?: true };

const NOT_DUE: WhatIsDue = { due: false };

/**
 * Whether the next round begins now. It goes by days of the calendar and by what the clock on the wall shows.
 *
 * - There is one at the minute of the person, after as many days as chosen.
 * - One that was missed comes at once, whatever the time. However many were missed, that is one.
 * - When the clock was set back, nothing is due on that day. From the next one on it goes by the clock as it is.
 */
export function whatIsDue(round: Round, now: LocalTime, howOften: HowOften): WhatIsDue {
  const { begunOn, behindSince } = round;
  const isBehind = daysBetween(begunOn, now.day) < 0;
  if (isBehind && (behindSince === undefined || daysBetween(behindSince, now.day) < 0)) {
    return { due: false, round: { ...round, behindSince: now.day }, isClockBehind: true };
  }
  if (!isBehind && behindSince !== undefined) {
    return { due: false, round: { ...round, behindSince: undefined } };
  }
  const days = daysBetween(isBehind ? (behindSince ?? now.day) : begunOn, now.day);
  const passed = minutesOf(round, howOften).filter((minute) => minute <= now.minute).length;
  const wait = DAYS_BETWEEN[howOften];
  const isDue =
    days === 0
      ? howOften === 'twice-a-day' && !isBehind && round.begunThatDay < passed
      : days > wait || (days === wait && passed > 0);
  if (!isDue) return NOT_DUE;
  const begun = { begunOn: now.day, begunThatDay: Math.max(1, passed), behindSince: undefined };
  return { due: true, round: { ...round, ...begun } };
}

/** With two a day there is one in each half, six hours apart. */
function minutesOf({ minute }: Round, howOften: HowOften): readonly number[] {
  if (howOften !== 'twice-a-day') return [minute];
  const first = FIRST_MINUTE + Math.floor((minute - FIRST_MINUTE) / 2);
  return [first, first + HALF];
}

/** What a round may do for somebody at this moment. Ask for it again before each step. */
export interface MayInRound {
  /** A mailbox is connected, so there are replies to look for. */
  readonly look: boolean;
  /**
   * Somebody agreed to the details as they are, so letters may be written with them. Nothing is written
   * without that, because nobody could send it.
   */
  readonly write: boolean;
  /** The person sends by hand and looks for answers themselves, so a reminder needs no look first. */
  readonly remindWithoutLook: boolean;
}

/** The job of a step, as it ended. */
export type StepEnd = Pick<Job, 'kind' | 'failure'> & { readonly state: 'done' | 'failed' };

/** After a look that failed for one of these, the folder of the person is as it was. */
const ONLY_THE_MAILBOX: readonly (JobFailure | undefined)[] = [
  'wrong-password',
  'no-mailbox',
  'server-not-usable',
  'mailbox-not-read',
  'mailbox-stops-reading',
];

/** Whether letters to new companies are to be written again. Also when the day is after today: the clock was wrong. */
export const areNewLettersDue = ({ wroteNewOn }: Round, { day }: LocalTime): boolean => {
  const days = daysBetween(wroteNewOn, day);
  return days >= WEEK || days < 0;
};

/** The first job of a round, or undefined when there is nothing to do for the person today. */
export function firstStep(round: Round, now: LocalTime, may: MayInRound): KindInARound | undefined {
  return may.look ? 'read_replies' : writing(round, now, may, may.remindWithoutLook);
}

/**
 * The job after this one, or undefined when the round is over. Reminders are only for somebody whose replies
 * were read just now. Letters to new companies say nothing about an answer, so they do not wait for a mailbox
 * that cannot be read. After anything else that failed, the round is over: nobody knows what is there.
 */
export function stepAfter(
  { failure, kind, state }: StepEnd,
  round: Round,
  now: LocalTime,
  may: MayInRound,
): KindInARound | undefined {
  if (kind !== 'read_replies') return undefined;
  if (state === 'failed' && !ONLY_THE_MAILBOX.includes(failure)) return undefined;
  return writing(round, now, may, state === 'done');
}

/** `prepare` writes the reminders too, unless its job finds that they have to wait. */
const writing = (
  round: Round,
  now: LocalTime,
  { write }: MayInRound,
  mayRemind: boolean,
): KindInARound | undefined => {
  if (!write) return undefined;
  if (areNewLettersDue(round, now)) return 'prepare';
  return mayRemind ? 'chase' : undefined;
};

/** The round with this job as the one that it is at. */
export const atStep = (
  round: Round,
  { day }: LocalTime,
  kind: KindInARound,
  jobId: JobId,
): Round => ({ ...round, jobId, ...(kind === 'prepare' ? { wroteNewOn: day } : {}) });
