import { count } from './sentences-texts.js';

const often = (times: number): string => (times === 1 ? 'once' : count(times, 'time'));

/** What the pages about the audit trail say, in one place so that it can be translated. */
export const texts = {
  title: 'Who did what',
  lead: 'The newest first. Only you see this page, and nobody who helps does.',
  what: 'who did what',
  overview: 'Overview',
  onlyOwner: 'Only whoever added this person sees who did what.',
  nothing: 'No entries',
  nothingText: 'What somebody does here is written down, and by whom.',

  ownTitle: 'Your sign-ins',
  ownLead:
    'When somebody signed in to your account, when that was refused, and what was done to it.',
  ownWhat: 'your sign-ins',
  ownLink: 'See your sign-ins',
  ownNothingText: 'The next time somebody signs in to your account comes here.',
  ownYou:
    '“You” is whoever was signed in to your account. If something here was not you, change your password and tell whoever runs Unlisted.',
  ownHint:
    'Tries that were refused can take an hour to show up here, at the time of the first one. Tries that had to wait, because there were too many, are never here.',

  unknown: 'Something was done that this version of Unlisted cannot show.',
  noDay: 'On a day that cannot be read',
  noTime: '–',
  refused: 'Refused',
  older: 'Show older',
  loadingOlder: 'older entries',
  noOlder: 'Unlisted could not load older entries',
  noOlderText: 'They may be gone in the meantime.',
  fromNewest: 'Start from the newest',
  /** The app does not know whether there was another limit before, so it does not say that none are gone. */
  howFarBack: (days: number | undefined): string =>
    days === undefined
      ? 'Unlisted removes no entries at the moment. Older ones may be gone, if there was a limit before.'
      : `Entries go some time after ${count(days, 'day')}. Some may have gone earlier, if the limit was shorter before.`,
  noProof: 'Whoever runs Unlisted could change them, so they are no proof.',

  refusedTitle: 'Refused sign-ins',
  refusedWhat: 'how often signing in was refused',
  refusedNever: 'Signing in was never refused, as far as the entries go back.',
  refusedCount: (lastWeek: number, all: number): string =>
    `Signing in was refused ${often(lastWeek)} in the last 7 days, and ${often(all)} in all.`,
  refusedDamaged: (damaged: number): string =>
    `There were more: ${count(damaged, 'entry', 'entries')} about it cannot be read.`,
  refusedHint:
    'This does not say at whose account. People see wrong tries at their own account under “Your sign-ins”. Tries that had to wait, because there were too many, and those with an address that no account has are only in this number. It also counts wrong passwords that somebody typed under “Your account”. New ones can take an hour to show up.',
};
