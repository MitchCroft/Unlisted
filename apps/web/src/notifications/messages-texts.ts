import type { EventKind } from '@unlisted/core';

/** What the message centre says, in one place so that it can be translated. */
export const texts = {
  title: 'Messages',
  lead: 'What happened. What you have to do stays on the overview until it is done, whether or not you read the message.',
  what: 'your messages',
  chosen: 'The message that is open',
  which: 'Which messages',
  all: 'All',
  unread: 'Unread',
  isUnread: 'Unread',
  none: 'No messages yet',
  noneText: 'When something happens with a request, it comes here.',
  noneUnread: 'You have read every message.',
  markAll: 'Mark all as read',
  older: 'Show older',
  loadingOlder: 'older messages',
  noOlder: 'Unlisted could not load older messages',
  noOlderText: 'The list may have changed in the meantime.',
  fromNewest: 'Start from the newest',
  damaged: (count: number) =>
    count === 1 ? '1 message cannot be read' : `${String(count)} messages cannot be read`,
  damagedText: 'All others are here. Whoever runs Unlisted finds more in its log.',
  outside: 'Get messages outside Unlisted too',

  chooseOne: 'Choose a message',
  chooseOneText: 'It opens here.',
  oneWhat: 'this message',
  gone: 'This message is not here',
  goneText:
    'It may be about somebody who is not shared with you any more, or it was for another account.',
  unreadable: 'This message cannot be read',
  unreadableText: 'No other message is affected. Whoever runs Unlisted finds more in its log.',
  nobodyKnown: 'Somebody whose details cannot be read',
  about: (name: string, when: string) => `About ${name}, ${when}`,
  companies: 'Companies',
  showAll: (count: number) => `Show all ${String(count)}`,
  toDo: 'To do',
  nothingToDo: 'Nothing to do now',
  more: (count: number) => (count === 1 ? 'and 1 more' : `and ${String(count)} more`),
  unnamed: (count: number) =>
    count === 1
      ? '1 more company cannot be named at the moment.'
      : `${String(count)} more companies cannot be named at the moment.`,
  markUnread: 'Mark as unread',
  isUnreadAgain: 'This message is unread again.',
  reading: 'Reading a message finishes nothing.',

  /** The button below a message, by where it leads. */
  goTo: {
    letters: 'Check and send',
    sent: 'See the sent letters',
    mailbox: 'Go to the mailbox',
    overview: 'Go to the overview',
    hold: 'See what is on hold',
  },
  /** What a kind means beyond its first sentence, where somebody may wonder. */
  says: {
    request_overdue: 'Unlisted writes a reminder. It goes only after you have checked it.',
    final_notice_due: 'What you can do next stands with the company.',
    credentials_failed:
      'The mail server refused the password. No letter goes out and no answer is read until the mailbox is connected again.',
    reply_received:
      'Unlisted has noted the answer. What a company says there is not checked by anybody.',
    work_on_hold:
      'The folder is not as Unlisted left it, so nothing is done for this person until an admin has decided. Only admins get this message.',
  } satisfies Partial<Record<EventKind, string>> as Partial<Record<EventKind, string>>,
} as const;
