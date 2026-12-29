import type {
  AccountId,
  Consent,
  Clock,
  FolderStatus,
  KnownPeople,
  NewPerson,
  Person,
  PersonId,
  PersonRepository,
} from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';

/** Not written yet. */
class NotYet implements PersonRepository, KnownPeople {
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
}

export function createPersonRepository(_database: AppDatabase): PersonRepository {
  return new NotYet();
}

export function createKnownPeople(_database: AppDatabase, _clock: Clock): KnownPeople {
  return new NotYet();
}
