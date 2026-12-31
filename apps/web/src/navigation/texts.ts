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
  /** Counted in companies, because nobody has put the letters of others together yet. */
  needsYou: (count: number) =>
    count === 1 ? '1 company needs you' : `${String(count)} companies need you`,
  damagedName: 'Details cannot be read',
  damagedSays: 'enter them again',

  overview: 'Overview',
  waits: (things: number) => `${String(things)} to do`,
  companies: 'Companies',
  unknownGroup: 'State not known',
  start: 'Start',
  onHold: 'On hold',
  nobodyYet: 'Nobody added yet',

  // Pages that are not built yet
  stillBuilt: 'This page is still being built.',
  checkAndSend: 'Check and send',
  sendYourself: 'Letters that you send yourself',
  mailbox: 'Mailbox',
  nothingGoes: 'This page is still being built. Nothing goes to any company until it is there.',
  notHereYet: 'This page is still being built.',
} as const;
