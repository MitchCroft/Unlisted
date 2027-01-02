import {
  asAccountId,
  asRequestRef,
  connectionFingerprint,
  consentFingerprint,
  fingerprintOf,
  type AccountId,
  type PersonPermission,
  type PersonRight,
  type WaitingLetter,
} from '@unlisted/core';
import { NodeTextHash } from '../../infrastructure/node-text-hash.js';

/** Who sends the requests of the access matrix, and whom they are about. All data is synthetic. */

/** What an address or a body can name, by the names that it has in the addresses of the app. */
export interface Things {
  readonly personId: string;
  /** The same person, in the address of a route for admins. */
  readonly held: string;
  /** The account that owns the person, in the address of a route for admins. */
  readonly account: string;
  readonly ref: string;
  readonly replyId: string;
  readonly messageId: string;
  readonly channelId: string;
  readonly jobId: string;
  readonly connectionId: string;
  readonly sendId: string;
  /** The entry of the audit trail that is not the oldest one about them. */
  readonly auditId: string;
  /** What a page has shown before somebody approves: the list, one letter, the agreement and the mailbox. */
  readonly listVersion: string;
  readonly letter: string;
  readonly consent: string;
  readonly mailbox: string;
  /** The number of the mail server that an admin allowed, where the mailboxes of all of them are. */
  readonly server: string;
  /** Somebody whom an admin has invited. They have no account yet, so it is nobody's. */
  readonly invitation: string;
  /** The link with which somebody chooses a new password for the account that owns the person. */
  readonly link: string;
}

export const NOW = new Date('2026-12-31T08:00:00Z');

/** Ids that nothing has. */
export const NOTHING: Things = {
  personId: 'ffffffff-0000-4000-8000-000000000001',
  held: 'ffffffff-0000-4000-8000-000000000001',
  account: 'ffffffff-0000-4000-8000-000000000008',
  ref: 'req-ffffffff',
  replyId: 'ffffffff-0000-4000-8000-000000000003',
  messageId: 'ffffffff-0000-4000-8000-000000000004',
  channelId: 'ffffffff-0000-4000-8000-000000000005',
  jobId: 'ffffffff-0000-4000-8000-000000000006',
  connectionId: 'ffffffff-0000-4000-8000-000000000007',
  sendId: 'ffffffff-0000-4000-8000-000000000009',
  auditId: 'ffffffff-0000-4000-8000-000000000002',
  listVersion: 'f'.repeat(32),
  letter: 'f'.repeat(64),
  consent: 'f'.repeat(64),
  mailbox: 'f'.repeat(64),
  server: '999',
  invitation: 'ffffffff-0000-4000-8000-00000000000a',
  link: 'ffffffff-0000-4000-8000-00000000000b',
};

/** What tells that an answer or a row is about somebody: a mark in each of their texts, and their ids. */
export interface Marks {
  /** The person, and all that belongs to them. */
  readonly person: readonly [mark: string, ...ids: string[]];
  /** The account that owns the person. */
  readonly account: readonly [mark: string, ...ids: string[]];
  /** What the account has for itself, and shares with no helper. */
  readonly channel: readonly [mark: string, ...ids: string[]];
  /** Passwords and keys. They go in, and never come out again. */
  readonly secret: readonly [mark: string];
}

/** A person, the account that owns them, and all that is stored about both. */
export interface Household {
  readonly name: string;
  readonly accountId: AccountId;
  readonly things: Things;
  readonly marks: Marks;
}

function household(name: string, digit: string, owner?: AccountId): Household {
  const id = (number: number): string =>
    `${digit.repeat(8)}-0000-4000-8000-00000000000${String(number)}`;
  const text = `mark-of-person-${name}`;
  const [channelId, accountId] = [id(5), owner ?? asAccountId(id(8))];
  const hash = new NodeTextHash();
  const ofPerson = {
    personId: id(1),
    held: id(1),
    ref: `req-${digit.repeat(8)}`,
    replyId: id(3),
    messageId: id(4),
    jobId: id(6),
    connectionId: id(7),
    sendId: id(9),
    auditId: id(2),
    listVersion: digit.repeat(32),
    letter: fingerprintOf(waitingLetterOf(text, `req-${digit.repeat(8)}`), hash),
    consent: consentFingerprint(consentOf(text, accountId), hash),
    mailbox: connectionFingerprint({ id: id(7), settings: mailSettingsOf(text) }, hash) ?? '',
  };
  return {
    name,
    accountId,
    things: {
      ...{ ...ofPerson, account: accountId, channelId, server: '1' },
      invitation: `${digit.repeat(8)}-0000-4000-8000-00000000000a`,
      link: `${digit.repeat(8)}-0000-4000-8000-00000000000b`,
    },
    marks: {
      person: [text, ...Object.values(ofPerson)],
      account: [`mark-of-account-${name}`, accountId],
      channel: [`mark-of-channel-${name}`, channelId],
      secret: [`mark-of-secret-${name}`],
    },
  };
}

/** What is stored of them, and what a page says back about it. */
export const consentOf = (text: string, givenBy: AccountId) =>
  ({ givenBy, givenAt: NOW, givenFor: 'self', wording: text, profileVersion: 1 }) as const;
export const mailSettingsOf = (text: string) =>
  ({
    username: text,
    sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
    reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
  }) as const;
export const waitingLetterOf = (text: string, ref: string): WaitingLetter => ({
  ...{ ref: asRequestRef(ref), kind: 'reminder', followUp: 'reminder', brokerName: text },
  ...{ to: 'privacy@broker.example.org', subject: text, text, byHandOnly: false },
});

/** The requests of the matrix are about her and what is hers. */
export const ANN = household('ann', 'a');
export const BEN = household('ben', 'b');
/** A second person of Ann's, with a second channel. She is shared with nobody, so no helper may see her. */
export const CLEO = household('cleo', 'd', ANN.accountId);
export const HOUSEHOLDS = [ANN, CLEO, BEN];

/** Somebody who sends a request. */
export type Caller = {
  /** For the message of a test that fails. */
  readonly name: string;
  /** Each has an IP address of their own, because the server counts the tries of each. */
  readonly from: string;
} & (
  | { readonly kind: 'nobody' }
  | { readonly kind: 'owner' | 'other' | 'admin'; readonly accountId: AccountId }
  | {
      readonly kind: 'helper';
      readonly accountId: AccountId;
      readonly right: PersonRight;
      readonly permissions: readonly PersonPermission[];
    }
);

/** The next two do not compile when one is missing. So a new permission gets its helpers. */
const RIGHTS = Object.keys({ view: 0, manage: 0 } satisfies Record<
  PersonRight,
  0
>) as PersonRight[];
const PERMISSIONS = Object.keys({
  'take-back-consent': 0,
} satisfies Record<PersonPermission, 0>) as PersonPermission[];

/** Every choice of these, from none to all. */
const choicesOf = <T>(all: readonly T[]): readonly (readonly T[])[] =>
  all.reduce<readonly (readonly T[])[]>(
    (choices, one) => [...choices, ...choices.map((choice) => [...choice, one])],
    [[]],
  );

const otherAccount = (number: number): AccountId =>
  asAccountId(`cccccccc-0000-4000-8000-${String(number).padStart(12, '0')}`);

/** Ann is shared with each of them, with another choice of what they may do. */
export const HELPERS = RIGHTS.flatMap((right) =>
  choicesOf(PERMISSIONS).map((permissions) => ({ right, permissions })),
).map(({ right, permissions }, index) => ({
  kind: 'helper' as const,
  name: `a helper of Ann with "${[right, ...permissions].join('" and "')}"`,
  accountId: otherAccount(index + 1),
  right,
  permissions,
}));

export const CALLERS: readonly Caller[] = [
  { kind: 'nobody' as const, name: 'somebody who is not signed in' },
  { kind: 'owner' as const, name: 'Ann', accountId: ANN.accountId },
  ...HELPERS,
  { kind: 'other' as const, name: 'Ben, with whom Ann is not shared', accountId: BEN.accountId },
  {
    kind: 'admin' as const,
    name: 'an admin with whom Ann is not shared',
    accountId: otherAccount(0),
  },
].map((caller, index) => ({ ...caller, from: `192.0.2.${String(index + 1)}` }));

/** What this account signs in with. */
export const emailOf = (accountId: AccountId): string => {
  const its = [ANN, BEN].find((one) => one.accountId === accountId);
  return `${its?.marks.account[0] ?? `mark-of-account-${accountId}`}@example.org`;
};

/** What tells that an answer or a row is about one of these accounts. */
export const accountMarks = (callers: readonly Caller[]): readonly string[] =>
  callers.flatMap((caller) =>
    caller.kind === 'nobody'
      ? []
      : [emailOf(caller.accountId).replace('@example.org', ''), caller.accountId],
  );
