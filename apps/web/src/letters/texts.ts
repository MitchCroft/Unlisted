import type { LetterAction, Reason, WaitingLetterAnswer } from '@unlisted/core';

export type LetterKind = WaitingLetterAnswer['kind'];

type Known<R extends Reason> = R;
/**
 * No press about letters is refused for these, or the page asks something in place of saying why. The type
 * check names every other reason that has no sentence in `refused`, also one that is new.
 */
type NotSaid = Known<
  // Answers that somebody pastes
  | 'which-request'
  | 'still-waits'
  | 'same-answer'
  | 'has-text'
  | 'text-changed'
  | 'texts-off'
  // They have a sentence with the time, or a question for each letter.
  | 'wait'
  | 'may-arrive-twice'
  // Signing in
  | 'wrong-login'
  | 'passwords-off'
  | 'no-password'
  | 'wrong-code'
  | 'nothing-to-set-up'
  | 'no-service'
  | 'service-not-ready'
  | 'page-out-of-date'
  // Messages outside the app
  | 'too-many-channels'
  // Connecting an account with the sign-in service
  | 'wrong-password'
  | 'nothing-to-connect'
  | 'person-has-account'
  | 'account-has-service'
  | 'not-let-in'
  | 'loses-admin-right'
  | 'will-be-second-account'
  | 'no-other-way'
  // Choosing a first password
  | 'has-password'
  | 'not-connected'
  | 'sign-in-again'
  | 'address-taken'
  // People, their details and settings
  | 'changed-since'
  | 'already-added'
  | 'confirm-place'
  | 'confirm-more-companies'
  | 'wording-changed'
  | 'confirm-delete-replies'
  | 'mail-provider-unsupported'
  | 'mail-server-unusable'
  | 'set-up-not-finished'
  // The page "On hold" of the admins
  | 'work-not-over'
  // The page "Accounts" of the admins
  | 'last-admin'
  | 'service-decides'
  // Invitations, and the page of a link
  | 'link-over'
  | 'address-has-account'
  | 'account-not-active'
  | 'own-account'
  // The page "Servers" of the admins
  | 'confirm-take-back'
>;

const letters = (count: number) => (count === 1 ? '1 letter' : `${String(count)} letters`);
const forms = (count: number) => (count === 1 ? '1 form' : `${String(count)} forms`);

/** What the pages with letters share, and what those say that are not about sending from here. */
export const texts = {
  letters,
  companies: (count: number) => (count === 1 ? '1 company' : `${String(count)} companies`),

  kind: {
    answer: {
      one: 'Answer',
      many: 'Answers',
      within: (company: string) => `the answer to ${company}`,
      count: (count: number) => (count === 1 ? '1 answer' : `${String(count)} answers`),
      does: 'Replies to something they asked for. You see their words above each answer.',
    },
    reminder: {
      one: 'Reminder',
      many: 'Reminders',
      within: (company: string) => `the reminder to ${company}`,
      count: (count: number) => (count === 1 ? '1 reminder' : `${String(count)} reminders`),
      does: 'Says that their time has passed without an answer, and asks again.',
    },
    'final-notice': {
      one: 'Final notice',
      many: 'Final notices',
      within: (company: string) => `the final notice to ${company}`,
      count: (count: number) => (count === 1 ? '1 final notice' : `${String(count)} final notices`),
      does: 'Asks a last time, before you can complain.',
    },
    other: {
      one: 'Other letter',
      many: 'Other letters',
      within: (company: string) => `the letter to ${company}`,
      count: (count: number) => (count === 1 ? '1 other letter' : `${String(count)} other letters`),
      does: 'Read it to see what it says.',
    },
    'first-letter': {
      one: 'First letter',
      many: 'First letters',
      within: (company: string) => `the first letter to ${company}`,
      count: (count: number) => (count === 1 ? '1 first letter' : `${String(count)} first letters`),
      does: 'Asks them to delete the details they hold, stop selling them, and say where they got them.',
    },
  } satisfies Record<LetterKind, KindText>,
  /** At the end of a row: what the letter is, and what became of it. */
  kindAnd: (kind: string, state: string) =>
    `${kind}, ${state.charAt(0).toLowerCase()}${state.slice(1)}`,
  letterTo: (kind: string, company: string) => `${kind} to ${company}`,

  // One letter
  mark: 'Mark what it says about you',
  markOther: 'Mark what it says about the person',
  to: 'To',
  from: 'From',
  sentAt: 'Sent',
  countedAt: 'Counted as sent',
  subject: 'Subject',
  law: 'Law',
  lawHint: 'The law that this letter quotes. It follows from where you live.',
  lawHintOther: 'The law that this letter quotes. It follows from where the person lives.',

  // Sending one from the own mailbox
  byHandTab: 'Letters that you send yourself',
  byHandTitle: (count: number) => `${letters(count)} to send yourself`,
  byHandNone: 'No letter to send yourself',
  byHandNoneLead: 'Letters that Unlisted does not send come here.',
  byHandLead: 'They go from your own mail. Nothing counts as sent until you say so.',
  byHandLeftOut:
    'A letter to a company that somebody has left out a short while ago can still be in this list.',
  notChecked: 'Address not checked yet',
  cannotSend: 'Unlisted cannot send these',
  cannotSendHint:
    'Nobody has checked these addresses yet. Look at the company first, then send it yourself.',
  canSend: 'Unlisted can send these, or you can',
  canSendHint: (hasToPass: boolean) =>
    `They go when somebody sends them under “Check and send”.${hasToPass ? ' First the mailbox has to pass its test.' : ''} If you send one yourself, say so, or it goes twice.`,
  toCheck: 'Check and send',
  toTheLetters: 'Letters to send yourself',
  chosen: 'The letter',
  chooseOne: 'Choose a letter',
  chooseOneText: 'Its text and the steps to send it are shown here.',
  gone: 'This letter is not here any more',
  goneText: 'It may have gone, or somebody has taken it out.',
  goneSentText: 'It is not in the list of what went.',
  look: 'Look at the company',
  lookText:
    'Nobody has checked this address yet, so Unlisted does not write to it. Search for the company first and see whether the address is theirs.',
  sendIt: 'Send the letter from your own mail',
  open: 'Open in my mail program',
  orCopy: 'Or copy it piece by piece:',
  address: 'Address',
  letter: 'Letter',
  sayIt: 'Say when it went',
  sayItText: 'Until then it counts as not sent.',
  iSentIt: 'I sent it',
  noting: 'Noting it',
  noted: (company: string) => `Letter to ${company} sent by you`,
  notNoted: 'It is not noted yet that you sent it',
  notNotedChanged:
    'The letter says something else now. If you sent the one from before, press “I sent it” once more.',
  notNotedOther: 'Unlisted could not note it. Try again in a moment.',
  notKnownNoted: 'Unlisted does not know whether it is noted. If you press again, it counts once.',
  didAnswer: (day: string) =>
    `This company did answer, on ${day}. Read the answer, and check whether the reminder is still right.`,
  readAnswer: 'Read the answer',
  wentBefore: (when: string) =>
    `The same text went to this company on ${when}. If it goes again, they can get it twice.`,
  wentBeforeNoDay:
    'The same text went to this company before. If it goes again, they can get it twice.',

  /** The same of one that only counts as sent. */
  countedBefore: (when: string) =>
    `The same text counts as sent to this company since ${when}. Nobody knows whether it went. If it goes now, they may get it twice.`,
  countedBeforeNoDay:
    'The same text counts as sent to this company already. Nobody knows whether it went. If it goes now, they may get it twice.',

  // Something went to this company before, and this goes to their new address
  goesAgainTitle: 'This letter goes again, to a new address',
  goesAgain: (company: string, day: string, address: string) =>
    `The request went to ${company} on ${day}. They have a new address since, and this letter goes there: ${address}.`,
  goesAgainCounted: (company: string, day: string, address: string) =>
    `The request to ${company} counts as sent since ${day}, and nobody knows whether it went. They have a new address since, and this letter goes there: ${address}.`,
  goesAgainAlways:
    'It cannot be set aside. When you send letters, this one goes too. If it must not go, send no letters for now.',

  // Somebody decided about it, that did not get done, and so it still waits
  didNotWork: {
    'set-aside': {
      end: 'Not set aside',
      title: 'It was not set aside',
      text: () =>
        'Somebody wanted to set this letter aside, and that did not work. So it still waits.',
    },
    'mark-sent': {
      end: 'Not noted as sent',
      title: 'It is not noted that this letter went',
      text: (company) =>
        `Somebody said that they sent this letter themselves, and that could not be noted. So it still waits. If it goes once more, ${company} can get it twice.`,
    },
  } satisfies Record<LetterAction, DidNotWorkText>,
  doNotSend: 'Do not send it if it should not go. “Check and send” can set it aside.',
  onlyLook: 'You can look at everything, and change nothing.',

  // Why the server did not do it
  refused: {
    'only-the-owner': 'Only whoever added this person can do that.',
    'letters-on-their-way': 'Letters are on their way right now. Try again when they have gone.',
    'open-question':
      'Somebody has to say first whether an earlier letter went. “Check and send” asks about it.',
    'still-telling':
      'Unlisted is still noting what became of a letter. Wait a moment, then try again.',
    'mailbox-not-ready':
      'The mailbox has not passed its test as it is saved now, or it needs another password.',
    'no-consent':
      'The letters are waiting for your OK. It may have been taken back since this page was opened.',
    'look-failed':
      'The last look for replies has not got to its end, so a company may have answered. Set the reminders aside, and the other letters can go.',
    'another-look':
      'Unlisted has looked for replies again since, or is doing so now. So that does not count for it. What you see now is up to date.',
    'nothing-to-send': 'Every letter is set aside, so there is nothing to send.',
    unreadable:
      'Some of what is stored for these letters cannot be read. Ask your admin if it stays like this.',
    'letters-changed':
      'Something changed since this page was opened. What you see now is up to date.',
    'folder-unreadable':
      'The folder of this person cannot be read right now, so nobody knows which letters went for certain. Nothing was noted. Try again when it can be read.',
  } satisfies Record<Exclude<Reason, NotSaid>, string>,
  wait: (time: string) => `These were too many tries for now. Try again in ${time}.`,

  // The letters that went
  sentTab: 'Sent letters',
  /** `counted`: those of which nobody knows whether they went. They are not in `count`. */
  sentTitle: (count: number, counted: number) =>
    counted === 0
      ? `${letters(count)} sent`
      : count === 0
        ? `${letters(counted)} counted as sent`
        : `${letters(count)} sent, ${String(counted)} counted as sent`,
  counted: 'Counted as sent. Nobody knows whether it went.',
  countedEnd: (kind: string) => `${kind}, counted as sent`,
  sentSmall: (count: number) =>
    count === 0
      ? 'Newest first.'
      : `And ${forms(count)} that ${count === 1 ? 'was' : 'were'} filled in. Newest first.`,
  noneSent: 'No letter has gone yet',
  noneSentLead: 'Each letter stands here from the moment it goes, with its day and its full text.',
  sentWhat: 'the sent letters',
  find: 'Find a company',
  found: (count: number) => `${String(count)} found`,
  noneFound: 'No company here has that name.',
  showAll: (count: number) => `Show all ${String(count)}`,
  today: 'Today',
  noDay: 'No date',
  form: 'Form',
  formOf: (company: string) => `Form of ${company}`,
  formSent: (day: string) => `Their form was filled in on ${day}. It was not sent by email.`,
  formSentNoDay: 'Their form was filled in. It was not sent by email.',
  formText: 'The text for it',
  noFormText: 'The text is not kept any more.',
  notByTheApp:
    'Unlisted did not send this one. Somebody sent it from their own mail, or it went before Unlisted was there. So the address is not known here.',
  noText: 'The text is not here any more.',
  allWith: 'All with this company',
  damagedSent: (count: number) =>
    count === 1
      ? '1 more letter went and cannot be shown'
      : `${String(count)} more letters went and cannot be shown`,
  damagedSentText: 'What is stored of it is damaged. Ask your admin.',
  what: 'the letters',
} as const;

export interface DidNotWorkText {
  /** At the end of its row. */
  readonly end: string;
  readonly title: string;
  readonly text: (company: string) => string;
}

export interface KindText {
  readonly one: string;
  readonly many: string;
  /** Within a sentence. */
  readonly within: (company: string) => string;
  readonly count: (count: number) => string;
  /** What letters of this kind do. */
  readonly does: string;
}
