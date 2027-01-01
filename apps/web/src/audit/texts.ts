import { count } from './sentences-texts.js';

const often = (times: number): string => (times === 1 ? 'once' : count(times, 'time'));

/** What the pages about the audit trail say, in one place so that it can be translated. */
export const texts = {
  title: 'Who did what',
  lead: 'The newest first. Only you see this page, and nobody who helps does.',
  what: 'who did what',
  overview: 'Overview',
  onlyOwner: 'Only whoever added this person sees who did what.',
  nothing: 'Nothing yet',
  nothingText: 'What somebody does here is written down, and by whom.',

  ownTitle: 'Your sign-ins',
  ownLead: 'When you signed in, when that was refused, and what was done to your account.',
  ownWhat: 'your sign-ins',
  ownLink: 'See your sign-ins',
  ownNothingText: 'The next time you sign in comes here.',
  ownHint: 'Tries that were refused can take an hour to show up here.',

  unknown: 'Something was done that this version of Unlisted cannot show.',
  noDay: 'On a day that cannot be read',
  noTime: '–',
  refused: 'Refused',
  older: 'Show older',
  loadingOlder: 'older entries',
  noOlder: 'Unlisted could not load older entries',
  noOlderText: 'They may be gone in the meantime.',
  fromNewest: 'Start from the newest',
  forGood: 'Unlisted keeps these entries for good.',
  goAfter: (days: number): string => `Entries go some time after ${count(days, 'day')}.`,
  noProof: 'Whoever runs Unlisted could change them, so they are no proof.',

  refusedTitle: 'Refused sign-ins',
  refusedWhat: 'how often signing in was refused',
  refusedNever: 'Signing in was never refused, as far as the entries go back.',
  refusedCount: (lastWeek: number, all: number): string =>
    `Signing in was refused ${often(lastWeek)} in the last 7 days, and ${often(all)} in all.`,
  refusedDamaged: (damaged: number): string =>
    `There were more: ${count(damaged, 'entry', 'entries')} about it cannot be read.`,
  refusedHint:
    'This does not say at whose account. Everybody sees their own under “Your sign-ins”. New ones can take an hour to show up.',
};
