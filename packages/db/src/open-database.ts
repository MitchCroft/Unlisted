import {
  ProblemError,
  describeError,
  type Clock,
  type Logger,
  type ProblemCode,
  type Timers,
} from '@unlisted/core';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from './postgres.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';

export type { PostgresAppDatabase, SqliteAppDatabase };

export type AppDatabase = SqliteAppDatabase | PostgresAppDatabase;

export interface DatabaseOptions {
  /** The `DATABASE_URL` setting. It may hold a password, so it is never logged or put in an error. */
  readonly url: string;
  readonly clock: Clock;
  /** For the entry about a start that waits for Postgres. */
  readonly timers: Timers;
  /** The version of the app, which the database records with each migration. */
  readonly appVersion: string;
  readonly logger: Logger;
  /** Takes a Postgres backup. Required before an existing Postgres database can be migrated. */
  readonly backupPostgres?: () => Promise<void>;
}

/** Opens the configured database, migrated and ready to use. For the composition root only. */
export async function openDatabase(options: DatabaseOptions): Promise<AppDatabase> {
  const target = parseDatabaseUrl(options.url);
  const { clock, timers, appVersion, logger } = options;
  if (target.dialect === 'sqlite') {
    return openSqlite({ path: target.path, clock, appVersion, logger });
  }
  const connection = connectPostgres(target.connectionString, logger);
  try {
    return await preparePostgres(connection, {
      clock,
      timers,
      appVersion,
      logger,
      ...(options.backupPostgres === undefined ? {} : { backup: options.backupPostgres }),
    });
  } catch (error) {
    // Not awaited: the caller has to hear why, also if the driver never finishes closing.
    void connection.close().catch((second: unknown) => {
      const problemCode: ProblemCode = 'APP-02';
      const message = 'Could not close the database after a failed start';
      logger.warn(message, { ...describeError(second), problemCode });
    });
    throw error;
  }
}

export type DatabaseTarget =
  | { readonly dialect: 'sqlite'; readonly path: string }
  | { readonly dialect: 'postgres'; readonly connectionString: string };

export function parseDatabaseUrl(url: string): DatabaseTarget {
  if (/^postgres(ql)?:\/\//.test(url)) return { dialect: 'postgres', connectionString: url };
  // `sqlite:<path>`, or `sqlite:///<absolute path>`. With two slashes the first folder would be read
  // as a host name by some tools and as a folder by others, so it is refused.
  const path = /^sqlite:(?:\/\/(?=\/))?((?!\/\/).+)$/.exec(url)?.[1];
  if (path === undefined) {
    throw new ProblemError(
      'START-15',
      'DATABASE_URL must be sqlite:<path> or postgres://<host>/<database>',
    );
  }
  return { dialect: 'sqlite', path };
}
