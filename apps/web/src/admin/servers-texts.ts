import type { AllowedServerAnswer } from '@unlisted/core';

type Use = AllowedServerAnswer['use'];

const mailboxes = (count: number): string =>
  count === 0
    ? 'No mailbox uses it'
    : count === 1
      ? '1 mailbox uses it'
      : `${String(count)} mailboxes use it`;

/** What the page "Servers" says, in one place so that it can be translated. */
export const texts = {
  title: 'Servers',
  what: 'the servers',

  allowed: 'Allowed mail servers in your own network',
  allowedText:
    'Unlisted refuses a mail server in a private network, and a mail program on this machine, until you allow it here. Gmail and other public ones need nothing at their usual ports.',
  none: 'None is allowed.',
  uses: { sending: 'Sending', reading: 'Reading' } satisfies Record<Use, string>,
  portAndUse: ({ port, use }: Pick<AllowedServerAnswer, 'port' | 'use'>): string =>
    `${texts.uses[use]}, port ${String(port)}`,
  mailboxes,

  unreadable: 'A server that cannot be read',
  unreadableText: 'It allows nothing. Take it back, and allow the server again.',
  takeBack: 'Take back',
  keep: 'Keep it',
  /** Only read out, because every row has the same button. */
  takeBackWhich: ({ host, port, use }: Omit<AllowedServerAnswer, 'number' | 'mailboxes'>): string =>
    `${host}, ${texts.portAndUse({ port, use })}`,
  takeBackUnreadable: 'what cannot be read',

  another: 'Allow a server',
  anotherText:
    'Everybody with an account here can then use it for a mailbox. Sending and reading usually have two different ports, so add both.',
  name: 'Name of the server',
  nameHint:
    'Exactly as it is entered for the mailbox, or its IP address. Each name and each address counts on its own.',
  hostExample: 'mail.example.org',
  port: 'Port',
  portHint: 'Usually 465 or 587 for sending, and 993 for reading.',
  use: 'What it is used for',
  useHint: 'Allow a server twice if letters are sent and replies are read there.',
  choose: 'Choose…',
  useOptions: { sending: 'Sending letters', reading: 'Reading replies' } satisfies Record<
    Use,
    string
  >,
  chooseUse: 'Choose what it is used for.',
  allow: 'Allow this server',
  isAllowed: ({ host, port, use }: Omit<AllowedServerAnswer, 'number' | 'mailboxes'>): string =>
    `${host} is allowed for ${use}, at port ${String(port)}.`,

  question: (host: string) => `Take back ${host}?`,
  questionUnreadable: 'Take back what cannot be read?',
  /** A job needs both servers of a mailbox, so both stop, whichever one this is. */
  then: (count: number): string =>
    count === 0
      ? `${mailboxes(0)}, so nothing stops.`
      : `${mailboxes(count)}. Unlisted then sends nothing from there and reads no replies there, until you allow the server again or another one is entered for the mailbox.`,
  /** For a usual port. The page cannot know where a name leads. */
  onTheInternet:
    'But if this server is on the internet, its mailboxes go on as before, because it needs no permission at this port.',
  workNow: 'Work that is on at this moment may still reach it.',
  nothingStops: 'It allows nothing, so nothing stops.',
  changed: 'This number has just changed',
  changedText: 'So nothing was taken back yet.',
  isTakenBack: (host: string) => `${host} is not on the list any more.`,
  unreadableIsGone: 'What could not be read is gone.',
  wasGone: 'Somebody had taken it back already.',
} as const;
