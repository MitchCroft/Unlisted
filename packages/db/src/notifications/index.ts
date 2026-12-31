import type { ChannelRepository, EventRepository } from '@unlisted/core';
import type { AppDatabase } from '../open-database.js';
import { PostgresChannelRepository } from './postgres-channel-repository.js';
import { PostgresEventRepository } from './postgres-event-repository.js';
import { SqliteChannelRepository } from './sqlite-channel-repository.js';
import { SqliteEventRepository } from './sqlite-event-repository.js';

/** The events and messages in an open database. For the composition root only. */
export function createEventRepository(database: AppDatabase): EventRepository {
  return database.dialect === 'sqlite'
    ? new SqliteEventRepository(database.db)
    : new PostgresEventRepository(database.db);
}

/** The channels outside the app in an open database. For the composition root only. */
export function createChannelRepository(database: AppDatabase): ChannelRepository {
  return database.dialect === 'sqlite'
    ? new SqliteChannelRepository(database.db)
    : new PostgresChannelRepository(database.db);
}
