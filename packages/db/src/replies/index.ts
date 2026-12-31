import type { ReplyRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresReplyRepository } from './postgres-reply-repository.js';
import { SqliteReplyRepository } from './sqlite-reply-repository.js';

/** The stored replies of companies in an open database. For the composition root only. */
export function createReplyRepository(database: AppDatabase): ReplyRepository {
  return database.dialect === 'sqlite'
    ? new SqliteReplyRepository(database.db, database.takeOutDeleted)
    : new PostgresReplyRepository(database.db);
}
