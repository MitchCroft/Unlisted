import type { IsoTime } from '@unlisted/core';
import { clock, dayInWords, daysBetween, howLong } from '../time/dates.js';
import { endInWords } from './link-to-pass-on-texts.js';

/** What an admin reads about invitations, in one place so that it can be translated. */
export const texts = {
  title: 'Invite somebody',
  what: 'the invitations',
  all: 'All accounts',
  lead: 'You get a link, and pass it on yourself. Whoever opens it makes an account of their own, with their own password.',

  // The form
  email: 'Email address',
  emailHint: 'Of whoever you invite. They sign in with it, and cannot change it with the link.',
  noEmail: 'Enter the email address of whoever you invite.',
  hasAccount: 'There is an account with this address already. You find it in the list of accounts.',
  make: 'Make a link',
  making: 'Making it...',

  // The link, which is shown only once
  whoeverHasIt:
    'Whoever has it can make the account, so give it only to the one it is for. You can withdraw it until it is used.',
  noAdmin:
    'The new account is no admin, and begins empty. Its owner does not see the people of others, and you do not see theirs.',
  earlierEnds: 'An earlier link for this address does not work any more.',
  lost: 'If it is in the list below, make a new one: nobody can look up the link of that one.',

  // The list
  list: 'Invitations',
  none: 'Nobody is invited at the moment.',
  listText:
    'Who was invited and has no account yet. One that ran out goes off the list by itself after a week.',
  listNew: 'For a new link, enter the address once more.',
  ends: (time: IsoTime, now: Date) => {
    const days = daysBetween(now, time);
    if (days > 1) return `${howLong(days)} left, until ${endInWords(time, now)}`;
    return `Ends ${days === 1 ? 'tomorrow' : 'today'}, ${clock(time)}`;
  },
  ranOut: (time: IsoTime, now: Date) => {
    const day = dayInWords(time, now);
    return `Ran out ${/^\d/.test(day) ? 'on ' : ''}${day}`;
  },
  doesNotWork: 'Does not work any more',
  unreadable: 'A link that cannot be read',
  unreadableText: 'It works for nobody, and may have been for something else than an invitation.',
  withdraw: 'Withdraw',
  withdrawWhich: (email: string) => `the invitation for ${email}`,
  remove: 'Remove',
  removeWhich: (which: string) => `${which} from the list`,
  unreadableOne: 'a link that cannot be read',

  // The question
  question: (email: string) => `Withdraw the invitation for ${email}?`,
  points: [
    'The link stops working at once.',
    'Unlisted does not tell the one who was invited. Whoever opens the link reads that it does not work, and that they can ask for a new one.',
    'You can invite them again at any time.',
  ],
  cancel: 'Cancel',

  // What came of it
  isWithdrawn: (email: string) => `The invitation for ${email} is withdrawn.`,
  isRemoved: 'It is not in the list any more.',
  wasGone: (email: string) => `The invitation for ${email} was gone already`,
  wasGoneText:
    'Either somebody has used it, or another admin has withdrawn it. To know which, look whether there is an account with this address in the list of accounts.',

  off: 'Signing in with a password is switched off',
  offText:
    'So there are no invitations, and the links that are out do not work. Whoever the sign-in service lets in gets an account by themselves, if it is set up like that.',
} as const;
