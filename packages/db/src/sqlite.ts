import { chmodSync, realpathSync, statSync } from 'node:fs';
import type { AccessRepository, Clock, Logger } from '@unlisted/core';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { SqliteAccessRepository } from './access/sqlite-access-repository.js';
import {
  migrationsFolderFor,
  planMigrations,
  versionRows,
  type MigrationStep,
  type RecordedMigrations,
  type VersionRow,
} from './migrations.js';
import * as schema from './schema/sqlite.js';
import {
  backUp,
  backupFolder,
  createOwnerOnly,
  removeOldBackups,
  removeUnfinishedBackups,
} from './sqlite-backups.js';

export interface SqliteAppDatabase {
  readonly dialect: 'sqlite';
  readonly db: BetterSQLite3Database<typeof schema>;
  readonly schema: typeof schema;
  readonly accessRepository: AccessRepository;
  /** The copy of the data as it was before migrating. Undefined when there was nothing to migrate or to copy. */
  readonly backupFile: string | undefined;
  readonly close: () => Promise<void>;
}

export interface SqliteOptions {
  readonly path: string;
  readonly clock: Clock;
  /** Recorded with each migration this start applies. */
  readonly appVersion: string;
  /** Defaults to the migrations this package ships. Tests add later ones. */
  readonly migrationsFolder?: string;
  /** Told which old copies could not be removed, which does not stop the start. */
  readonly logger?: Logger;
  /** How long to wait for another process that is starting on the same file. */
  readonly lockTimeoutMs?: number;
}

const IN_MEMORY = ':memory:';

/** Longer than any backup and migration should take, so an overlapping start waits its turn. */
const LOCK_TIMEOUT_MS = 5 * 60_000;

/** Opens the database file (creating it if needed), backs it up if it has to change, and migrates. */
export function openSqlite(options: SqliteOptions): Promise<SqliteAppDatabase> {
  // The driver is synchronous. The promise keeps both databases behind one interface, and turns
  // anything thrown here into a rejection.
  return new Promise((resolve) => {
    resolve(options.path === IN_MEMORY ? open(options) : openFile(options));
  });
}

function openFile(options: SqliteOptions): SqliteAppDatabase {
  createOwnerOnly(options.path);
  // SQLite keeps its -wal and -shm files beside the real file, not beside a link to it.
  const path = realpathSync(options.path);
  const release = lockStart(path, options.lockTimeoutMs ?? LOCK_TIMEOUT_MS);
  try {
    for (const file of [path, `${path}-wal`, `${path}-shm`]) restrictToOwner(file);
    restrictToOwner(backupFolder(path));
    removeUnfinishedBackups(path, options.logger);
    const database = open({ ...options, path });
    // Only now: a start that failed throws before this, and leaves every copy where it is.
    removeOldBackups(path, { ...options, justUsed: database.backupFile });
    return database;
  } finally {
    release();
  }
}

/**
 * Makes processes that start on the same file take turns, so that each reads the migration history
 * only after the one before it has finished. The lock is SQLite's own lock on an empty file beside
 * the database: the operating system drops it when the process ends, however it ends. It cannot be a
 * lock on the database itself, because that would also block the backup and the migration.
 */
function lockStart(path: string, timeout: number): () => void {
  const lockFile = `${path}.start-lock`;
  createOwnerOnly(lockFile);
  const lock = new Database(lockFile, { timeout });
  try {
    lock.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    lock.close();
    if (!(error instanceof Database.SqliteError) || error.code !== 'SQLITE_BUSY') throw error;
    throw new Error('Another process is still starting on the same database. Try again later.', {
      cause: error,
    });
  }
  return () => {
    lock.close();
  };
}

function open(options: SqliteOptions): SqliteAppDatabase {
  const client = new Database(options.path);
  try {
    client.pragma('journal_mode = WAL');
    client.pragma('busy_timeout = 5000');
    const db = drizzle(client, { schema });
    const backupFile = migrateSafely(client, db, options);
    return {
      dialect: 'sqlite',
      db,
      schema,
      accessRepository: new SqliteAccessRepository(db),
      backupFile,
      close: () => {
        client.close();
        return Promise.resolve();
      },
    };
  } catch (error) {
    client.close();
    throw error;
  }
}

function migrateSafely(
  client: Database.Database,
  db: BetterSQLite3Database<typeof schema>,
  options: SqliteOptions,
): string | undefined {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('sqlite');
  const plan = planMigrations(migrationsFolder, recordedMigrations(client));
  let backupFile: string | undefined;
  if (plan.pending.length > 0) {
    if (options.path !== IN_MEMORY && hasTables(client)) {
      backupFile = backUp(client, options.path, plan.version, options);
    }
    // SQLite changes most things by rebuilding the table. With foreign keys on, dropping the old
    // table would delete every row that refers to it, and the setting cannot change in a transaction.
    client.pragma('foreign_keys = OFF');
    const rows = versionRows(plan, options.appVersion, options.clock.now());
    applyMigrations(client, db, plan.pending, rows);
  }
  // Checked at every start, so a restart cannot carry on past a migration that broke something.
  assertReferencesIntact(client);
  client.pragma('foreign_keys = ON');
  return backupFile;
}

function hasTables(client: Database.Database): boolean {
  return client.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table'`).get() !== undefined;
}

/** The data, the history and the version number change together or not at all. */
function applyMigrations(
  client: Database.Database,
  db: BetterSQLite3Database<typeof schema>,
  steps: readonly MigrationStep[],
  rows: VersionRow[],
): void {
  client
    .transaction(() => {
      // Drizzle's own table, so that its tools can still read the history.
      client.exec(
        'CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
      );
      const record = client.prepare(
        'INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
      );
      for (const step of steps) {
        for (const statement of step.statements) client.exec(statement);
        record.run(step.hash, step.writtenAt);
      }
      if (rows.length > 0) db.insert(schema.databaseVersion).values(rows).run();
    })
    .immediate();
}

function recordedMigrations(client: Database.Database): RecordedMigrations {
  return {
    history: hasTable(client, '__drizzle_migrations')
      ? client
          .prepare<[], string>('SELECT hash FROM __drizzle_migrations ORDER BY created_at')
          .pluck()
          .all()
      : [],
    versions: recordedVersions(client),
  };
}

function recordedVersions(client: Database.Database): RecordedMigrations['versions'] {
  if (!hasTable(client, 'database_version')) return 'absent';
  const column = client
    .prepare(`SELECT 1 FROM pragma_table_info('database_version') WHERE name = 'version'`)
    .get();
  if (column === undefined) return 'unreadable';
  return client
    .prepare<[], number>('SELECT version FROM database_version ORDER BY version')
    .pluck()
    .all();
}

function hasTable(client: Database.Database, name: string): boolean {
  return (
    client.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name) !==
    undefined
  );
}

/** Takes away other users' access to something made earlier, for example a restored copy. */
function restrictToOwner(path: string): void {
  const mode = statSync(path, { throwIfNoEntry: false })?.mode;
  if (mode !== undefined && (mode & 0o077) !== 0) chmodSync(path, mode & 0o700);
}

function assertReferencesIntact(client: Database.Database): void {
  const broken = client
    .prepare<[], string>('SELECT DISTINCT "table" FROM pragma_foreign_key_check ORDER BY 1')
    .pluck()
    .all();
  if (broken.length > 0) {
    throw new Error(
      `The database has broken references in: ${broken.join(', ')}. ` +
        'Restore the backup taken before the last upgrade.',
    );
  }
}
