import type {
  PastedAnswerRepository,
  ReplyRepository,
  WaitingFormRepository,
} from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresPastedAnswerRepository, SqlitePastedAnswerRepository } from './pasted-answers.js';
import { PostgresReplyRepository } from './postgres-reply-repository.js';
import { SqliteReplyRepository } from './sqlite-reply-repository.js';
import { PostgresWaitingFormRepository, SqliteWaitingFormRepository } from './waiting-forms.js';

/** The stored replies of companies in an open database. For the composition root only. */
export function createReplyRepository(database: AppDatabase): ReplyRepository {
  return database.dialect === 'sqlite'
    ? new SqliteReplyRepository(database.db, database.takeOutDeleted)
    : new PostgresReplyRepository(database.db);
}

/** As `createReplyRepository`. */
export function createPastedAnswerRepository(database: AppDatabase): PastedAnswerRepository {
  return database.dialect === 'sqlite'
    ? new SqlitePastedAnswerRepository(database.db, database.takeOutDeleted)
    : new PostgresPastedAnswerRepository(database.db);
}

/** As `createReplyRepository`. */
export function createWaitingFormRepository(database: AppDatabase): WaitingFormRepository {
  return database.dialect === 'sqlite'
    ? new SqliteWaitingFormRepository(database.db)
    : new PostgresWaitingFormRepository(database.db);
}
