import type { AccountRepository, Clock } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresAccountRepository } from './postgres-account-repository.js';
import { SqliteAccountRepository } from './sqlite-account-repository.js';

/** The accounts in an open database. For the composition root only. */
export function createAccountRepository(database: AppDatabase, clock: Clock): AccountRepository {
  return database.dialect === 'sqlite'
    ? new SqliteAccountRepository(database.db, clock)
    : new PostgresAccountRepository(database.db, clock);
}
