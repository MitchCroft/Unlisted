/** What the page of a link says. */
export const texts = {
  theLink: 'the link',
  invited: 'You are invited to Unlisted',
  invitedText:
    'Whoever looks after this Unlisted has invited you. Unlisted is a program that helps you to get your data away from companies that collect and sell it.',
  how: 'How it works',
  howPoints: [
    'Unlisted writes to these companies in your name, and asks them to delete what they have about you.',
    'You decide what goes out. It sends nothing before you have looked at it and said yes.',
    'You see who has answered, and what there is to do next.',
  ],
  yourAccountText:
    'After that, you sign in with this email address and your password. Nobody else knows the password, also not whoever invited you.',
  emailHint:
    'The invitation is for this address, so it cannot be changed here. You sign in with it.',
  noPassword: 'Choose a password.',

  // For somebody who has an account
  newPassword: 'Choose a new password',
  newPasswordText: (name: string, email: string) =>
    `This is for the account of ${name}, ${email}. If this is not your account, close this page: nothing was changed.`,
  newPasswordPoints: [
    'The old password stops working as soon as you save the new one.',
    'Every browser and device is signed out of this account. After that, you sign in with the new password.',
    'Everything in the account stays as it is.',
    'Nobody else knows the new password, also not whoever gave you the link.',
  ],
  newPasswordField: 'New password',
  emailStays: 'You sign in with it, as before.',

  save: { invitation: 'Make my account', 'new-password': 'Save the new password' },
  saving: { invitation: 'Making it...', 'new-password': 'Saving it...' },

  // Somebody is signed in
  signedInAs: (name: string, email: string) => `You are signed in as ${name}, ${email}`,
  signedInText: (email: string) =>
    `With this page you make a second account, for ${email}. After that, you are signed in with the new one in this browser, and signed out of the one of now. Nothing in that one changes.`,
  signedInOther: (email: string) =>
    `This page changes the password of ${email}, and nothing in the account that you are signed in with.`,
  signedInNotYou: 'If the link is for somebody else, let them open it on their own device.',
  signedInWithIt: 'You are signed in with this account',
  signedInWithItText:
    'With the new password, you are signed out here too. If you still know the old one, you do not need this link: go back, and change it under “Your account”.',
  backToApp: 'Go back to Unlisted',
  toSignIn: 'Go to sign in',
  toStart: 'Go to the start page',

  // It has worked, and the browser is not signed in with that account
  made: 'Your account is made',
  madeText: (email: string) => `Sign in with ${email} and the password that you have just chosen.`,
  saved: 'Your new password is saved',
  savedText: (email: string) =>
    `Sign in with ${email} and the new password. The old one does not work any more.`,
  stillIn: (name: string) => `${name} is still signed in here. Sign out first.`,

  // When nothing can be done with the link
  over: 'This link does not work, or not any more',
  overText:
    'Each link works once, and only for some hours or days. It also ends when a newer one is made for you. Nothing was changed.',
  overAsk: 'Ask whoever gave it to you for a new one',
  overHow: 'Open that one whole, with everything behind the #.',
  overUsed: 'If you have used it already, sign in.',
  again: 'Open the link once more',
  againText:
    'This page was loaded again, and does not have the whole link any more. Open it from the message that you got. It still works if you have not used it.',
  hasAccount: 'There is an account with this address already',
  hasAccountText: (email: string) =>
    `Nothing was changed. If ${email} is your address, sign in. If you do not know how, ask whoever gave you the link.`,
  off: 'Signing in with a password is switched off',
  offText:
    'Nobody has a password here now, so this link does nothing. Ask whoever gave it to you how to get in.',
  tryAgain: 'Try again',
} as const;
