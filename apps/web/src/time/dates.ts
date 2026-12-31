import type { IsoTime } from '@unlisted/core';
import { texts } from './texts.js';

export const DAY_IN_MS = 24 * 60 * 60 * 1000;

const LOCALE = 'en-GB';
const parts = {
  day: new Intl.DateTimeFormat(LOCALE, { day: 'numeric' }),
  month: new Intl.DateTimeFormat(LOCALE, { month: 'long' }),
  time: new Intl.DateTimeFormat(LOCALE, { hour: 'numeric', minute: '2-digit', hour12: true }),
};

/** The start of the day where the person is, so that two times of one day are the same day. */
export function startOfDay(at: Date | IsoTime): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** How many midnights lie between, so tomorrow is 1 also when it is only an hour away. */
export function daysBetween(from: Date | IsoTime, to: Date | IsoTime): number {
  // Rounded, because a day has 23 or 25 hours when the clocks change.
  return Math.round((startOfDay(to) - startOfDay(from)) / DAY_IN_MS);
}

/** "9 January". */
export function longDay(at: Date | IsoTime): string {
  const date = new Date(at);
  return `${parts.day.format(date)} ${parts.month.format(date)}`;
}

/** "9 Jan", for where there is little room. */
export function shortDay(at: Date | IsoTime): string {
  const date = new Date(at);
  return `${parts.day.format(date)} ${parts.month.format(date).slice(0, 3)}`;
}

/** "9 Jan 2027". */
export function fullDay(at: Date | IsoTime): string {
  return `${shortDay(at)} ${String(new Date(at).getFullYear())}`;
}

/** "9 January", and the year too where it is another one than now and long ago. */
export function pastDay(at: IsoTime, now: Date): string {
  return daysBetween(at, now) > 300
    ? `${longDay(at)} ${String(new Date(at).getFullYear())}`
    : longDay(at);
}

/** "today", "yesterday" or "20 December". */
export function dayInWords(at: IsoTime, now: Date): string {
  const ago = daysBetween(at, now);
  if (ago === 0) return texts.today;
  return ago === 1 ? texts.yesterday : pastDay(at, now);
}

/** "today, 9:30 am". */
export function moment(at: IsoTime, now: Date): string {
  return texts.atTime(dayInWords(at, now), clock(at));
}

/** "9:30 am". */
export function clock(at: IsoTime): string {
  return parts.time.format(new Date(at));
}

/** How long until something that is due: "in 6 days". */
export function until(at: IsoTime, now: Date): string {
  const days = daysBetween(now, at);
  if (days < 0) return texts.dueNow;
  if (days === 0) return texts.today;
  return days === 1 ? texts.tomorrow : texts.inDays(days);
}

/** "9 days", and "3 months" where days say little. */
export function howLong(days: number): string {
  return days < 60 ? texts.days(days) : texts.months(Math.round(days / 30.4));
}

export const capital = (words: string): string => words.charAt(0).toUpperCase() + words.slice(1);
