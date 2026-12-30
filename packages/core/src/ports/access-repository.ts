import type { AccountId, PersonId } from '../ids.js';

export type PersonRight = 'view' | 'manage';
/**
 * What the owner of a person can allow a helper besides the right, each by itself. The names are stored,
 * so one that was used once keeps its meaning.
 */
export type PersonPermission = 'take-back-consent';
export type AccountRole = 'admin' | 'user';

/** What an account may do with a person who is shared with it. */
export interface PersonGrant {
  readonly right: PersonRight;
  /** The names as they are stored. One that the app does not know allows nothing. */
  readonly permissions: readonly string[];
}

/** Read-only view of who owns a person and who has been granted access. */
export interface AccessRepository {
  /** The owner account of a person, or undefined if the person does not exist. */
  findOwner(personId: PersonId): Promise<AccountId | undefined>;
  /** What was granted to an account on a person through sharing, if anything. */
  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined>;
}
