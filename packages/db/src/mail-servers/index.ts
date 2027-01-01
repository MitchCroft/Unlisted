import type { MailServerListRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresAllowedMailServers, SqliteAllowedMailServers } from './allowed-mail-servers.js';

export function createAllowedMailServers(database: AppDatabase): MailServerListRepository {
  return database.dialect === 'sqlite'
    ? new SqliteAllowedMailServers(database.db)
    : new PostgresAllowedMailServers(database.db);
}
