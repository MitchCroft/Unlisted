import type {
  AuditAction,
  DetailsOf,
  MeaningWord,
  ShownAccount,
  ShownDetails,
  ShownRequest,
} from '@unlisted/core';
import { time } from '../replies/texts.js';
import { capital } from '../time/dates.js';

/*
 * Here and not in `texts.ts`, because the names of two actions have a word that no page says. A test looks at
 * the sentences as they are shown.
 */

const numbers = new Intl.NumberFormat('en-GB');
export const count = (many: number, one: string, more = `${one}s`): string =>
  `${numbers.format(many)} ${many === 1 ? one : more}`;

/** Whoever did it, at the start of a sentence. */
function whoDid(by: ShownAccount | undefined, nobodyKnown = 'Somebody'): string {
  if (by === undefined) return nobodyKnown;
  if (by.is === 'you') return 'You';
  return by.is === 'deleted' ? 'Somebody whose account is gone' : (by.name ?? nobodyKnown);
}
const whom = ({ is, name }: ShownAccount): string => {
  if (is === 'you') return 'you';
  return is === 'deleted' ? 'somebody whose account is gone' : (name ?? 'somebody');
};
const OWN = 'your account';
const whose = ({ is }: ShownAccount): string => {
  if (is === 'you') return OWN;
  return is === 'deleted' ? 'an account that is gone' : 'the account of somebody else';
};
const MEANING: Readonly<Record<MeaningWord, string>> = {
  deleted: 'they say they have removed it',
  nothing: 'they say they have nothing',
  details: 'they want an ID or more details',
  refused: 'they refuse',
  'not-sure': 'not sure',
};
const toCompany = ({ company }: ShownRequest): string =>
  company === undefined ? '' : ` to ${company}`;

/**
 * Something that was done to an account: by its owner, by an admin, or by nobody whom the entry names, such as
 * the sign-in service.
 */
function changed(
  { account }: { readonly account: ShownAccount },
  by: ShownAccount | undefined,
  did: (account: string) => string,
  happened: (account: string) => string,
): string {
  if (by === undefined) return `${capital(happened(whose(account)))}.`;
  return `${by.is === 'you' ? 'You' : 'An admin'} ${did(whose(account))}.`;
}

/** The time of the line is that of the first try (`triedAt`). Nothing for a single one. */
const howOften = (times: number, minutes: number): string => {
  if (times === 1) return '';
  const after = minutes > 1 ? `${numbers.format(minutes)} minutes` : 'minute';
  return ` ${count(times, 'time')} in the ${after} after this time`;
};
const refused = (what: string, often: string, why: string): string =>
  `${what} was refused${often}: ${why}.`;
/** Where somebody was signed in already, no sign-in was refused. */
const typed = (what: string, often: string): string =>
  `Somebody typed a wrong ${what}${often === '' ? '' : `,${often}`}.`;

const REFUSED_TO_ACCOUNT: Readonly<
  Record<DetailsOf<'login-refused-to-account'>['why'], (signingIn: string, often: string) => string>
> = {
  'wrong-password': (what, often) => refused(what, often, 'the password was wrong'),
  'wrong-old-password': (_, often) => typed('old password under “Change your password”', often),
  'wrong-password-to-connect': (_, often) =>
    typed('password to connect or disconnect the sign-in service', often),
  // Also when the password was changed in the same moment.
  'account-not-active': (what, often) =>
    refused(what, often, 'the account was switched off, or its password had just been changed'),
  'no-access': (what, often) =>
    refused(what, often, 'the sign-in service gives no access to Unlisted'),
  'groups-missing': (what, often) =>
    refused(what, often, 'the sign-in service did not say in which groups you are'),
  'was-disconnected': (what, often) =>
    refused(what, often, 'the sign-in service was disconnected from the account'),
};
/** Nobody gets to see these: a name that no account has is nobody's. */
const WHY_NOBODY: Readonly<Record<DetailsOf<'login-refused'>['why'], string>> = {
  'unknown-address': 'no account has the address',
  'too-many-tries': 'there were too many tries',
  'no-access': 'the sign-in service gives no access to Unlisted',
  'groups-missing': 'the sign-in service did not say the groups',
  'address-has-account': 'another account has the address',
  'no-account': 'there is no account',
  'address-not-confirmed': 'the sign-in service does not vouch for the address',
  'domain-not-allowed': 'the domain of the address is not allowed',
  'address-unusable': 'the address cannot be used',
  'subject-unusable': 'the sign-in service did not say who it was',
};

/** A link that works once and is for an account. */
const LINK_OF: Readonly<
  Record<DetailsOf<'link-withdrawn-from-account'>['purpose'], (its: string) => string>
> = {
  'new-password': (its) => `a link for a new password of ${its}`,
  'first-password': (its) => `a link for a first password of ${its}`,
  'other-service': (its) => `a link that connects ${its} with another sign-in service`,
  'changed-address': (its) => `a link that confirms a new email address of ${its}`,
  unknown: (its) => `a link for ${its} that Unlisted could not read`,
};
const LINK_FOR: Readonly<Record<DetailsOf<'link-withdrawn'>['purpose'], string>> = {
  invitation: 'an invitation for a new account',
  'sign-up': 'a link that confirms the email address of a new account',
  unknown: 'a link that Unlisted could not read',
};
const HOW_IT_WENT: Readonly<Record<DetailsOf<'link-made-for-account'>['how'], string>> = {
  'by-hand': 'to be passed on by hand',
  'by-mail': 'which went out by email',
  'by-command': 'with the command on the computer that runs Unlisted',
};
/** Nobody is named when somebody only typed an address, or used the command. */
const whoOfLink = (by: ShownAccount | undefined, other = 'An admin'): string => {
  if (by === undefined) return 'Somebody';
  return by.is === 'you' ? 'You' : other;
};

/** Of letters of which nobody knew whether they went. */
const SAID_OF: Readonly<
  Record<DetailsOf<'letters-in-doubt-answered'>['said'], (they: string) => string>
> = {
  went: (they) => `said that ${they} went`,
  'did-not-go': (they) => `said that ${they} did not go`,
  'cannot-tell': () => 'could not tell either',
  'send-again': (they) => `asked Unlisted to send ${they === 'it' ? 'it' : 'them'} again`,
  'count-as-sent': (they) => `said that ${they} should count as sent`,
  'close-anyway': () => 'closed the question all the same',
};
const WHAT_IS_THERE: Readonly<Record<DetailsOf<'used-what-is-there'>['problem'], string>> = {
  lost: 'The record in the folder was gone',
  older: 'An older copy was in the folder',
  other: 'The folder was not as Unlisted left it',
  'cut-off': 'The last work was cut off',
  unknown: 'Nobody could tell whether the folder was the newest one',
  damaged: 'The record in the folder could not be read',
};
const REPLY_TEXTS: Readonly<Record<DetailsOf<'reply-storing-switched'>['texts'], string>> = {
  'read-by-the-app': 'chose that Unlisted keeps the texts of the replies that it reads',
  pasted: 'chose that Unlisted keeps only the texts of replies that somebody pastes',
  nothing: 'chose that Unlisted keeps no texts of replies',
};

/**
 * One or two sentences for each action. A new action in `AUDIT_ACTIONS`, or a new word in its details, does not
 * compile until it has one.
 */
export const SENTENCES: {
  readonly [Action in AuditAction]: (
    details: ShownDetails<Action>,
    by: ShownAccount | undefined,
  ) => string;
} = {
  // The app knows that somebody got in, and not that it was the owner of the account.
  login: () => 'Somebody signed in to your account.',
  'login-with-password': () => 'Somebody signed in to your account with its password.',
  'login-with-service': () => 'Somebody signed in to your account through the sign-in service.',
  'login-refused': ({ why, times, minutes }) =>
    refused('Signing in', howOften(times, minutes), WHY_NOBODY[why]),
  'login-refused-to-account': ({ account, why, times, minutes }) =>
    REFUSED_TO_ACCOUNT[why](`Signing in to ${whose(account)}`, howOften(times, minutes)),

  'account-added': ({ account, role }, by) => {
    const as = role === 'admin' ? 'as an admin' : 'as a user';
    return changed(
      { account },
      by,
      (its) => `added ${its} ${as}`,
      (its) => `${its} was added ${as}`,
    );
  },
  'account-disabled': (details, by) =>
    changed(
      details,
      by,
      (its) => `switched ${its} off`,
      (its) => `${its} was switched off`,
    ),
  'account-enabled': (details, by) =>
    changed(
      details,
      by,
      (its) => `switched ${its} on again`,
      (its) => `${its} was switched on again`,
    ),
  'password-changed': (details, by) =>
    changed(
      details,
      by,
      (its) => (its === OWN ? 'changed your password' : `changed the password of ${its}`),
      (its) => (its === OWN ? 'your password was changed' : `the password of ${its} was changed`),
    ),
  'first-password-chosen': (details, by) =>
    changed(
      details,
      by,
      (its) => `chose a first password for ${its}`,
      (its) => `${its} got its first password`,
    ),
  'address-changed': (details, by) =>
    changed(
      details,
      by,
      (its) => `changed the email address of ${its}`,
      (its) => `the email address of ${its} was changed by the sign-in service`,
    ),
  'admin-right-given': (details, by) =>
    changed(
      details,
      by,
      (its) => `made ${its} an admin`,
      (its) => `the sign-in service made ${its} an admin`,
    ),
  'admin-right-taken': (details, by) =>
    changed(
      details,
      by,
      (its) => `took the right of an admin from ${its}`,
      (its) => `the sign-in service took the right of an admin from ${its}`,
    ),
  'service-connected': (details, by) =>
    changed(
      details,
      by,
      (its) => `connected ${its} with the sign-in service`,
      (its) => `${its} was connected with the sign-in service`,
    ),
  'service-disconnected': (details, by) =>
    changed(
      details,
      by,
      (its) => `disconnected ${its} from the sign-in service`,
      (its) => `${its} was disconnected from the sign-in service`,
    ),

  'link-made': ({ purpose, how }, by) =>
    `${whoOfLink(by)} made ${LINK_FOR[purpose]}, ${HOW_IT_WENT[how]}.`,
  'link-made-for-account': ({ account, purpose, how }, by) => {
    // Only the owner of an account makes one of these.
    const who = whoOfLink(by, purpose === 'changed-address' ? 'The owner' : undefined);
    return `${who} made ${LINK_OF[purpose](whose(account))}, ${HOW_IT_WENT[how]}.`;
  },
  'link-withdrawn': ({ purpose }, by) => `${whoOfLink(by)} withdrew ${LINK_FOR[purpose]}.`,
  'link-withdrawn-from-account': ({ account, purpose }, by) =>
    `${whoOfLink(by)} withdrew ${LINK_OF[purpose](whose(account))}.`,
  // Whoever had the link, and nobody knows who that was.
  'link-used': ({ account, purpose }) => {
    const its = whose(account);
    if (purpose === 'invitation') return `Somebody used an invitation, and ${its} was added.`;
    if (purpose === 'sign-up') return `Somebody signed up with a link, and ${its} was added.`;
    return `Somebody used ${LINK_OF[purpose](its)}.`;
  },

  'mailbox-connected': (_, by) => `${whoDid(by)} connected a mailbox.`,
  'mailbox-changed': (_, by) => `${whoDid(by)} changed how the mailbox is connected.`,
  'mailbox-removed': (_, by) => `${whoDid(by)} disconnected the mailbox.`,
  'sending-by-hand-switched': ({ on }, by) =>
    on
      ? `${whoDid(by)} chose to send every letter by hand, without a mailbox.`
      : `${whoDid(by)} no longer wants to send every letter by hand.`,
  'channel-added': (_, by) => `${whoDid(by)} added a place outside Unlisted where messages go.`,
  'channel-changed': (_, by) => `${whoDid(by)} changed a place outside Unlisted where messages go.`,
  'channel-switched': ({ on }, by) =>
    `${whoDid(by)} switched ${on ? 'on' : 'off'} the messages to a place outside Unlisted.`,
  'channel-removed': (_, by) =>
    `${whoDid(by)} removed a place outside Unlisted where messages went.`,
  'person-added': (_, by) => `${whoDid(by)} began the set-up.`,
  'profile-changed': (_, by) => `${whoDid(by)} changed the details.`,
  'consent-given': (_, by) => `${whoDid(by)} gave the agreement that letters may go out.`,
  'consent-taken-back': (_, by) => `${whoDid(by)} took the agreement back.`,
  'more-companies-agreed': ({ startingSet, workContacts, companies }, by) => {
    const which = startingSet === 'all' ? 'all companies' : 'only people-search companies';
    const more = count(companies, 'more company', 'more companies');
    return `${whoDid(by)} agreed to write to ${more}. That makes it ${which}, ${workContacts ? 'with' : 'without'} those for work contacts.`;
  },
  'companies-back-to-fewest': (_, by) =>
    `${whoDid(by)} changed the place, so Unlisted went back to the fewest companies.`,
  'batch-approved': ({ letters }, by) => `${whoDid(by)} approved ${count(letters, 'letter')}.`,
  'letters-in-doubt-answered': ({ said, letters }, by) => {
    const they = letters === 1 ? 'it' : 'they';
    return `Nobody knew whether ${count(letters, 'letter')} went. ${whoDid(by)} ${SAID_OF[said](they)}.`;
  },
  'used-what-is-there': ({ problem }, by) =>
    `${WHAT_IS_THERE[problem]}. ${whoDid(by, 'An admin')} let the work go on with what was there.`,
  'mail-server-allowed': ({ server }, by) =>
    `${whoDid(by, 'An admin')} allowed mail server ${String(server)} on a private network.`,
  'mail-server-taken-back': ({ server, mailboxes }, by) =>
    `${whoDid(by, 'An admin')} took back that mail server ${String(server)} is allowed. ${count(mailboxes, 'mailbox', 'mailboxes')} used it.`,
  'practice-mode-on': (_, by) =>
    `${whoDid(by, 'An admin')} switched practice mode on. Everybody was signed out.`,
  'practice-mode-off': (_, by) =>
    `${whoDid(by, 'An admin')} switched practice mode off. Everybody was signed out.`,
  'letter-skipped': ({ request }, by) => `${whoDid(by)} set a letter${toCompany(request)} aside.`,
  'answer-meaning-said': ({ request: { company }, before, now }, by) => {
    const answer = company === undefined ? 'an answer' : `an answer of ${company}`;
    const said = `${whoDid(by)} said what ${answer} means: ${MEANING[now]}.`;
    return before === 'nobody-said' ? said : `${said} Before, it was: ${MEANING[before]}.`;
  },
  'reminder-wanted-again': ({ request }, by) =>
    `${whoDid(by)} said that a reminder${toCompany(request)} may go again.`,
  'reply-storing-switched': ({ texts: kept, deleted }, by) =>
    `${whoDid(by)} ${REPLY_TEXTS[kept]}.${deleted === 0 ? '' : ` ${count(deleted, 'text')} went with that.`}`,
  'reply-texts-time-chosen': ({ keep, days, texts: older }, by) => {
    const chose = `${whoDid(by)} chose to keep the texts of replies`;
    if (keep === 'until-deleted') return `${chose} without a limit.`;
    const were = older === 1 ? 'was' : 'were';
    const some = older === 0 ? '' : ` ${count(older, 'text')} ${were} older than that.`;
    return `${chose} for ${time(days)}.${some}`;
  },
  'autopilot-switched': ({ on }, by) => `${whoDid(by)} switched autopilot ${on ? 'on' : 'off'}.`,
  'sharing-granted': ({ account }, by) => `${whoDid(by)} gave ${whom(account)} access.`,
  'sharing-revoked': ({ account }, by) =>
    `${whoDid(by)} took the access away from ${whom(account)}.`,
  'person-exported': (_, by) => `${whoDid(by)} downloaded a copy of everything.`,
  'person-deleted': (_, by) => `${whoDid(by)} removed this person and everything about them.`,
};
