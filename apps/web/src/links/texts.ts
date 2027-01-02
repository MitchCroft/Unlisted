/** What the page of a link says. */
export const texts = {
  theInvitation: 'the invitation',
  invited: 'You are invited to Unlisted',
  invitedText:
    'Whoever looks after this Unlisted has invited you. It is a program that helps you to get your data away from companies that collect and sell it.',
  how: 'How it works',
  howPoints: [
    'Unlisted writes to these companies in your name, and asks them to delete what they have about you.',
    'You decide what goes out. It sends nothing before you have looked at it and said yes.',
    'You see who has answered, and what there is to do next.',
  ],
  yourAccount: 'Make your account',
  yourAccountText:
    'After that, you sign in with this email address and your password. Nobody else knows the password, also not whoever invited you.',
  emailHint:
    'The invitation is for this address, so it cannot be changed here. You sign in with it.',
  noPassword: 'Choose a password.',
  make: 'Make my account',
  making: 'Making it...',

  // Somebody is signed in
  signedInAs: (name: string, email: string) => `You are signed in as ${name}, ${email}`,
  signedInText: (email: string) =>
    `With this page you make a second account, for ${email}. After that, you are signed in with the new one in this browser, and signed out of the one of now. Nothing in that one changes.`,
  signedInNotYou:
    'If the invitation is for somebody else, let them open the link on their own device.',
  backToApp: 'Go back to Unlisted',
  toSignIn: 'Go to sign in',
  toStart: 'Go to the start page',

  // The account is there, and the browser is not signed in with it
  made: 'Your account is made',
  madeText: (email: string) => `Sign in with ${email} and the password that you have just chosen.`,
  madeOther: (name: string) => `${name} is still signed in here. Sign out first.`,

  // When nothing can be done with the link
  over: 'This link does not work, or not any more',
  overText:
    'Each link works once, and only for some days. It also ends when a newer one is made for you. Nothing was changed.',
  overAsk: 'Ask whoever gave it to you for a new one, and open it with everything behind the #.',
  overMade: 'If you have made your account with it already, sign in.',
  again: 'Open the link once more',
  againText:
    'This page was loaded again, and the address does not have the whole link any more. That is on purpose, so that nobody else finds it in this browser.',
  againHow: 'Open it from the message that you got. It still works if you have not used it.',
  hasAccount: 'There is an account with this address already',
  hasAccountText: (email: string) =>
    `Nothing was changed. If ${email} is your address, sign in. If you do not know how, ask whoever gave you the link.`,
  off: 'Signing in with a password is switched off',
  offText:
    'Nobody has a password here now, so this link does nothing. Ask whoever gave it to you how to get in.',
  tryAgain: 'Try again',
} as const;
