import type { ReplyTexts } from '@unlisted/core';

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

  // What becomes of the texts
  question: 'The text of each reply',
  way: {
    'read-by-the-app': {
      label: 'Unlisted reads them',
      small: () => 'You find each text here, beside your letter.',
    },
    pasted: {
      label: 'I add them myself',
      small: (mailbox: string) =>
        `Unlisted shows only that a reply came. You read it in ${mailbox}.`,
    },
    nothing: {
      label: 'No text is kept',
      small: (mailbox: string) =>
        `Unlisted shows only that a reply came. You read it in ${mailbox}.`,
    },
  } satisfies Record<
    ReplyTexts,
    { readonly label: string; readonly small: (mailbox: string) => string }
  >,
  /** Without a mailbox nothing tells Unlisted that a reply came. */
  smallByHand: (mailbox: string) => `You read the replies in ${mailbox}.`,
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
  takeOutText:
    'This cannot be undone. The mails in the mailbox stay, and so does what Unlisted knows about each request.',
  moreNow: 'There are more now than a moment ago.',
  yesTakeOut: (count: number) => (count === 1 ? 'Take it out' : 'Take them out'),
} as const;
