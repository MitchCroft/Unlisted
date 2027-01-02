import type { KeptFor, ReplyTexts } from '@unlisted/core';

/** The times that can be chosen beside 12 months and "until I delete them", in days. */
export const OTHER_TIMES: readonly number[] = [30, 91, 182, 730, 1825];
const TIMES: Readonly<Record<number, string>> = {
  30: '30 days',
  91: '3 months',
  182: '6 months',
  365: '12 months',
  730: '2 years',
  1825: '5 years',
};
/** How long texts are kept, as everybody reads it. */
export const time = (days: number): string => TIMES[days] ?? `${String(days)} days`;

const itOrThem = (count: number): string => (count === 1 ? 'it' : 'them');
/** Nothing takes a text out of a backup, so no question may say that it is gone for good. */
const inBackup = (count: number): string =>
  `A backup from before still has ${itOrThem(count)}, and whoever restores that backup brings ${itOrThem(count)} back.`;
const WHAT_STAYS_NOW =
  'The mails in the mailbox stay, and so does what Unlisted knows about each request.';

/** What the pages say about looking for replies and about their texts, in one place for a translation. */
export const texts = {
  // Looking for replies
  lastLook: (when: string) => `Last look for replies: ${when}.`,
  didNotWork: 'It did not work.',
  noLook: 'Unlisted has not looked for replies lately.',
  comesNext: 'Unlisted looks for replies as soon as it is done with that.',
  looking: 'Unlisted is looking for replies.',
  lastOne: 'the last look for replies',
  notAsked:
    'Unlisted could not ask just now what the last look for replies brought. It tries again by itself.',
  checkNow: 'Check now',
  failed: 'The last look for replies did not work',
  notStarted: 'Unlisted did not look',
  notKnownStarted: 'Unlisted does not know whether it has begun to look',
  notKnownStartedText:
    'The answer got lost. If it has, this page shows it by itself. If not, press again.',
  again: (time: string) => `You can check again in ${time}.`,
  setUpFirst: 'The set-up is not finished yet.',
  goOnSetUp: 'Go on with the set-up',
  mailboxFirst: 'No mailbox is connected that has passed its test.',
  toMailbox: 'Look at the mailbox',
  onlyOwnerFixes: (name: string) => `Only whoever added ${name} can change that.`,

  // Mail that belongs to no request
  unclear: (count: number) =>
    count === 1 ? '1 mail belongs to no request' : `${String(count)} mails belong to no request`,
  unclearFound: (count: number, when: string) =>
    `The look of ${when} found ${count === 1 ? 'it' : 'them'} in the mailbox.`,
  unclearText: (count: number) =>
    `${count === 1 ? 'It may be an answer' : 'There may be answers among them'} that Unlisted could not place, so it did nothing with ${count === 1 ? 'it' : 'them'}. Look in the mailbox.`,
  noSubject: 'No subject',
  more: (count: number) => `And ${String(count)} more.`,
  subjectsGone: (count: number) =>
    `${count === 1 ? 'Its subject is' : 'Their subjects are'} not here any more.`,
  onlyOwnerSees: (name: string) => `Only whoever added ${name} sees the subjects.`,

  // Reminders after a look that failed
  waits: 'Reminders wait',
  waitsText:
    'The last look for replies did not work, so a company may have answered. The other letters can go if you set the reminders aside.',
  waitsTextHelper: 'The last look for replies did not work, so a company may have answered.',
  lookIsOn: 'Unlisted is looking for replies. Reminders wait until then.',
  notAgain: 'Unlisted could not ask just now how far it is.',
  notAskedWaits:
    'Unlisted could not ask just now whether reminders still wait. It tries again by itself.',
  /** One look is for all companies, so this is too. */
  myself: 'I looked myself, there is no answer (for all reminders)',
  myselfNot: 'It is not noted that you looked',
  myselfNotKnown: 'Unlisted does not know whether it is noted that you looked',
  againOnce: 'The answer got lost. If you press again, it counts once.',
  waitNoMore: 'The reminders do not wait any more.',

  // Somebody has read a reply
  markRead: 'Mark as read',
  looked: (count: number, isOwn: boolean) =>
    `I have looked at ${count === 1 ? 'it' : 'them'} in ${isOwn ? 'my' : 'the'} mailbox`,
  marked: 'Marked as read',
  notMarked: 'It is not marked as read',
  notKnownMarked: 'Unlisted does not know whether it is marked as read',

  // Words that came another way
  cancel: 'Cancel',
  pasteFirst: 'Paste or type what they wrote first.',
  tooLong: 'This is too long. Leave out what is not part of their answer.',
  notText:
    'There is a character in it that is not text. Copy it once more without formatting, or type it.',
  keptNowhere: 'The text stays on this page until it is saved, and nowhere else in the browser.',
  throwAway: 'Throw this text away?',
  throwAwayText: 'It is not saved.',
  yesThrowAway: 'Throw it away',

  // An answer that Unlisted did not find
  addTitle: 'Add an answer',
  addText:
    'For an answer that came by post or by phone, that was in the spam, or that Unlisted did not find.',
  lookFirst:
    'Did it come by email? Look for it first. An answer that is found there and added here counts twice, as if they had written two times.',
  answerLabel: 'What they wrote or said',
  answerBelow:
    'Copy their words as they are. Unlisted decides from them what comes next, and you cannot change that here later.',
  answerSeen: 'Everybody who may see this person can read them.',
  answerNotKept: 'The text itself is not kept, as was chosen for this person.',
  addIt: 'Add this answer',
  adding: 'Adding it',
  noted: 'The answer is noted',
  takenAs: (meaning: string) => `Unlisted takes it to mean: “${meaning}”.`,
  seeTimeline: 'The timeline says what Unlisted takes it to mean.',
  notAdded: 'The answer is not noted',
  notThere: 'The answer is not in the timeline',
  notKnownAdded: 'Unlisted does not know whether it has the answer',
  notKnownAddedText:
    'Look at the timeline of this request. If the answer is not there, add the same text again: it counts once.',
  likelyThere:
    'The answer got lost. A new answer is in the timeline now, and it is most likely this one. If you add the same text again, it counts once.',
  requestGone:
    'This request is not here any more. Its letter was set aside, or the company was taken out. If you still need the text, copy it first.',
  sameAnswer: 'Unlisted has this answer already',
  sameAnswerText: 'It is in the timeline of this request, and counts once.',
  otherRequest: 'This looks like an answer about another request',
  otherRequestText:
    'It names the reference of another request, so nothing is noted here. Copy the text first, and add it there.',
  findCompany: 'Find the company',

  // A letter that waits although they answered
  didYou: 'Did you send exactly this letter yourself?',
  didYouForm: 'Did you send this text through their form yourself?',
  didYouText:
    'They can only answer something that they got, and Unlisted did not send this. If you did, it is noted as sent, together with their answer.',
  didYouAgain:
    'The request went to them before. This letter goes to their new address, and it still waits. Until it has gone, no answer can be added here. If you sent it yourself, it is noted as sent, together with their answer.',
  yesLetter: 'Yes, I sent this letter',
  yesForm: 'Yes, I sent it',
  noneSent: 'No, I did not',
  to: 'To',
  subject: 'Subject',
  waitsUnseen:
    'A letter of this request still waits, and Unlisted cannot show it right now. So it cannot ask whether you sent it. Try again later.',
  nothingNoted: 'Nothing is noted',
  nothingNotedText:
    'Without a letter they had nothing to answer here. It may answer another company, so look for the right one and add it there. Copy the text first.',

  againNotNoted:
    'The letter to their new address still waits, and until it has gone, no answer can be added here. Keep the text, and add it then. An answer that is in the mailbox is found without you.',

  // The text of a reply whose text is not here
  addTheText: 'Add the text',
  textOf: (day: string) => `The text of the reply of ${day}`,
  textLabel: 'The text of the reply',
  textBelow:
    'It is only for the timeline. It changes nothing about the request. Everybody who may see this person can read it.',
  changeTheText: 'Change the text',
  changeTextOf: (day: string) => `Change the text of the reply of ${day}`,
  changeBelow:
    'This changes only the text in the timeline. The request stays as it is, also where Unlisted read the old text to decide what comes next.',
  throwChangeAway: 'Throw your change away?',
  throwChangeAwayText: 'The text that is saved now stays.',
  textChanged:
    'Another text was saved here after you opened this one. If you save again, yours takes its place. This is there now:',
  textChangedUnseen:
    'Another text was saved here after you opened this one, and Unlisted cannot show it right now. Try again later.',
  saveText: 'Save the text',
  textSaved: 'The text is saved',
  textNotSaved: 'The text is not saved',
  textNotKnown: 'Unlisted does not know whether the text is saved',
  textAgain: 'The answer got lost. If you save it again, it is there once.',
  textWhyNot: {
    'has-text': 'The text of this reply is here by now. You see it in the timeline.',
    'texts-off': 'By now no text is kept for this person. Whoever added them chose that.',
    unreadable: 'What is stored of this reply cannot be read. Ask your admin.',
  },

  // What becomes of the texts
  question: 'The text of each reply',
  way: {
    'read-by-the-app': {
      label: 'Unlisted reads them',
      small: () => 'You find each text here, beside your letter.',
      smallByHand: () => '',
    },
    pasted: {
      label: 'I add them myself',
      small: (mailbox: string) =>
        `Unlisted shows that a reply came. You can copy its text here from ${mailbox}.`,
      smallByHand: () => 'You add each answer to its request, and its text stays here.',
    },
    nothing: {
      label: 'No text is kept',
      small: (mailbox: string) =>
        `Unlisted shows only that a reply came. You read it in ${mailbox}.`,
      smallByHand: () =>
        'You can still add an answer, so that Unlisted knows of it. Its text is not kept.',
    },
  } satisfies Record<
    ReplyTexts,
    {
      readonly label: string;
      readonly small: (mailbox: string) => string;
      /** Without a mailbox nothing tells Unlisted that a reply came. */
      readonly smallByHand: () => string;
    }
  >,
  yourMailbox: 'your mailbox',
  theMailbox: 'the mailbox',
  saving: 'Saving',
  saved: 'Saved.',
  notSaved: 'This choice could not be saved',
  notKnown: 'Unlisted does not know whether this choice was saved',
  onlyOwnerChooses: 'Only the owner of these requests can choose that.',
  choiceDamaged: 'What was chosen here cannot be read any more',
  choiceDamagedText: 'No text is kept until the owner of these requests chooses again.',
  takeOut: (count: number) =>
    count === 1
      ? 'Take out the text of 1 reply?'
      : `Take out the texts of ${String(count)} replies?`,
  takeOutText: (count: number) =>
    `You cannot undo this in Unlisted. ${inBackup(count)} ${WHAT_STAYS_NOW}`,
  moreNow: 'There are more now than a moment ago.',
  yesTakeOut: (count: number) => (count === 1 ? 'Take it out' : 'Take them out'),

  // How long they are kept
  timeQuestion: 'How long the texts are kept',
  timeText:
    'Replies can hold personal details. The longer they are kept, the more there is if somebody gets into Unlisted or a backup of it.',
  time,
  forTime: (days: number) => `For ${time(days)}`,
  forOtherTime: 'For another time',
  howLong: 'How long',
  chooseTime: 'Choose a time',
  asBefore: (keptFor: KeptFor) =>
    typeof keptFor !== 'number'
      ? 'Until you choose one, they are kept until you delete them, as before.'
      : `Until you choose one, they are kept for ${time(keptFor)}, as before.`,
  untilIDelete: 'Until I delete them',
  untilIDeleteSmall: 'They go when you choose that no text is kept.',
  whatStays:
    'Your letters to the companies stay, and so does the fact that they answered. Attachments are never kept.',
  timeForHelper: (keptFor: KeptFor) =>
    typeof keptFor !== 'number'
      ? 'The texts are kept until the owner of these requests deletes them.'
      : `The texts are kept for ${time(keptFor)}.`,
  timeDamagedText: 'No text goes until the owner of these requests chooses again.',
  /** `savesAll` only when it is longer than before, and the server has said that no text is older than it. */
  savedTime: (keptFor: KeptFor, savesAll: boolean) =>
    typeof keptFor !== 'number'
      ? 'Saved. All texts that are still there stay until you delete them.'
      : savesAll
        ? `Saved. All texts that are still there are kept for ${time(keptFor)}.`
        : `Saved. Texts are kept for ${time(keptFor)}.`,
  /** With texts that are older than that. `until` is a day, and undefined when nobody knows it. */
  savedWithOlder: (keptFor: number, older: number, until: string | undefined) => {
    const isOne = older === 1;
    const there = isOne ? 'The older one is' : `The ${String(older)} older ones are`;
    const goes = isOne ? 'goes' : 'go';
    return `Saved. Texts are kept for ${time(keptFor)}. ${there} still there${
      until === undefined
        ? `, and ${goes} when Unlisted next looks for old texts.`
        : ` until ${until} at least.`
    }`;
  },
  tooOld: (count: number, days: number) =>
    count === 1
      ? `It is older than ${time(days)}. It goes in 3 days at the earliest, when Unlisted next looks for old texts. Until then you can choose a time that is long enough, and it stays.`
      : `They are older than ${time(days)}. They go in 3 days at the earliest, when Unlisted next looks for old texts. Until then you can choose a time that is long enough, and they stay.`,
  /** When the time is shorter now: some of the texts can go because of that, whatever the answer is. */
  ifYouGoBack: (keptFor: number) =>
    `If you go back, texts are kept for ${time(keptFor)}, as before.`,
  goneText: (count: number) =>
    `Once ${count === 1 ? 'it is' : 'they are'} gone, you cannot bring ${itOrThem(count)} back in Unlisted. ${inBackup(count)} ${WHAT_STAYS_NOW}`,
} as const;
