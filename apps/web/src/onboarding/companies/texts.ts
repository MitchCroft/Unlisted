/** What the part "Which companies" says, in one place so that it can be translated. */
const about = (count: number) =>
  count === 1 ? 'about 1 company' : `about ${String(count)} companies`;
const more = (count: number) =>
  count === 1 ? '1 more company' : `${String(count)} more companies`;

const you = {
  lead: 'A letter tells a company who you are. So it can be wise to start with those that show your details to everybody.',
  ask: (count: number) =>
    `About ${more(count)} will get your name, your email addresses and your town. Some of them may have nothing about you until then. No letter goes before you have checked it.`,
  workContactsHint:
    'They sell names, jobs, work email addresses and phone numbers to sales teams. Useful if a work address of yours could be in such a list.',
  moved: (place: string, count: number) =>
    `You moved to ${place}, so letters go to people-search sites only again. Write to about ${more(count)} there? They will get your name, your email addresses and your town.`,
  askAllLater:
    'This adds nobody for now. Later, your name, your email addresses and your town can go to all companies on the list, and not only to people-search sites. Is that right?',
};

const them: typeof you = {
  lead: 'A letter tells a company who the person is. So it can be wise to start with those that show details to everybody.',
  ask: (count) =>
    `About ${more(count)} will get their name, their email addresses and their town. Some of them may have nothing about them until then. No letter goes before you have checked it.`,
  workContactsHint:
    'They sell names, jobs, work email addresses and phone numbers to sales teams. Useful if a work address of theirs could be in such a list.',
  moved: (place, count) =>
    `They moved to ${place}, so letters go to people-search sites only again. Write to about ${more(count)} there? They will get their name, their email addresses and their town.`,
  askAllLater:
    'This adds nobody for now. Later, their name, their email addresses and their town can go to all companies on the list, and not only to people-search sites. Is that right?',
};

export const companiesTexts = { you, them } as const;

export const texts = {
  title: 'Which companies',
  saveFirst: 'Save the details above first. Then this part opens.',
  question: 'Which companies get a letter',
  few: (count: number) => `People-search sites, ${about(count)}`,
  fewSmall: 'They show people’s details to anyone who searches.',
  all: (count: number) => `All companies on the list, about ${String(count)}`,
  allSmall: 'Also those that sell lists to other companies.',
  fewNoNumber: 'People-search sites',
  allNoNumber: 'All companies on the list',
  noLetters:
    'Unlisted cannot write letters for this place yet. What you choose here counts once it can.',

  workContacts: 'Also companies that sell work contact details',
  addsNobody:
    'With the people-search sites alone this adds nobody. It counts once all companies are chosen.',
  addsNobodyYet: 'This adds nobody for now.',
  addsSome: (count: number) => `About ${more(count)}.`,

  askTitle: 'One question first',
  askNobody:
    'This adds nobody for now. Once all companies are chosen, those that sell work contact details get letters as well. Is that right?',
  askWorkLater:
    'This adds nobody for now. Later, companies that sell work contact details can get letters as well. Is that right?',
  newNumber: 'The number has changed since it was on this page, so please look at it once more.',
  yesAll: 'Yes, write to all',
  yesAllLater: 'Yes, choose all',
  noAll: 'No, start small',
  yesWork: 'Yes, write to them too',
  noWork: 'No, leave them out',

  onlyOwner:
    'Only the owner of these requests can choose more companies. You can go back to fewer.',
  saving: 'Saving',
  saved: 'Saved.',
  notSaved: 'The choice could not be saved',
  notKnown: 'Unlisted does not know whether the choice was saved',
  changedSince: 'Somebody else has changed the details in the meantime',
  changedSinceText:
    'So nothing was chosen. Load the newest details, and choose again. They take the place of what you typed on this page.',
  loadNewest: 'Load the newest details',
  notLoaded: 'The newest details could not be loaded',
} as const;
