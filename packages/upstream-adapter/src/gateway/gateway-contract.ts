import type {
  MailboxLogin,
  PersonId,
  RequestRef,
  UpstreamGateway,
  UpstreamRequest,
  WaitingLetter,
} from '@unlisted/core';
import { describeChosenCompaniesContract } from './chosen-companies-contract.js';
import {
  describeDecisionsContract,
  describeFormsAndRepliesContract,
} from './decisions-contract.js';
import { describeFolderContract } from './folder-contract.js';
import { describePrepareContract } from './prepare-contract.js';
import { describeReadRecordContract } from './read-record-contract.js';
import { describeReadRepliesContract } from './read-replies-contract.js';
import { describeSendContract, describeStoppedSendContract } from './send-contract.js';
import { describeSetProfileContract } from './set-profile-contract.js';
import { describeUnknownLawContract } from './unknown-law-contract.js';
import { describeUnknownPlaceContract } from './unknown-place-contract.js';

/** One gateway, and what the suite needs to do behind its back. */
export interface GatewayHarness {
  readonly gateway: UpstreamGateway;
  /** Has a profile and two brokers, and no letters yet. */
  readonly person: PersonId;
  /** Has a folder with nothing in it. */
  readonly newPerson: PersonId;
  /** Is in the database, and has no folder yet. */
  readonly personWithoutFolder: PersonId;
  /** What happens when a disk is not mounted: the person's folder is gone. */
  readonly loseFolder: () => void;
  /** Whether there is anything where the folder of this person was or would be. */
  readonly hasFolder: (personId: PersonId) => boolean;
  /** Writes a first letter to each of the two brokers. */
  readonly writeLetters: () => Promise<void>;
  /** Records that this first letter went. */
  readonly letterWent: (ref: RequestRef) => Promise<void>;
  /** The broker answers a letter. The last one names another address of theirs, `dpo@...`. */
  readonly brokerAsksFor: (
    what: 'an ID' | 'their form' | 'another address',
    ref: RequestRef,
  ) => Promise<void>;
  /** Does this when the next job has begun, before it changes anything. */
  readonly whileNextJobRuns: (doThis: () => void) => void;
  /** The person adds a broker of this name, with an address of its own. */
  readonly addBroker: (name: string) => Promise<void>;
  /** From now on there is a list of brokers for `prepare` to fetch. The pinned release brings its own. */
  readonly publishBrokerList: () => void;
  /** Whether the list says that this broker shows people's details to anyone. */
  readonly isPeopleSearch: (brokerKey: string) => boolean;
  /** The brokers on the list of `newPerson` that sell the contact details of people at work. */
  readonly sellersOfWorkContacts: () => ReadonlySet<string>;
  /**
   * The person chose a place in a newer version of the app, and this is an older one that does not know it.
   * It is `UNKNOWN_PLACE`.
   */
  readonly chosePlaceOfNewerVersion: () => Promise<void>;
  /**
   * This request has the law of a place that only a newer version of the app has. Gives what makes this
   * version know it, as if the newer one ran again.
   */
  readonly lawOfNewerVersion: (ref: RequestRef) => () => void;
  /** 40 days pass, which is more than a broker gets to answer. */
  readonly waitingTimeIsOver: () => void;
  /** Sends what waits, and gives who got a letter, in that order. */
  readonly sendAll: () => Promise<readonly string[]>;
  /** The login to the person's mailbox, as the app has it. */
  readonly mailbox: () => MailboxLogin;
  /** From now on both mail servers are down, or the login that the app has is an old one. */
  readonly mailFails: (how: 'server-unreachable' | 'wrong-password') => Promise<void>;
  /** From now on the mail server refuses each address that contains this, for a reason of its own. */
  readonly mailServerRefuses: (containing: string) => Promise<void>;
  /** From now on the mail server refuses to take anything from the person. */
  readonly mailServerRefusesSender: () => Promise<void>;
  /** From now on the mail server takes everything again. */
  readonly mailServerIsWell: () => Promise<void>;
  /**
   * The owner of the person takes the consent back once the mail server took this many more letters, and
   * agrees again at once when `again` is set.
   */
  readonly consentEndsAfter: (letters: number, again?: 'and is given again') => void;
  /** Who got a letter until now, in that order. */
  readonly delivered: () => readonly string[];
  /** The broker of this request writes to the person's mailbox. */
  readonly brokerWrites: (what: keyof typeof BROKER_MAILS, ref: RequestRef) => void;
  /**
   * The broker of this request writes a mail that makes the person's record too large to be used. Gives
   * what takes that mail out of the mailbox again.
   */
  readonly brokerSpoilsRecord: (ref: RequestRef) => Promise<() => void>;
}

/** No release of upstream has it. */
export const UNKNOWN_PLACE = 'atlantis';

/** What a broker writes, in words that upstream understands. */
export const BROKER_WRITES = {
  'asks for an ID': 'Please send a copy of your government-issued photo ID.',
  'asks for its form': 'Please use our online form to submit your request.',
  'says it is deleted': 'We have deleted your personal information.',
  'has received it': 'We received your request.',
} as const;

/** The same in a mail, by what upstream makes of it. */
export const BROKER_MAILS = {
  wants_id: BROKER_WRITES['asks for an ID'],
  received: BROKER_WRITES['has received it'],
  done: BROKER_WRITES['says it is deleted'],
  moved: 'Please send your request to dpo@alpha.example.org instead.',
} as const;

/** `cleanUp` is given what removes everything again. */
export type CreateGatewayHarness = (
  cleanUp: (remove: () => Promise<void> | void) => void,
) => Promise<GatewayHarness>;

/**
 * The behaviour every `UpstreamGateway` must have, the fake as well as the pinned release behind the
 * real one. Each suite is in a file of its own, next to the method it is about. The real one runs each
 * of these parts in a test file of its own, `contract-<part>-live-upstream.test.ts`, side by side.
 */
export const GATEWAY_CONTRACT = {
  record: [
    describeFolderContract,
    describeSetProfileContract,
    describeUnknownPlaceContract,
    describeReadRecordContract,
  ],
  prepare: [describePrepareContract],
  companies: [describeChosenCompaniesContract],
  decisions: [describeDecisionsContract],
  forms: [describeFormsAndRepliesContract],
  'stopped-send': [describeStoppedSendContract],
  mail: [describeSendContract, describeReadRepliesContract, describeUnknownLawContract],
} as const satisfies Record<string, readonly ((create: CreateGatewayHarness) => void)[]>;

export type GatewayContractPart = keyof typeof GATEWAY_CONTRACT;

export const GATEWAY_CONTRACT_PARTS = Object.keys(GATEWAY_CONTRACT) as GatewayContractPart[];

export function describeGatewayContract(
  create: CreateGatewayHarness,
  parts: readonly GatewayContractPart[] = GATEWAY_CONTRACT_PARTS,
): void {
  for (const part of parts) {
    for (const describeSuite of GATEWAY_CONTRACT[part]) describeSuite(create);
  }
}

/** What is read of one request. */
export async function requestIn(
  { gateway, person }: GatewayHarness,
  ref: RequestRef,
): Promise<UpstreamRequest> {
  const found = (await gateway.readRecord(person)).requests.find((each) => each.ref === ref);
  if (found === undefined) throw new Error('No such request');
  return found;
}

/** The two first letters, as they are read. */
export async function twoLetters({
  gateway,
  person,
  writeLetters,
}: GatewayHarness): Promise<[WaitingLetter, WaitingLetter]> {
  await writeLetters();
  const [first, second, ...more] = (await gateway.readRecord(person)).waiting;
  if (first === undefined || second === undefined || more.length > 0) {
    throw new Error('Expected two letters');
  }
  return [first, second];
}
