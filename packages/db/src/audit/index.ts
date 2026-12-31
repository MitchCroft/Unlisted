import type { AuditRepository, Clock } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresAuditRepository } from './postgres-audit-repository.js';
import { SqliteAuditRepository } from './sqlite-audit-repository.js';

/** The audit trail in an open database. For the composition root only. */
export function createAuditRepository(database: AppDatabase, clock: Clock): AuditRepository {
  return database.dialect === 'sqlite'
    ? new SqliteAuditRepository(database.db, clock)
    : new PostgresAuditRepository(database.db, clock);
}
