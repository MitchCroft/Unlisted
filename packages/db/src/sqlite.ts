import { closeSync, fsyncSync, linkSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { AccessRepository, Clock } from '@unlisted/core';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { SqliteAccessRepository } from './access/sqlite-access-repository.js';
import { countPendingMigrations, migrationsFolderFor } from './migrations.js';
import * as schema from './schema/sqlite.js';

export interface SqliteAppDatabase {
  readonly dialect: 'sqlite';
  readonly db: BetterSQLite3Database<typeof schema>;
  readonly schema: typeof schema;
  readonly accessRepository: AccessRepository;
  /** The copy taken before migrating. Undefined when there was nothing to migrate or to copy. */
  readonly backupFile: string | undefined;
  readonly close: () => Promise<void>;
}

export interface SqliteOptions {
  readonly path: string;
  readonly clock: Clock;
  /** Defaults to the migrations this package ships. Tests add later ones. */
  readonly migrationsFolder?: string;
  /** How long to wait for another process that is starting on the same file. */
  readonly lockTimeoutMs?: number;
}

const IN_MEMORY = ':memory:';

/** Opens the database file (creating it if needed), backs it up if it has to change, and migrates. */
export function openSqlite(options: SqliteOptions): Promise<SqliteAppDatabase> {
  // The driver is synchronous. The promise keeps both databases behind one interface, and turns
  // anything thrown here into a rejection.
  return new Promise((resolve) => {
    if (options.path !== IN_MEMORY) createOwnerOnly(options.path);
    const client = new Database(options.path);
    try {
      client.pragma('journal_mode = WAL');
      client.pragma('busy_timeout = 5000');
      const db = drizzle(client, { schema });
      const backupFile = migrateSafely(client, db, options);
      resolve({
        dialect: 'sqlite',
        db,
        schema,
        accessRepository: new SqliteAccessRepository(db),
        backupFile,
        close: () => {
          client.close();
          return Promise.resolve();
        },
      });
    } catch (error) {
      client.close();
      throw error;
    }
  });
}

function migrateSafely(
  client: Database.Database,
  db: BetterSQLite3Database<typeof schema>,
  options: SqliteOptions,
): string | undefined {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('sqlite');
  const pending = countPendingMigrations(migrationsFolder, appliedMigrations(client));
  let backupFile: string | undefined;
  if (pending > 0) {
    if (options.path !== IN_MEMORY && hasTables(client)) {
      backupFile = backUp(client, options.path, options.clock);
    }
    // SQLite changes most things by rebuilding the table. With foreign keys on, dropping the old
    // table would delete every row that refers to it, and the setting cannot change in a transaction.
    client.pragma('foreign_keys = OFF');
    migrate(db, { migrationsFolder });
  }
  // Checked at every start, so a restart cannot carry on past a migration that broke something.
  assertReferencesIntact(client);
  client.pragma('foreign_keys = ON');
  return backupFile;
}

function hasTables(client: Database.Database): boolean {
  return client.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table'`).get() !== undefined;
}

function appliedMigrations(client: Database.Database): string[] {
  const table = client
    .prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '__drizzle_migrations'`)
    .get();
  if (table === undefined) return [];
  return client
    .prepare<[], string>('SELECT hash FROM __drizzle_migrations ORDER BY created_at')
    .pluck()
    .all();
}

/**
 * Writes a complete copy to `backups/` beside the database. The name is only given to a finished
 * copy, and an existing backup is never replaced.
 */
function backUp(client: Database.Database, path: string, clock: Clock): string {
  const stamp = clock.now().toISOString().replace(/[:.]/g, '-');
  const file = join(dirname(path), 'backups', `${basename(path)}.${stamp}.before-migration`);
  const partial = `${file}.partial`;
  createOwnerOnly(partial, 'w');
  try {
    client.prepare('VACUUM INTO ?').run(partial);
    flushToDisk(partial);
    linkSync(partial, file); // Unlike a rename, this fails if the backup already exists.
  } finally {
    rmSync(partial);
  }
  return file;
}

/** The database holds personal data, so nobody but the app's own user may read it or its copies. */
function createOwnerOnly(file: string, flags: 'a' | 'w' = 'a'): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, flags, 0o600));
}

function flushToDisk(file: string): void {
  const handle = openSync(file, 'r+');
  try {
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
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
