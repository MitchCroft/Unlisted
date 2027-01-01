import type { MailboxLookRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresMailboxLookRepository, SqliteMailboxLookRepository } from './mailbox-looks.js';

export function createMailboxLookRepository(database: AppDatabase): MailboxLookRepository {
  return database.dialect === 'sqlite'
    ? new SqliteMailboxLookRepository(database.db)
    : new PostgresMailboxLookRepository(database.db);
}
