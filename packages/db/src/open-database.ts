import {
  ProblemError,
  describeError,
  type Clock,
  type Logger,
  type ProblemCode,
  type Timers,
} from '@unlisted/core';
import {
  connectPostgres,
  openExistingPostgres,
  preparePostgres,
  type PostgresAppDatabase,
  type PostgresConnection,
} from './postgres.js';
import { openExistingSqlite, openSqlite, type SqliteAppDatabase } from './sqlite.js';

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
    closeAfterFailure(connection, logger);
    throw error;
  }
}

export interface ExistingDatabaseOptions extends Pick<DatabaseOptions, 'url' | 'logger'> {
  /** The user that this program runs as, from `process.geteuid`. Windows has none. */
  readonly userId: number | undefined;
}

/**
 * Opens the database that the app uses, for another program of Unlisted. It never makes or migrates one, and
 * refuses one that has another version. For the composition root only.
 */
export async function openExistingDatabase(options: ExistingDatabaseOptions): Promise<AppDatabase> {
  const target = parseDatabaseUrl(options.url);
  const { logger, userId } = options;
  if (target.dialect === 'sqlite') {
    return openExistingSqlite({ path: target.path, logger, userId });
  }
  const connection = connectPostgres(target.connectionString, logger);
  try {
    return await openExistingPostgres(connection);
  } catch (error) {
    closeAfterFailure(connection, logger);
    throw error;
  }
}

/** Not awaited: the caller has to hear why, also if the driver never finishes closing. */
function closeAfterFailure(connection: PostgresConnection, logger: Logger): void {
  void connection.close().catch((second: unknown) => {
    const problemCode: ProblemCode = 'APP-02';
    const message = 'Could not close the database after a failed start';
    logger.warn(message, { ...describeError(second), problemCode });
  });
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
