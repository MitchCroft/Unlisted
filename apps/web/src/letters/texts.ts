import type { WaitingLetterAnswer } from '@unlisted/core';

export type LetterKind = WaitingLetterAnswer['kind'];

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
  letterTo: (kind: string, company: string) => `${kind} to ${company}`,

  // One letter
  mark: 'Mark what it says about you',
  markOther: 'Mark what it says about the person',
  to: 'To',
  from: 'From',
  sentAt: 'Sent',
  subject: 'Subject',
  law: 'Law',
  lawHint: 'The law that this letter quotes. It follows from where you live.',

  // Sending one from the own mailbox
  byHandTab: 'Letters that you send yourself',
  byHandTitle: (count: number) => `${letters(count)} to send yourself`,
  byHandNone: 'No letter to send yourself',
  byHandNoneLead: 'Letters that Unlisted does not send come here.',
  byHandLead: 'They go from your own mail. Nothing counts as sent until you say so.',
  byHandLeftOut:
    'A letter to a company that somebody has left out a short while ago can still be in this list.',
  byHandGroup: 'Only you can send these',
  byHandGroupHint: 'Nobody has checked these addresses yet, so Unlisted does not write to them.',
  others: 'You can send these too',
  othersHint: 'Unlisted can send these. If you send one yourself, say so, or it goes twice.',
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
  wentBefore: (when: string) =>
    `The same text went to the same address on ${when}. If it goes again, they get it twice.`,
  wentBeforeNoDay:
    'The same text went to the same address before. If it goes again, they get it twice.',
  onlyLook: 'You can look at everything, and change nothing.',

  // Why the server did not do it
  refused: {
    'only-the-owner': 'Only whoever added this person can do that.',
    'letters-on-their-way': 'Letters are on their way right now. Try again when they have gone.',
    'open-question':
      'Somebody has to say first whether an earlier letter went. “Check and send” asks about it.',
    'still-telling':
      'Unlisted is still noting that an earlier letter went. Wait a moment, then try again.',
    'mailbox-not-ready':
      'The mailbox has not passed its test as it is saved now, or it needs another password.',
    'no-consent':
      'The letters are waiting for your OK. It may have been taken back since this page was opened.',
    'nothing-to-send': 'Every letter is set aside, so there is nothing to send.',
    unreadable:
      'Some of what is stored for these letters cannot be read. Ask your admin if it stays like this.',
    'letters-changed':
      'Something changed since this page was opened. What you see now is up to date.',
  } as Readonly<Record<string, string>>,
  wait: (time: string) => `These were too many tries for now. Try again in ${time}.`,

  // The letters that went
  sentTab: 'Sent letters',
  sentTitle: (count: number) => `${letters(count)} sent`,
  sentSmall: (count: number) =>
    count === 0 ? 'Newest first.' : `And ${forms(count)} that you sent yourself. Newest first.`,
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
  formSent: (day: string) => `You filled in their form on ${day}. It was not sent by email.`,
  formSentNoDay: 'You filled in their form. It was not sent by email.',
  formText: 'The text for it',
  noFormText: 'The text is not kept any more.',
  notByTheApp:
    'Unlisted did not send this one. You sent it yourself, or it went before Unlisted was there. So the address is not known here.',
  noText: 'The text is not here any more.',
  allWith: 'All with this company',
  damagedSent: (count: number) =>
    count === 1
      ? '1 more letter went and cannot be shown'
      : `${String(count)} more letters went and cannot be shown`,
  damagedSentText: 'What is stored of it is damaged. Ask your admin.',
  what: 'the letters',
} as const;

export interface KindText {
  readonly one: string;
  readonly many: string;
  /** Within a sentence. */
  readonly within: (company: string) => string;
  readonly count: (count: number) => string;
  /** What letters of this kind do. */
  readonly does: string;
}
