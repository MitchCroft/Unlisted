import type { RequestRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresRequestRepository } from './postgres-request-repository.js';
import { SqliteRequestRepository } from './sqlite-request-repository.js';

/** What is stored about people's requests in an open database. For the composition root only. */
export function createRequestRepository(database: AppDatabase): RequestRepository {
  return database.dialect === 'sqlite'
    ? new SqliteRequestRepository(database.db)
    : new PostgresRequestRepository(database.db);
}
