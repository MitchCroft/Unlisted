import type { WaitingLetterAnswer } from '@unlisted/core';
import { longDay } from '../time/dates.js';
import { texts } from './texts.js';

/** That the same text went to this company before, or counts as sent to it. */
export function wentBeforeText({
  at,
  countedAsSent,
}: NonNullable<WaitingLetterAnswer['wentAlready']>): string {
  if (countedAsSent === true) {
    return at === undefined ? texts.countedBeforeNoDay : texts.countedBefore(longDay(at));
  }
  return at === undefined ? texts.wentBeforeNoDay : texts.wentBefore(longDay(at));
}
