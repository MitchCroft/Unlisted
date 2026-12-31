import { describe, expect, it } from 'vitest';
import {
  capital,
  daysBetween,
  dayInWords,
  fullDay,
  howLong,
  moment,
  pastDay,
  until,
} from './dates.js';

const at = (day: number, hour = 12, month = 11, year = 2026) =>
  new Date(year, month, day, hour, 5).toISOString();
const NOW = new Date(2026, 11, 31, 23, 30);

describe('[plain-language] days in words', () => {
  it('counts midnights and not hours', () => {
    expect(daysBetween(NOW, at(1, 0, 0, 2027))).toBe(1);
    expect(daysBetween(at(31, 0), NOW)).toBe(0);
    expect(daysBetween(new Date(2026, 2, 1), new Date(2026, 5, 1))).toBe(92);
  });

  it.each([
    [at(31, 8), 'today'],
    [at(1, 8, 0, 2027), 'tomorrow'],
    [at(6, 8, 0, 2027), 'in 6 days'],
    [at(29), 'due now'],
  ])('says how long it is until something: %s', (when, says) => {
    expect(until(when, NOW)).toBe(says);
  });

  it('names the day before today, and the year of what is long ago', () => {
    expect(dayInWords(at(30), NOW)).toBe('yesterday');
    expect(dayInWords(at(20), NOW)).toBe('20 December');
    expect(pastDay(at(3, 12, 0, 2025), NOW)).toBe('3 January 2025');
    expect(moment(at(31, 8), NOW)).toBe('today, 8:05 am');
    expect(fullDay(at(1, 8, 8))).toBe('1 Sep 2026');
  });

  it('counts in months where days say little', () => {
    expect([howLong(1), howLong(59), howLong(91)]).toEqual(['1 day', '59 days', '3 months']);
    expect(capital('in 6 days')).toBe('In 6 days');
  });
});
