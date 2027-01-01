import type { StartCheckPoint } from '@unlisted/core';

const nameOf = {
  address: 'The address',
  service: 'The sign-in service',
  data: 'The place for the data',
  key: 'The key for passwords',
  limits: 'The limits for the work in the background',
  tool: 'The program that writes the letters',
} satisfies Record<StartCheckPoint['what'], string>;

/** The check after the first start, in one place so that it can be translated. */
export const texts = {
  tab: 'The check',
  what: 'what the check has found',
  looking: 'Unlisted is looking at its settings. This can take a minute.',

  ready: 'Everything is ready',
  readyText: 'Unlisted has looked at its settings.',
  weaker: 'Unlisted is ready',
  weakerText: (count: number) =>
    count === 1
      ? 'It works, and one thing could be better.'
      : 'It works, and some things could be better.',
  wrong: (count: number) =>
    count === 1 ? 'One thing is not right yet' : `${String(count)} things are not right yet`,
  wrongText: (count: number) =>
    `Put ${count === 1 ? 'it' : 'them'} right and look again. Your account is made.`,

  notKnown: 'Not everything could be looked at',
  notKnownText: 'Look again in a moment. Your account is made.',
  notLookedAt: (what: StartCheckPoint['what']) => `${nameOf[what]} could not be looked at`,
  notLookedAtText: 'So Unlisted does not know whether it is right. Its log says more.',

  nameOf,
  address: (address: string) => `${address}. Links and sign-in use it.`,
  service:
    'It answers, and is the one in the settings. Whether it accepts Unlisted shows when somebody signs in.',
  data: 'Unlisted may write there, and nobody else may.',
  keyOpens: 'It opens every saved mailbox password. Keep a copy of it apart from your backups.',
  keyIsSet: 'It is set. Keep a copy of it apart from your backups.',
  more: 'The troubleshooting page has more about each code.',

  lookAgain: 'Look again',
  lookingAgain: 'Looking…',
  looked: 'Looked again just now.',
  notAgain: 'Unlisted could not look again',
  notAgainText: 'What you see here is from before.',
  whatNow: 'What now?',
  setUp: 'Set up my requests',
  toRequests: 'Go to the requests',
} as const;
