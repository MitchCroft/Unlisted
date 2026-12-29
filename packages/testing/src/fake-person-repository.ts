import type {
  AccessRepository,
  AccountId,
  Consent,
  FolderStatus,
  KnownPeople,
  NewPerson,
  Person,
  PersonId,
  PersonRepository,
  PersonRight,
} from '@unlisted/core';

/** Not written yet. */
export class FakePersonRepository implements PersonRepository, KnownPeople, AccessRepository {
  add({ id }: NewPerson): Promise<PersonId> {
    return Promise.resolve(id);
  }
  find(_personId: PersonId): Promise<Person | undefined> {
    return Promise.resolve(undefined);
  }
  listFor(_accountId: AccountId): Promise<readonly PersonId[]> {
    return Promise.resolve([]);
  }
  changeProfile(): Promise<boolean> {
    return Promise.resolve(false);
  }
  changeSettings(): Promise<boolean> {
    return Promise.resolve(false);
  }
  addConsent(): Promise<boolean> {
    return Promise.resolve(false);
  }
  listConsents(): Promise<readonly Consent[]> {
    return Promise.resolve([]);
  }
  listWithoutFolder(): Promise<readonly PersonId[]> {
    return Promise.resolve([]);
  }
  removeWithoutFolder(): Promise<boolean> {
    return Promise.resolve(false);
  }

  folderStatus(_personId: PersonId): Promise<FolderStatus> {
    return Promise.resolve('unknown-person');
  }
  recordFolder(_personId: PersonId): Promise<void> {
    return Promise.resolve();
  }
  hasAnyFolder(): Promise<boolean> {
    return Promise.resolve(false);
  }

  grant(_personId: PersonId, _accountId: AccountId, _right: PersonRight): this {
    return this;
  }
  addWithoutProfile(_personId: PersonId, _owner: AccountId): this {
    return this;
  }
  findOwner(): Promise<AccountId | undefined> {
    return Promise.resolve(undefined);
  }
  findGrant(): Promise<PersonRight | undefined> {
    return Promise.resolve(undefined);
  }
}
