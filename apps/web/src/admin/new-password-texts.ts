import type { IsoTime } from '@unlisted/core';
import { texts as auditTexts } from '../audit/texts.js';
import { endInWords } from './link-to-pass-on-texts.js';

/** What an admin reads about a link with which somebody chooses a new password. */
export const texts = {
  title: 'New password',
  text: (name: string) =>
    `If ${name} does not know the password any more, give them a link. With it, they choose a new one.`,
  make: 'Make a link for a new password',
  makeNew: 'Make a new link',
  open: (endsAt: IsoTime, now: Date) =>
    `A link is open until ${endInWords(endsAt, now)}. It ends as soon as it is used, and when the password is changed in another way.`,
  none: (name: string) =>
    `${name} has no password here, so there is nothing to replace. They sign in with the sign-in service.`,
  own: {
    before: 'To change your own password, you need the old one. That is under ',
    link: 'Your account',
    after: '.',
    unknown:
      'If you do not know it, another admin can give you a link for a new one. If you are the only admin, a command on the computer that runs Unlisted does that. The installation guide has it.',
  },
  inRow: 'link for a new password',

  // Before one is made
  question: (name: string) => `Make a link for a new password of ${name}?`,
  risk: 'Whoever has this link gets into the account',
  riskText: (name: string, isAdmin: boolean) =>
    `They choose the password, and are in there with everything in it: the people, their letters and the replies.${
      isAdmin ? ` ${name} is an admin, so whoever has it is one too.` : ''
    } Give it only to ${name}.`,
  points: (name: string, isOpen: boolean) => [
    'It works once, for 24 hours. You can withdraw it until it is used.',
    `Until then, the password of now works. After that, only the new one does, and ${name} is signed out everywhere.`,
    `The audit trail records that you made it. ${name} reads under “${auditTexts.ownTitle}” that an admin did.`,
    ...(isOpen ? ['The link that is open now stops working.'] : []),
  ],
  yes: 'Make the link',
  cancel: 'Cancel',

  // The link, which is shown only once
  whoeverHasIt: (name: string) =>
    `Whoever has it gets into the account, so give it only to ${name}. You can withdraw it until it is used.`,
  earlierEnds: 'An earlier link for this account does not work any more.',
  lost: 'If a link is open now, make a new one: nobody can look up the link of that one.',
  notMade: 'No link was made',
  notMadeText: 'Something about this account has changed in the meantime. This page shows it now.',

  // Withdrawing it
  withdraw: 'Withdraw the link',
  withdrawQuestion: (name: string) => `Withdraw the link for ${name}?`,
  withdrawPoints: (name: string) => [
    'The link stops working at once. The password of now stays.',
    `Unlisted does not tell ${name}. Whoever opens the link reads that it does not work, and that they can ask for a new one.`,
  ],
  yesWithdraw: 'Withdraw',
  isWithdrawn: (name: string) => `The link for ${name} is withdrawn.`,
  wasGone: (name: string) => `The link for ${name} was gone already`,
  wasGoneText:
    'Either somebody has used it, or it ended in another way, such as with a newer link. If it was used, the password is a new one now.',
} as const;
