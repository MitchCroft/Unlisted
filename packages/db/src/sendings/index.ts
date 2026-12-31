import type { Clock, SendingRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresSendingRepository } from './postgres-sending-repository.js';
import { SqliteSendingRepository } from './sqlite-sending-repository.js';

/** What people approved, and what came of it, in an open database. For the composition root only. */
export function createSendingRepository(database: AppDatabase, clock: Clock): SendingRepository {
  return database.dialect === 'sqlite'
    ? new SqliteSendingRepository(database.db, clock)
    : new PostgresSendingRepository(database.db, clock);
}
