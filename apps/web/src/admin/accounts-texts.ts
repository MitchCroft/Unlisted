import type { AccountAnswer } from '@unlisted/core';
import { texts as passwordTexts } from './new-password-texts.js';

type Ways = AccountAnswer['signsInWith'];
/** The group that says who is an admin, as people read it. Undefined when none does. */
type ByGroup = string | undefined;

/** What an admin reads about the accounts, in one place so that it can be translated. */
export const texts = {
  title: 'Accounts',
  what: 'the accounts',
  lead: 'Everybody who has an account here. You do not see whom others look after, and no letters or replies of theirs.',
  all: 'All accounts',
  invite: 'Invite somebody',
  theService: (name: string | undefined) => name ?? 'the sign-in service',

  // At the end of a row, with commas between
  ends: {
    admin: 'Admin',
    you: 'you',
    off: 'switched off',
    cannot: 'cannot sign in',
    link: passwordTexts.inRow,
  },

  noSuch: 'There is no such account',
  noSuchText: 'Maybe the address is not complete. All accounts are in the list.',

  email: 'Email address',
  kind: 'Kind of account',
  kinds: { admin: 'Admin', user: 'User' },
  signsInWith: 'Signs in with',
  ways: (ways: Ways, service: string) =>
    ways
      .map(
        (way) =>
          ({
            password: 'a password',
            service,
            'another-service': 'another sign-in service than the one of now',
          })[way],
      )
      .join(' or ')
      .replace(/^(a|the) /, (word) => upper(word)) || 'Nothing',
  state: 'State',
  states: {
    off: 'Switched off',
    can: 'Can sign in',
    cannot: (ways: Ways) => `Cannot sign in, because ${whyNot(ways)}`,
  },

  // The right of an admin
  admin: 'Admin',
  adminText:
    'Admins see all accounts, switch them on and off, make others admins, and look after the settings of Unlisted. They do not see the letters or replies of others. But with a link for a new password, they could get into an account, and its owner would notice.',
  make: (name: string) => `Make ${name} an admin`,
  take: 'Take the admin right back',
  giveUp: 'Give up your admin right',
  onFirst: 'Switch the account on first.',
  group: (group: string, service: string) => `the group ${group} at ${service}`,
  last: (isYou: boolean, byGroup: ByGroup) =>
    `${isYou ? 'You are' : 'This is'} the last admin who can sign in. ${anotherFirst(byGroup)}, or nobody could look after Unlisted.`,
  serviceDecides: (group: string, service: string) =>
    `This is decided at ${service}, and not here: whoever is in its group ${group} is an admin. Unlisted looks at it each time somebody signs in there, and also while they use Unlisted, usually every 15 minutes.`,

  // Switching off and on
  off: 'Switch off',
  offText: (name: string, isYou: boolean) =>
    isYou
      ? 'You would be signed out at once, and only another admin could let you in again. Nothing in your account is deleted.'
      : `${name} is then signed out at once and cannot sign in. Nothing in the account is deleted.`,
  offButton: 'Switch this account off',
  lastStaysOn: (isYou: boolean, byGroup: ByGroup) =>
    `${isYou ? 'You are' : 'This is'} the last admin who can sign in, so this account stays on. ${anotherFirst(byGroup)}.`,
  on: 'Switch on',
  onText: (name: string) =>
    `Until then, ${name} cannot sign in, and Unlisted starts nothing in the name of this account.`,
  onButton: 'Switch this account on',

  // The questions
  cancel: 'Cancel',
  offQuestion: (name: string, isYou: boolean) =>
    isYou ? 'Switch off your own account?' : `Switch off the account of ${name}?`,
  offPoints: (name: string, { isYou, isAdmin }: { isYou: boolean; isAdmin: boolean }) => [
    isYou
      ? 'You are signed out at once, in every browser, and cannot sign in any more.'
      : `${name} is signed out at once, in every browser, and cannot sign in any more.`,
    'Nothing is deleted. The people in this account stay, with their requests and consents.',
    'Unlisted starts nothing in the name of this account any more: it sends no letters, looks for no replies and sends no messages. Work that has begun goes on to its end, but of the letters, only those still go that are being sent right now.',
    'It can be switched on again. What was stopped until then does not begin again by itself.',
    ...(isAdmin ? [`${isYou ? 'You are' : `${name} is`} an admin again then.`] : []),
  ],
  offYou: 'You cannot switch it on again yourself',
  offYouText: 'Only another admin can.',
  yesOff: 'Switch off',
  onQuestion: (name: string) => `Switch the account of ${name} on again?`,
  onPoints: (
    name: string,
    its: { readonly isAdmin: boolean; readonly ways: Ways; readonly canSignInThen: boolean },
  ) => [
    its.canSignInThen
      ? `${name} can sign in again, in the same way as before.`
      : `${name} still cannot sign in, because ${whyNot(its.ways)}.`,
    'Everything in the account is as it was.',
    'What was stopped does not begin again by itself. Somebody has to start it again.',
    ...(its.isAdmin
      ? [`${name} is an admin again. If that is not what you want, take the right back first.`]
      : []),
  ],
  /** The group at the service decides, so nobody takes it back here. */
  onAdminOfService: (name: string, group: string, service: string) =>
    `${name} is an admin again. At the next sign-in with ${service}, its group ${group} decides.`,
  yesOn: 'Switch on',
  makeQuestion: (name: string) => `Make ${name} an admin?`,
  makePoints: (name: string, byGroup: ByGroup) => [
    byGroup === undefined
      ? `It counts at once. ${name} then sees all accounts, and can switch them off or take the admin right from them, also from you.`
      : `It counts at once. ${name} then sees all accounts, and can switch them off, also yours. ${name} can also take the admin right from others, unless ${byGroup} decides about it.`,
    `${name} can change what counts for everybody, such as the allowed mail servers.`,
    `${name} can also make a link for a new password, for you too. Whoever has one gets into that account, and its owner notices.`,
    `${name} still sees no letters and no replies of others. Like every admin, ${name} sees the name of somebody whose work is on hold.`,
  ],
  yesMake: 'Make an admin',
  takeQuestion: (name: string) => `Take the admin right from ${name}?`,
  takePoints: (name: string) => [
    `It counts at once, also while ${name} is signed in.`,
    `${name} keeps the account and everything in it.`,
    'Every admin can give the right back later.',
  ],
  yesTake: 'Take it back',
  giveUpQuestion: 'Give up your admin right?',
  giveUpPoints: [
    'It counts at once. You do not see the accounts and the other pages for admins any more.',
    'You keep your account and everything in it.',
  ],
  giveUpYou: 'You cannot give it back to yourself',
  giveUpYouText: 'Only another admin can.',
  yesGiveUp: 'Give it up',

  // What came of it
  isOff: (name: string) => `The account of ${name} is switched off.`,
  isOn: (name: string) => `The account of ${name} is switched on.`,
  isAdmin: (name: string) => `${name} is an admin now.`,
  isNoAdmin: (name: string) => `${name} is no admin any more.`,
  nowLast: 'Nothing was changed',
  nowLastText: 'In the meantime, this has become the last admin who can sign in.',
  nowService: 'Nothing was changed',
  nowServiceText: 'The sign-in service decides who is an admin.',
  noAdmin: 'You are no admin any more',
  noAdminText:
    'Your account and everything in it is as before. If you need the right again, ask another admin.',
  toStart: 'Start',
} as const;

const upper = (words: string): string => words.replace(/^./, (first) => first.toUpperCase());

/** Somebody who signs in with the service cannot be made an admin here while the group decides. */
const anotherFirst = (byGroup: ByGroup): string =>
  byGroup === undefined
    ? 'Make somebody else an admin first'
    : `Somebody else has to become an admin first, here or in ${byGroup}`;

/** For an active account that has no way in, as the app is set up now. */
function whyNot(ways: Ways): string {
  const reasons = [
    ...(ways.includes('password') ? ['signing in with a password is off here'] : []),
    ...(ways.includes('another-service')
      ? ['the sign-in service of this account is not set here any more']
      : []),
  ];
  return reasons.join(', and ') || 'it has neither a password nor a sign-in service';
}
