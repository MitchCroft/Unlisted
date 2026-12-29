import type { Clock, Logger } from '@unlisted/core';
import type { PostgresAppDatabase } from './postgres.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';

export type { PostgresAppDatabase, SqliteAppDatabase };

export type AppDatabase = SqliteAppDatabase | PostgresAppDatabase;

export interface DatabaseOptions {
  readonly url: string;
  readonly clock: Clock;
  readonly logger: Logger;
}

export function openDatabase(options: DatabaseOptions): Promise<AppDatabase> {
  return openSqlite({ path: options.url.slice('sqlite:'.length), clock: options.clock });
}

export type DatabaseTarget =
  | { readonly dialect: 'sqlite'; readonly path: string }
  | { readonly dialect: 'postgres'; readonly connectionString: string };

export function parseDatabaseUrl(url: string): DatabaseTarget {
  return { dialect: 'sqlite', path: url };
}
