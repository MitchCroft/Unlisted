import type { IsoTime } from '@unlisted/core';
import { clock, dayInWords } from '../time/dates.js';

/** The end of a link, with the day first: "7 January, 9:30 am". */
export const endInWords = (time: IsoTime, now: Date): string =>
  `${dayInWords(time, now)}, ${clock(time)}`;

/** What an admin reads about every link that they pass on by hand. */
export const texts = {
  linkFor: (whom: string) => `The link for ${whom}`,
  link: 'Link',
  now: 'You see it only now',
  nowText: 'Copy it before you leave this page. If it gets lost, make a new one.',
  passOn: 'Pass it on yourself, for example in a message or a mail. Unlisted sends nothing.',
  worksUntil: (time: IsoTime, now: Date) => `It works once, until ${endInWords(time, now)}.`,
} as const;
