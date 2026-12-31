/** What the part "Start" says, in one place so that it can be translated. */
export const texts = {
  title: 'Start',
  missing: 'Before the first letters can be written, this is missing:',
  missingNoLetters: 'Before you can finish, this is missing:',
  ready: 'Everything is there. You can press the button now.',
  enterDetails: 'Enter the details and save them',
  saveChanges: 'Save what you changed',
  agree: 'Agree to the letters',
  ownerAgrees: 'The agreement, which only the owner can give',
  connect: 'Connect a mailbox and test it, or choose to send every letter yourself',
  ownerConnects:
    'A mailbox, which only the owner can connect, or the choice to send every letter yourself',
  testRuns: 'The test of the mailbox is not over yet',
  testFailed: 'Get the mailbox through its test',
  companies: 'Answer the question about the companies',

  what: 'Once you press the button, Unlisted writes the first letters. That takes a few minutes. Nothing is sent: every letter waits until somebody has checked it.',
  notYet: 'The page where you check and send them is still being built.',
  noLetters:
    'Unlisted cannot write letters for this place yet, so nothing is written now. You can finish the set-up all the same.',
  write: 'Write the first letters',
  finish: 'Finish the set-up',
  working: 'Starting',
  finished: 'The set-up is finished. You can still change every part on this page.',
  toOverview: 'See how the requests are doing',

  notStarted: 'The set-up could not be finished',
  notKnown: 'Unlisted does not know whether the set-up is finished',
  noConsent: 'The agreement is missing. It may have been taken back since this page was opened.',
  notFinished:
    'The mailbox has not passed a test yet. It may have changed since this page was opened.',
  tooMany: 'Too many tries for now',
  wait: (time: string) => `Try again in ${time}. Nothing was written.`,
} as const;
