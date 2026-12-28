import type { AccountId, PersonId } from '../ids.js';

export type PersonRight = 'view' | 'manage';
export type AccountRole = 'admin' | 'user';

/** Read-only view of who owns a person and who has been granted access. */
export interface AccessRepository {
  /** The owner account of a person, or undefined if the person does not exist. */
  findOwner(personId: PersonId): Promise<AccountId | undefined>;
  /** The right granted to an account on a person through sharing, if any. */
  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined>;
}
