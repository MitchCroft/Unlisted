/** What the frame around every screen says, in one place so that it can be translated. */
export const texts = {
  loadingWho: 'Unlisted',
  loadingPeople: 'your people',
  signedOut: 'You are not signed in',
  signedOutLead: 'Sign in to go on.',
  signedOutSince:
    'You were signed out while this page was open. What you saved is kept. What was not saved before that is lost. Sign in to go on.',
  lookAgain: 'Look again',

  // Whose requests they are
  roleOwn: 'You',
  roleLookedAfter: 'You look after these requests',
  roleHelps: 'Shared with you to help',
  roleLooks: 'Shared with you to look at',

  // What each of the others needs
  onlyToLook: 'only to look at',
  notSetUp: 'set-up not finished',
  nothingToDo: 'nothing to do',
  toDo: (count: number) => (count === 1 ? '1 thing to do' : `${String(count)} things to do`),
  damagedName: 'Details cannot be read',
  damagedSays: 'enter them again',

  overview: 'Overview',
  start: 'Start',

  // The first page, until the overview is there
  requestsOf: (name: string) => `The requests of ${name}`,
  setUpWaits: 'The set-up is not finished. Nothing is written or sent until it is.',
  noConsentWaits: 'Nothing is sent until the agreement is given for the details as they are now.',
  setUpDone: 'The details and the agreement are there.',
  goOn: 'Go on with the set-up',
  change: 'Look at the details and the agreement',
} as const;
