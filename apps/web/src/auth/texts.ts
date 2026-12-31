/** What the pages before the app say, and the one about one's own account. */
export const texts = {
  tabTitle: (page: string) => `${page} - Unlisted`,
  theWayIn: 'the page to sign in',

  signIn: 'Sign in',
  signingIn: 'Signing in...',
  email: 'Email address',
  password: 'Password',
  noEmail: 'Enter your email address.',
  noPassword: 'Enter your password.',

  // Why somebody is here
  ended: 'You were signed out while this page was open',
  endedText:
    'What you saved is kept. What was not saved before that is lost. After signing in, you are back at the same page.',
  left: 'You are signed out',
  leftText: 'That goes for every tab of this browser.',
  notKept: 'Your browser did not keep the sign-in',
  notKeptText:
    'Unlisted needs a cookie for it. Allow cookies for this address in the settings of your browser, and sign in again.',
  made: 'Your account is made',
  madeText: 'Sign in with it.',
  taken: 'The first account is there already',
  takenText:
    'The code works only once. If it was you who made the account, sign in with it. If nobody you know did, ask whoever runs this Unlisted.',

  // What the server says no to
  wrong: 'The email address or the password is wrong',
  wrongText: 'Check both. Capital letters count in the password.',
  tooMany: 'Too many tries',
  wait: (time: string) => `Wait ${time}, then try again.`,
  minutes: (count: number) => (count <= 1 ? 'a minute' : `${String(count)} minutes`),
  someMinutes: 'a few minutes',
  elsewhere: 'Signing in does not work at this address',
  elsewhereText: (address: string) =>
    `You are at ${address}. Unlisted takes a password only at the address that was set for it. Open that one. If it looks the same to you, ask your admin and give them the code.`,
  loadAgain: 'Unlisted could not tell that this came from its own page',
  loadAgainText: 'Load this page again, and try once more.',

  // Pages that take no password
  off: 'Signing in with a password is switched off',
  offText: 'Ask your admin how to sign in here.',
  notSafe: 'This address is not safe for a password',
  notSafeText: (address: string) =>
    `You are at ${address}, without encryption, so others in the network could read what you type. Open Unlisted at its own address. It begins with https://.`,
  needsHttpsText: (address: string) =>
    `You are at ${address}. Unlisted takes a password only at its own address. It begins with https://.`,
  notSafeAsk: 'If you do not know it, ask your admin. It is what they set as BASE_URL.',
  noAccess: 'You do not have access',
  noAccessText: 'Your sign-in worked, but this account may not use Unlisted. Ask your admin.',

  // The first admin
  firstStart: 'Making an admin',
  steps: ['The code', 'Your account'],
  welcome: 'Welcome to Unlisted',
  welcomeText:
    'No admin has a password yet. To make sure that this Unlisted is yours, enter the code from its log.',
  code: 'Code',
  codeHint:
    'Unlisted writes it into its log at each start, until an admin has a password. It works once.',
  noCode: 'Enter the code from the log.',
  wrongCode: 'This is not the code. Copy it again from the newest start in the log.',
  where: 'Where to find it',
  whereText: 'On the computer where Unlisted runs:',
  command: 'docker compose logs unlisted',
  whereLast: 'Look for setupCode. If it is there more than once, the last one counts.',
  whereChosen: 'If you set SETUP_TOKEN yourself, the code is what you chose.',
  goOn: 'Go on',
  yourAccountText: 'It looks after this Unlisted: it is the one that sees when something is wrong.',
  name: 'Your name',
  nameHint: 'Shown to people you share with. It is in no letter.',
  emailHint: 'You sign in with it.',
  passwordHint: 'A few words in a row are easy to remember and hard to guess.',
  passwordBelow: 'At least 12 characters.',
  show: 'Show the password',
  make: 'Make my account',
  making: 'Making it...',
  backToCode: 'Back to the code',

  // One's own account
  account: 'Your account',
  signedInAs: (name: string, email: string) => `You are signed in as ${name}, ${email}.`,
  signOut: 'Sign out',
  notOut: 'You are not signed out yet',
  toStart: 'Go to the start page',
  nothingYet: 'You are signed in',
  nothingYetText: (name: string) =>
    `Hello ${name}. The pages for your requests are still being built, so there is nothing more here in this version.`,
} as const;
