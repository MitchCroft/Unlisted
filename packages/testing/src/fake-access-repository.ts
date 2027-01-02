import type {
  AccessRepository,
  AccountId,
  PersonGrant,
  PersonId,
  PersonRight,
} from '@unlisted/core';

/** In-memory access data for tests. Every account is active until `setActive` says something else. */
export class FakeAccessRepository implements AccessRepository {
  private readonly owners = new Map<PersonId, AccountId>();
  private readonly grants = new Map<string, PersonGrant>();
  private readonly notActive = new Set<AccountId>();

  addPerson(personId: PersonId, owner: AccountId): this {
    this.owners.set(personId, owner);
    return this;
  }

  grant(
    personId: PersonId,
    accountId: AccountId,
    right: PersonRight,
    permissions: readonly string[] = [],
  ): this {
    this.grants.set(`${personId}|${accountId}`, { right, permissions });
    return this;
  }

  /** The person is not shared with this account any more. */
  revoke(personId: PersonId, accountId: AccountId): this {
    this.grants.delete(`${personId}|${accountId}`);
    return this;
  }

  /** For an account that was given a right on the person. */
  permit(personId: PersonId, accountId: AccountId, permission: string): this {
    const grant = this.grants.get(`${personId}|${accountId}`);
    if (grant === undefined) throw new Error('The person is not shared with this account');
    return this.grant(personId, accountId, grant.right, [...grant.permissions, permission]);
  }

  /** An admin disables the account, or enables it again. One that is gone is not active either. */
  setActive(accountId: AccountId, isActive: boolean): this {
    if (isActive) this.notActive.delete(accountId);
    else this.notActive.add(accountId);
    return this;
  }

  findOwner(personId: PersonId): Promise<AccountId | undefined> {
    return Promise.resolve(this.owners.get(personId));
  }

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonGrant | undefined> {
    return Promise.resolve(this.grants.get(`${personId}|${accountId}`));
  }

  isActive(accountId: AccountId): Promise<boolean> {
    return Promise.resolve(!this.notActive.has(accountId));
  }
}
