import type { PersonId, RequestRef, UpstreamGateway, WaitingLetter } from '@unlisted/core';
import { describeFolderContract } from './folder-contract.js';
import { describeReadRecordContract } from './read-record-contract.js';
import { describeSetProfileContract } from './set-profile-contract.js';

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
  /** The broker answers a letter. */
  readonly brokerAsksFor: (what: 'an ID' | 'their form', ref: RequestRef) => Promise<void>;
}

/** `cleanUp` is given what removes everything again. */
export type CreateGatewayHarness = (
  cleanUp: (remove: () => Promise<void> | void) => void,
) => Promise<GatewayHarness>;

/**
 * The behaviour every `UpstreamGateway` must have, the fake as well as the pinned release behind the
 * real one. Each part is in a file of its own, next to the method it is about.
 */
export function describeGatewayContract(create: CreateGatewayHarness): void {
  describeFolderContract(create);
  describeSetProfileContract(create);
  describeReadRecordContract(create);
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
