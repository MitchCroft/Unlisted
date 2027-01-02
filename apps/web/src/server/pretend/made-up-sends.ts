import type { NamedLetter, RefusedLetter, SendingEnded } from '@unlisted/core';
import { nameOf } from './world.js';

type Ends = (letters: readonly RefusedLetter[]) => Partial<SendingEnded>;

const names = (letters: readonly RefusedLetter[]): readonly NamedLetter[] => letters.map(nameOf);

/** Nothing went, for this reason. */
export const stoppedBy =
  (
    why: NonNullable<SendingEnded['stopped']>['why'],
    problemCode?: NonNullable<SendingEnded['stopped']>['problemCode'],
  ): Ends =>
  (letters) => ({
    setAside: [],
    stillWait: names(letters),
    stopped: { why, problemCode, letter: undefined },
  });

/** Ways in which a send can end. In the address of `pretend-app.html`, `ends` names one. */
export const ENDS = {
  /** One was not delivered, and one was not taken. */
  partly: (letters) => ({
    went: names(letters.filter((_, at) => at !== 5 && at !== 8)),
    notDelivered: names(letters.slice(5, 6)),
    refused: letters.slice(8, 9),
    stillWait: [],
  }),
  /** The line was cut at the seventh. */
  stopped: (letters) => ({
    went: names(letters.slice(0, 6)),
    open: names(letters.slice(6, 7)).map((letter) => ({ ...letter, said: 'nothing' })),
    stillWait: names(letters.slice(7)),
    stopped: {
      why: 'server-unreachable',
      problemCode: 'MAILBOX-03',
      letter: names(letters.slice(6, 7))[0],
    },
    mayHaveGone: 'one',
  }),
  /** Unlisted was stopped, and only of the first two it is known that they went. */
  'cut-off': (letters) => ({
    ...stoppedBy('cut-off', 'APP-01')(letters),
    went: names(letters.slice(0, 2)),
    open: names(letters.slice(2)).map((letter) => ({ ...letter, said: 'nothing' })),
    stillWait: [],
    mayHaveGone: 'any',
  }),
  /** The same, and it is known of none. */
  'cut-off-at-once': (letters) => ({
    ...stoppedBy('cut-off', 'APP-01')(letters),
    open: names(letters).map((letter) => ({ ...letter, said: 'nothing' })),
    stillWait: [],
    mayHaveGone: 'any',
  }),
  password: stoppedBy('wrong-password', 'MAILBOX-02'),
  sender: stoppedBy('sender-refused', 'MAILBOX-06'),
  /** The mail server refused the first companies that it was asked about. */
  addresses: (letters) => ({
    ...stoppedBy('addresses-refused', 'MAILBOX-07')(letters),
    refusedWhenAsked: letters.slice(0, 5),
    stillWait: names(letters.slice(5)),
  }),
  /** It refused four, and took the fifth. So the send began, and ended at the first one. */
  'some-addresses': (letters) => ({
    ...stoppedBy('addresses-refused', 'MAILBOX-07')(letters),
    notDelivered: names(letters.slice(0, 1)),
    doubtful: names(letters.slice(0, 1)),
    refusedWhenAsked: letters.slice(1, 4),
    stillWait: names(letters.slice(4)),
  }),
  unsure: stoppedBy('sender-not-checked', 'MAILBOX-09'),
} as const satisfies Readonly<Record<string, Ends>>;
