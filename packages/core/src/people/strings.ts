import type { PersonField } from './problems.js';

/** What a person reads about the details of somebody. No text here may take in a value that was typed. */

export const FIELD_NAMES: Readonly<Record<PersonField, string>> = {
  profile: 'Details',
  name: 'Full name',
  email: 'Email address for the requests',
  otherEmails: 'Other email addresses',
  replyOnly: 'I use the first address only for these requests',
  city: 'Town or city',
  region: 'State or region',
  country: 'Country',
  place: 'Where the person lives',
  displayName: 'Name in this app',
  startingSet: 'Which companies',
  workContacts: 'Also companies that sell work contact details',
  reviewMode: 'Checking letters',
  consent: 'Your agreement',
};

/** The settings have a page called "Which companies", so the choice on it has another name there. */
export const FIELD_NAMES_IN_SETTINGS: typeof FIELD_NAMES = {
  ...FIELD_NAMES,
  startingSet: 'Who gets a letter',
};

export const PROBLEMS = {
  notDetails: 'These are missing or not in the right form.',
  unknownField: 'There is something here that the app does not know.',
  noDetails: 'Fill these in first. Consent is given for the details that the letters state.',
  hiddenCharacter: 'Remove the line break, tab or other hidden character.',
  notText: 'Enter this as text.',
  tooLong: 'This is too long. Shorten it.',
  noName: 'Enter the full name, as companies would know it.',
  emptyName: 'Enter a name.',
  email: 'Enter one address and nothing else, such as name@example.org.',
  otherEmails: 'Enter each address by itself, such as name@example.org.',
  tooManyEmails: 'Enter no more than 20 addresses.',
  sameEmail: 'Leave out the address that the requests are sent from. It is searched for as well.',
  notYesOrNo: 'Choose yes or no.',
  nothingToSearch:
    'Add another email address, or let companies search for this one. Otherwise there is no address that they can search for.',
  noCity: 'Enter your town or city. The letters state it.',
  noPlace: 'Choose a place from the list. It decides which law the letters use.',
  noCountry: 'Enter the country. The letters state it.',
  countryElsewhere: 'This is not in the place that was chosen. Correct the country or the place.',
  regionElsewhere: 'This is not in the place that was chosen. Correct the region or the place.',
  startingSet: 'Choose people-search sites only, or all companies.',
  reviewMode:
    'Every batch of letters has to be checked before it is sent. Nothing else can be chosen yet.',
  consent: 'Say whose request it is, and agree to the text that is shown.',
} as const;
