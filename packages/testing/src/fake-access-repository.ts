import type { AccessRepository, AccountId, PersonId, PersonRight } from '@unlisted/core';

/** In-memory access data for tests. */
export class FakeAccessRepository implements AccessRepository {
  private readonly owners = new Map<PersonId, AccountId>();
  private readonly grants = new Map<string, PersonRight>();

  addPerson(personId: PersonId, owner: AccountId): this {
    this.owners.set(personId, owner);
    return this;
  }

  grant(personId: PersonId, accountId: AccountId, right: PersonRight): this {
    this.grants.set(`${personId}|${accountId}`, right);
    return this;
  }

  findOwner(personId: PersonId): Promise<AccountId | undefined> {
    return Promise.resolve(this.owners.get(personId));
  }

  findGrant(personId: PersonId, accountId: AccountId): Promise<PersonRight | undefined> {
    return Promise.resolve(this.grants.get(`${personId}|${accountId}`));
  }
}
