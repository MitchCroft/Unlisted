import type { AccountRepository, Clock, Logger, ServiceAccountRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresAccountRepository } from './postgres-account-repository.js';
import { PostgresServiceAccountRepository } from './postgres-service-account-repository.js';
import { SqliteAccountRepository } from './sqlite-account-repository.js';
import { SqliteServiceAccountRepository } from './sqlite-service-account-repository.js';

/** The accounts in an open database. For the composition root only. */
export function createAccountRepository(
  database: AppDatabase,
  clock: Clock,
  logger?: Logger,
): AccountRepository {
  return database.dialect === 'sqlite'
    ? new SqliteAccountRepository(database.db, clock, logger)
    : new PostgresAccountRepository(database.db, clock, logger);
}

/** The same accounts, for those who come through the sign-in service. For the composition root only. */
export function createServiceAccountRepository(
  database: AppDatabase,
  clock: Clock,
): ServiceAccountRepository {
  return database.dialect === 'sqlite'
    ? new SqliteServiceAccountRepository(database.db, clock)
    : new PostgresServiceAccountRepository(database.db, clock);
}
