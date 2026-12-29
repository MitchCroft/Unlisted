import type { AccessRepository, Clock } from '@unlisted/core';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { migrationsFolderFor } from './migrations.js';
import * as schema from './schema/sqlite.js';

export interface SqliteAppDatabase {
  readonly dialect: 'sqlite';
  readonly db: BetterSQLite3Database<typeof schema>;
  readonly schema: typeof schema;
  readonly accessRepository: AccessRepository;
  /** The copy taken before migrating, if anything had to be migrated. */
  readonly backupFile: string | undefined;
  readonly close: () => Promise<void>;
}

export interface SqliteOptions {
  readonly path: string;
  readonly clock: Clock;
  readonly migrationsFolder?: string;
}

export function openSqlite(options: SqliteOptions): Promise<SqliteAppDatabase> {
  const client = new Database(options.path);
  const db = drizzle(client, { schema });
  migrate(db, { migrationsFolder: options.migrationsFolder ?? migrationsFolderFor('sqlite') });
  return Promise.resolve({
    dialect: 'sqlite',
    db,
    schema,
    accessRepository: {
      findOwner: () => Promise.resolve(undefined),
      findGrant: () => Promise.resolve(undefined),
    },
    backupFile: undefined,
    close: () => {
      client.close();
      return Promise.resolve();
    },
  });
}
