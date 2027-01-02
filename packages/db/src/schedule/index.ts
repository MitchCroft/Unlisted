import type { ScheduleRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresScheduleRepository } from './postgres-schedule-repository.js';
import { SqliteScheduleRepository } from './sqlite-schedule-repository.js';

/** The daily rounds in an open database. For the composition root only. */
export function createScheduleRepository(database: AppDatabase): ScheduleRepository {
  return database.dialect === 'sqlite'
    ? new SqliteScheduleRepository(database.db)
    : new PostgresScheduleRepository(database.db);
}
