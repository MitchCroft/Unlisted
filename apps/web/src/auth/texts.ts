/** At the beginning of a sentence. */
const upper = (words: string): string => words.replace(/^the /, 'The ');

/** What the pages before the app say, and the one about one's own account. */
export const texts = {
  tabTitle: (page: string) => `${page} - Unlisted`,
  app: 'Unlisted',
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
    `You are at ${address}. Nobody can sign in there, only at the address that was set for Unlisted. Open that one. If it looks the same to you, ask your admin and give them the code.`,
  loadAgain: 'Unlisted could not tell that this came from its own page',
  loadAgainText: 'Load this page again, and try once more.',

  // Pages that take no password
  off: 'Signing in with a password is switched off',
  offText: 'Ask your admin how to sign in here.',
  offUseService: (service: string) => `Sign in with ${service}.`,
  notSafe: 'This address is not safe for a password',
  notSafeText: (address: string) =>
    `You are at ${address}, without encryption, so others in the network could read what you type. Open Unlisted at its own address. It begins with https://.`,
  needsHttpsText: (address: string) =>
    `You are at ${address}. Unlisted takes a password only at its own address. It begins with https://.`,
  notSafeForService: 'This address is not safe for signing in',
  notSafeForServiceText: (address: string) =>
    `You are at ${address}, without encryption, so others in the network could take over your sign-in. Open Unlisted at its own address. It begins with https://.`,
  needsHttpsForServiceText: (address: string) =>
    `You are at ${address}. Signing in works only at the address of Unlisted. It begins with https://.`,
  notSafeAsk: 'If you do not know it, ask your admin. It is what they set as BASE_URL.',

  // With the sign-in service. It has the name that was set for it, or none
  theService: (name: string | undefined) => name ?? 'the sign-in service',
  or: 'or',
  signInWith: (name: string | undefined) =>
    name === undefined ? 'Use the sign-in service' : `Sign in with ${name}`,
  goingTo: (service: string) => `Going to ${service}...`,
  useAccount: (name: string | undefined) =>
    name === undefined ? undefined : `Use your ${name} account.`,
  notReady: (service: string) => `Signing in with ${service} does not work at the moment`,
  notReadyText: 'Try again in a few minutes. If it goes on, ask your admin and give them the code.',
  serviceGone: 'The sign-in service was taken out of the settings',
  serviceGoneText: 'Sign in another way, or ask your admin.',
  leftAtService: (service: string) =>
    `If you signed in with ${service}, you may still be signed in there. On a computer that others use, sign out there too.`,
  leftThereToo: (service: string) =>
    `${upper(service)} says that it signed you out too. Depending on how it is set up, that can be for Unlisted alone. On a computer that others use, look there to be sure.`,
  haveCode: 'I have the code from the log',
  backToSignIn: 'Back to signing in',
  adminByService: (service: string) =>
    `With ${service}, you become an admin only if a group for admins is set for Unlisted and you are in it.`,

  // Back from it, and not signed in
  again: 'Signing in was not finished',
  againWhy: 'It took too long, or began in another browser',
  againText:
    'Sign in again. If this happens each time, allow cookies for this address in the settings of your browser.',
  denied: (service: string) => `${upper(service)} did not let you in`,
  deniedWhy: (service: string) => `${upper(service)} refused the sign-in`,
  deniedText:
    'Perhaps you pressed Cancel there. Try again. If it happens again, ask your admin and give them the code.',
  waitAnHour: 'Try again in an hour.',
  noAccount: 'There is no account for you yet',
  noAccountLead: 'Your sign-in worked.',
  noAccountWhy: 'Unlisted made no account for you',
  noAccountText: 'Ask your admin and give them the code. After that, sign in the same way.',
  addressTaken: 'There is already an account with your address',
  addressTakenText: (service: string) =>
    `If it is yours, enter its password once. After that, you get into it with ${service}.`,
  addressTakenAsk:
    'If you do not know it, or never had one, ask your admin and give them the code SIGNIN-03.',
  disconnected: (service: string) => `Your account is not connected with ${service} any more`,
  disconnectedText: 'Enter its password to connect it again.',
  disconnectedAsk: 'If you do not know the password, ask your admin.',
  whoThere: (service: string, name: string, email: string) =>
    `At ${service}, you are signed in as ${name}, ${email}.`,
  notConfirmed: 'Go on only if that is you',
  notConfirmedText: (service: string) =>
    `${upper(service)} does not say whether this address is confirmed. Whoever signs in there with this account gets into your account here from then on.`,
  notPossible: 'Signing in did not work',
  notPossibleText:
    'It is nothing that you did. Try again later. If it goes on, ask your admin and give them the code.',
  anotherWay: 'Sign in another way',
  anotherAccount: 'Sign in with another account',
  anotherAccountHow: (service: string) =>
    `If that leads you straight back here, sign out of ${service} first.`,
  noAdminYet:
    'There is no admin yet. If you run this Unlisted, make the first one with the code from its log.',
  enterCode: 'Enter the code',

  noAccess: 'You do not have access',
  noAccessText: 'Your sign-in worked, but this account may not use Unlisted. Ask your admin.',

  // The password once more, to connect an account or to disconnect it
  passwordHere: 'Your password for Unlisted',
  passwordHereHint: 'The one for your account here, not the one of the sign-in service.',
  connect: 'Connect',
  connectAndSignIn: 'Connect and sign in',
  connecting: 'Connecting...',
  notIt: 'This is not the password of the account',
  notItText: 'Check it. Capital letters count. If you do not know it, ask your admin.',
  hasAnother: (service: string) => `You have another account here with ${service}`,
  hasAnotherText: (service: string) =>
    `Nothing was changed. Sign in with ${service} to get into that one. An account there goes with one account here.`,
  hasSomebody: (service: string) =>
    `The account is connected with somebody else at ${service} already`,
  hasSomebodyText:
    'Nothing was changed. Whoever can sign in to it can disconnect it under “Your account”. Otherwise, ask your admin and give them the code.',
  notLetIn: (service: string) => `You may not use Unlisted with this account at ${service}`,
  notLetInText: 'Nothing was changed. Ask your admin.',
  losesRight: 'You would not be an admin any more',
  losesRightText: (service: string) =>
    `At ${service}, you are not in the group for admins. If you connect this account, it is no admin from then on. Everything else stays as it is.`,
  connectWithoutRight: 'Connect, and be no admin',

  // The first admin
  firstStart: 'Making an admin',
  steps: ['The code', 'Your account', 'The check'],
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
  passwordHint: 'You need it each time you sign in with your email address.',
  passwordBelow: 'At least 12 characters. A few random words work well.',
  show: 'Show the password',
  make: 'Make my account',
  making: 'Making it...',
  backToCode: 'Back to the code',
  secondAccount: 'This will be a second account',
  secondAccountText:
    'An account from the sign-in service has this address already. It stays as it is, and only the service leads into it. The new one is an admin and begins empty, without the people and requests of the other one.',
  secondAccountWhen: 'If you can sign in with the service, you do not need it.',
  makeSecond: 'Make a second account',

  // One's own account
  account: 'Your account',
  signedInAs: (name: string, email: string) => `You are signed in as ${name}, ${email}.`,
  howYouSignIn: 'How you sign in',
  howYouSignInWhat: 'how you sign in',
  withPassword: 'You sign in with your email address and a password.',
  withBoth: (service: string) =>
    `You sign in with ${service}, or with your email address and a password.`,
  withService: (service: string) => `You sign in with ${service}.`,
  withServiceOnly: (service: string) =>
    `You sign in with ${service}. Your password is changed there, and not here.`,
  accountAt: (service: string) => `Your account at ${service}`,
  notConnected: (service: string) =>
    `It is not connected with this one. If you connect it, you can sign in with ${service} as well. Your password and everything in your account stay as they are.`,
  connectWith: (name: string | undefined) =>
    name === undefined ? 'Connect with the sign-in service' : `Connect with ${name}`,
  againToConnect:
    'Nothing was connected. Try again. If this happens each time, allow cookies for this address in the settings of your browser.',
  nothingConnected: 'Nothing was connected',
  notAnewToConnect: (service: string) =>
    [
      `${upper(service)} let you through without a new sign-in`,
      `So Unlisted cannot tell whether it is you there, and nothing was connected. Wait a minute and try again. If it happens again, sign out of ${service} first.`,
    ] as const,
  useAnother: 'Use another account there',
  isThisYou: (service: string) =>
    `If that is you, enter your password for Unlisted. After that, you can sign in with ${service} as well.`,
  otherAddress: 'The address may be another one than here.',
  nowConnected: (service: string) =>
    `Your account is connected. From now on, you can sign in with ${service} as well.`,
  connectedWith: (email: string) => `It is connected, as ${email}.`,
  onlyWay: (service: string) =>
    `It cannot be disconnected, because ${service} is the only way to sign in to this account.`,
  onlyWayText: 'Nothing was changed.',
  chooseFirst: 'Choose a password first.',
  disconnectFrom: (name: string | undefined) =>
    name === undefined ? 'Disconnect from the sign-in service' : `Disconnect from ${name}`,
  disconnect: 'Disconnect',
  disconnecting: 'Disconnecting...',
  disconnectText: (service: string) =>
    `If you disconnect it, you sign in only with your email address and your password. Everything in your account stays as it is. Wherever you signed in with ${service}, you are signed out, but not here.`,
  cancel: 'Cancel',
  nowDisconnected: (service: string) =>
    `Your account is not connected with ${service} any more. You sign in with your password.`,

  // The password of one's own account
  ownPassword: 'Your password',
  changePasswordText: 'You need the one that you have now.',
  changeYourPassword: 'Change your password',
  changeText:
    'After that, you are signed out everywhere else. In this browser, you stay signed in.',
  oldPassword: 'The password that you have now',
  oldPasswordHint: 'It shows that it is you, and not somebody who found this page open.',
  noOldPassword: 'Enter the password that you have now.',
  newPassword: 'The new password',
  newPasswordHint: 'You use it from now on, in every browser.',
  noNewPassword: 'Enter a new password.',
  showBoth: 'Show both passwords',
  changeIt: 'Change the password',
  changing: 'Changing it...',
  passwordChanged: 'Your password is changed. You are signed out everywhere else.',
  noPasswordToChange: 'This account has no password',
  noPasswordToChangeText: 'Nothing was changed. You sign in with the sign-in service.',
  offNothingChanged: 'Nothing was changed. Ask your admin how to sign in here.',

  // The first one, for an account that the sign-in service made
  noneYet: (service: string) =>
    `Your account has none. With one, you can also sign in with your email address, for example when ${service} does not work.`,
  signInForIt: (service: string) =>
    `For that, sign in at ${service} once more. It shows that it is you, and not somebody who found this page open.`,
  choose: 'Choose a password',
  chooseNow: (service: string) =>
    `You have just signed in at ${service}, so you can choose one within the next minutes. After that, you are signed out everywhere else. In this browser, you stay signed in.`,
  firstPassword: 'New password for Unlisted',
  firstPasswordHint: (service: string) =>
    `You use it with your email address. Take another one than at ${service}.`,
  savePassword: 'Save the password',
  savingPassword: 'Saving it...',
  passwordSaved: 'Your password is saved. You are signed out everywhere else.',
  noneSaved: 'No password was saved',
  outOfDate: 'No password was saved. This page was out of date, and is up to date now.',
  againToChoose:
    'Nothing was changed. Try again. If this happens each time, allow cookies for this address in the settings of your browser.',
  hasYourAddress: 'Another account signs in with your address',
  hasYourAddressText: 'Nothing was changed. Ask your admin and give them the code.',
  /** What happened at the service, and what to do. */
  notChosen: {
    'time-unknown': (service: string) => [
      `${upper(service)} does not say when you signed in`,
      'So Unlisted cannot tell that it was just now, and nothing was changed. Ask your admin and give them the code.',
    ],
    'not-anew': (service: string) => [
      `${upper(service)} let you through without a new sign-in`,
      `An open browser is not enough for a password, so nothing was changed. Wait a minute and try again. If it happens again, sign out of ${service} first.`,
    ],
    'another-person': (service: string) => [
      `Somebody else signed in at ${service}`,
      'Nothing was changed. Try again, and sign in there as the one who belongs to this account.',
    ],
  } satisfies Record<string, (service: string) => readonly [string, string]>,

  signOut: 'Sign out',
  signingOut: 'Signing out...',
  notOut: 'You are not signed out yet',
  toStart: 'Go to the start page',
} as const;
