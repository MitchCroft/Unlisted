import type { Clock, SessionRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresSessionRepository } from './postgres-session-repository.js';
import { SqliteSessionRepository } from './sqlite-session-repository.js';

/** The sessions in an open database. For the composition root only. */
export function createSessionRepository(database: AppDatabase, clock: Clock): SessionRepository {
  return database.dialect === 'sqlite'
    ? new SqliteSessionRepository(database.db, clock)
    : new PostgresSessionRepository(database.db, clock);
}
