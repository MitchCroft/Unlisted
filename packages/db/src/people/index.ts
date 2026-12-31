import type { Clock, FolderDetails, KnownPeople, PersonRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresFolderDetails, SqliteFolderDetails } from './folder-details.js';
import { PostgresKnownPeople, SqliteKnownPeople } from './known-people.js';
import { PostgresPersonRepository } from './postgres-person-repository.js';
import { SqlitePersonRepository } from './sqlite-person-repository.js';

/** The people in an open database. For the composition root only. */
export function createPersonRepository(database: AppDatabase): PersonRepository {
  return database.dialect === 'sqlite'
    ? new SqlitePersonRepository(database.db)
    : new PostgresPersonRepository(database.db);
}

/** What the database knows about their folders, for `DiskPersonFolders`. */
export function createKnownPeople(database: AppDatabase, clock: Clock): KnownPeople {
  return database.dialect === 'sqlite'
    ? new SqliteKnownPeople(database.db, clock)
    : new PostgresKnownPeople(database.db, clock);
}

/** Which details the letters in their folders have, for the jobs. */
export function createFolderDetails(database: AppDatabase): FolderDetails {
  return database.dialect === 'sqlite'
    ? new SqliteFolderDetails(database.db)
    : new PostgresFolderDetails(database.db);
}
