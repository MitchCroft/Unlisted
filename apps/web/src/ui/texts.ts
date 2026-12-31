/**
 * Every sentence that the shared parts bring themselves, in one place, so that they can be translated.
 * What a screen says about its own things comes from that screen.
 */
export const texts = {
  appName: 'Unlisted',

  // The frame of a page
  skip: 'Skip to the content',
  mainMenu: 'Main',
  requestsOf: 'Requests of',
  otherPeople: 'Other people',
  addPerson: 'Add a person',
  whoseRequests: 'Whose requests?',
  shownNow: 'Shown now',
  backTo: 'Back to',
  opensOutside: '(opens in a new tab)',

  // A letter, and going from one to the next
  copy: 'Copy',
  copied: 'Copied',
  selectToCopy: 'This browser did not copy it. It is selected now, so copy it with the keys.',
  before: 'Letter before',
  next: 'Next letter',
  /** Between two numbers: "4 of 12". */
  of: 'of',

  // Dialogs and hints
  close: 'Close',
  goBack: 'Go back',
  moreAbout: (what: string) => `More about: ${what}`,
  learnMore: 'Learn more',
  learnMoreAbout: (what: string) => `Learn more about: ${what}`,

  // Loading, the table and the status labels
  loading: (what: string) => `Loading ${what}`,
  needsLook: 'Needs a look:',
  unknownStatus: 'Unlisted does not know this state yet',

  // Light or dark
  theme: 'Light or dark',
  themeSystem: 'Same as my device',
  themeLight: 'Light',
  themeDark: 'Dark',

  // A failure, with and without a code
  wentWrong: 'Something went wrong',
  tryAgainWithCode:
    'Try again in a moment. If it happens again, ask your admin and give them the code.',
  tryAgain: 'Try again in a moment. If it happens again, ask your admin.',
  notReady: 'Unlisted is not ready right now',
  notReadyHelp: 'It may be starting or stopping. Try again in a minute.',
  noAnswer: 'Unlisted does not answer',
  noAnswerHelp:
    'The connection may be gone, or the server is switched off. Check your connection and try again.',
} as const;
