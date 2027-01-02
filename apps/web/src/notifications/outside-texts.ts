import type { DeliveryProblemAnswer, EventKind } from '@unlisted/core';

const minutes = (seconds: number): string => {
  const count = Math.ceil(seconds / 60);
  return count <= 1 ? 'in a minute' : `in ${String(count)} minutes`;
};

/** What the page about messages outside the app says, in one place so that it can be translated. */
export const texts = {
  title: 'Messages outside Unlisted',
  link: 'Get messages outside Unlisted',
  account: 'Your account',
  what: 'where your messages go',
  lead: 'Unlisted can also send messages to your phone or computer with ntfy, a free app for messages. Everything is in Unlisted as well, so nothing is lost if one does not arrive.',

  leaves: 'What leaves Unlisted',
  leavesPoints: [
    'One short sentence, such as “A company needs something from you.”, sometimes with a number, and a link to the message here. Its title is “Unlisted”. It has no names, no addresses, and nothing of a letter or an answer.',
    'Whoever runs the ntfy server can read it, and so can everybody who knows the topic. So treat the topic like a password.',
    'What was sent stays on that server and on your phone for as long as they keep it. Unlisted cannot take it back, also not when somebody stops sharing their requests with you.',
  ],

  channels: 'Where your messages go',
  none: 'Nowhere but Unlisted so far.',
  noServer: 'ntfy, at an address that cannot be read',
  damaged: (count: number) =>
    count === 1
      ? '1 more cannot be read, and nothing goes there'
      : `${String(count)} more cannot be read, and nothing goes there`,
  damagedText: 'Add it again. Whoever runs Unlisted finds more in its log.',
  isOn: 'Send messages there',
  isOnText: 'Nothing goes there while this is off.',
  failed: 'The last message did not arrive',
  failedAt: (when: string) => `It was sent ${when}.`,
  /** Ends the name of a button, for somebody who hears it without what is around it. */
  of: (server: string) => `to ${server}`,

  which: (chosen: number, all: number) => `What goes there: ${String(chosen)} of ${String(all)}`,
  needsYou: 'What needs you',
  news: 'News, with nothing to do',
  kinds: {
    action_needed: 'A company needs something from you',
    reminder_ready: 'A reminder is ready to check',
    request_overdue: 'A company did not answer in time',
    final_notice_due: 'A company refused twice',
    credentials_failed: 'The mailbox needs attention',
    job_failed: 'Unlisted could not finish its work',
    work_on_hold: 'The work for somebody is on hold',
    letters_ready: 'Letters are ready to check',
    reply_received: 'A reply came, and it needs nothing from you',
    batch_sent: 'Your letters have gone',
  } satisfies Partial<Record<EventKind, string>>,

  test: 'Send a test message',
  testing:
    'Sending a test message. If it does not arrive, you will see that after ten seconds. Until then, you cannot change anything here.',
  changedSince:
    'This was changed while the test message was on its way. Send another one to see whether it arrives.',
  arrived: 'The ntfy server took the test message. It should be on your phone or computer now.',
  arrivedHint:
    'If it is not there, check in the ntfy app that you have subscribed to this topic on this server.',
  wait: (seconds: number) =>
    `There were too many test messages. You can send the next one ${minutes(seconds)}.`,
  change: 'Change',
  remove: 'Remove',
  removeQuestion: (server: string) => `Stop sending messages to ${server}?`,
  removeText:
    'Unlisted forgets the topic and the token. To send messages there again, you enter both again. What was sent before stays on the server.',
  keep: 'Keep it',
  removed: (server: string) => `Nothing goes to ${server} any more.`,
  wasGone: 'It was gone already.',

  add: 'Send messages to ntfy',
  addText:
    'Install the ntfy app on your phone, or open your ntfy server in a browser. Then enter here which server and which topic the messages go to.',
  most: (most: number) =>
    `You have ${String(most)} already, and no more can be added. Remove one first.`,
  changeTitle: (server: string) => `Change ${server}`,
  changeText:
    'Enter the topic again, and the token if there is one. Unlisted does not show them, and never takes them along to another address.',
  server: 'Server',
  serverHint:
    'The address of your ntfy server, as in the address bar of a browser. Whoever runs that server can read the messages.',
  serverExample: 'https://ntfy.example.org',
  topic: 'Topic',
  topicHint:
    'The name under which the messages arrive. On many servers, everybody who knows it can read along, so nobody should be able to guess it.',
  topicBelow: 'Leave it empty, and Unlisted makes up one that nobody can guess.',
  topicAgainBelow: 'The one before is not shown, because it is a secret.',
  token: 'Access token',
  tokenHint: 'You can make one in the settings of your account on the ntfy server.',
  tokenBelow: 'Only if the server asks for one.',
  withPassword: 'Use a username and a password instead',
  username: 'Username',
  usernameHint: 'The one of your account on the ntfy server, in place of a token.',
  password: 'Password',
  passwordHint: 'It is kept encrypted, and never shown again.',
  addIt: 'Add',
  saveIt: 'Save',
  cancel: 'Cancel',
  added: 'Added. Send a test message to see whether it arrives.',
  changed: 'Changed. Send a test message to see whether it arrives.',

  copy: 'Copy the topic now',
  copyText:
    'Unlisted made up this topic and shows it only this once. Copy it into the ntfy app: add a subscription there, enter the topic, and choose your server if it is not the one of the app.',
  copyLost: 'If you lose it, enter another one with “Change”.',
  copied: 'I have copied it',

  /** What is wrong, and what to do. Nobody here learns more than these words: the log says the rest. */
  problems: {
    'not-reached': [
      'Unlisted could not reach the server. Check that the address is right and that the server is on.',
      'If the server is in your home network, whoever runs Unlisted has to allow it first: they write its address into the setting OUTBOUND_ALLOW, such as OUTBOUND_ALLOW=https://ntfy.home.example, and start Unlisted again.',
    ],
    'no-answer': ['The server did not answer within ten seconds. Try again later.'],
    'sign-in-refused': [
      'The server wants a token or a password, or the one you entered may not write to this topic. Press “Change” and enter it again.',
    ],
    refused: ['The server did not take the message. It may have had too many. Try again later.'],
    settings: [
      'This is not the address that the server wants. Open it in a browser, and copy the address that stands there then. Press “Change” to enter it.',
    ],
    secret: [
      'The topic and the token cannot be read any more. Press “Change” and enter them again.',
    ],
    other: [
      'Something answered that does not look like an ntfy server. Check the address. Whoever runs Unlisted finds more in its log.',
    ],
  } satisfies Record<DeliveryProblemAnswer, readonly string[]>,
} as const;
