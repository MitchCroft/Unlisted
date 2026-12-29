import type { JobRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresJobRepository } from './postgres-job-repository.js';
import { SqliteJobRepository } from './sqlite-job-repository.js';

/** The job queue in an open database. For the composition root only. */
export function createJobRepository(database: AppDatabase): JobRepository {
  return database.dialect === 'sqlite'
    ? new SqliteJobRepository(database.db)
    : new PostgresJobRepository(database.db);
}
