/** What the frame around every screen says, in one place so that it can be translated. */
export const texts = {
  loadingWho: 'Unlisted',
  loadingPeople: 'your people',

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
  messages: 'Messages',
  unread: (count: number) => `${String(count)} unread`,
  accounts: 'Accounts',
  onHold: 'On hold',
  signingIn: 'Signing in',
  servers: 'Servers',
  nobodyYet: 'Nobody added yet',

  checkAndSend: 'Check and send',
  checkShort: 'Check',
  sentLetters: 'Sent letters',
  sentShort: 'Sent',
} as const;
