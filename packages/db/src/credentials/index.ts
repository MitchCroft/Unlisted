import type { CredentialRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresCredentialRepository } from './postgres-credential-repository.js';
import { SqliteCredentialRepository } from './sqlite-credential-repository.js';

/** The credentials in an open database. For the composition root only. */
export function credentialRepositoryFor(database: AppDatabase): CredentialRepository {
  return database.dialect === 'sqlite'
    ? new SqliteCredentialRepository(database.db)
    : new PostgresCredentialRepository(database.db);
}
