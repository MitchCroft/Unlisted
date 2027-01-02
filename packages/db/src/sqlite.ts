import { chmodSync, realpathSync, statSync } from 'node:fs';
import {
  ProblemError,
  describeError,
  type AccessRepository,
  type Clock,
  type Logger,
} from '@unlisted/core';
import Database from 'better-sqlite3';
import { sql } from 'drizzle-orm';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { SqliteAccessRepository } from './access/sqlite-access-repository.js';
import {
  changedColumns,
  hasHistory,
  migrationsFolderFor,
  planMigrations,
  namesTaken,
  refuseUnlessUpToDate,
  versionRows,
  type Column,
  type Holder,
  type MigrationStep,
  type RecordedMigrations,
  type VersionRow,
} from './migrations.js';
import * as schema from './schema/sqlite.js';
import {
  backUp,
  backupFolder,
  copyComparer,
  createOwnerOnly,
  diskProblem,
  flushNewDataFolder,
  removeOldBackups,
  removeUnfinishedBackups,
  type CompareCopies,
  type RecordedUpgrade,
} from './sqlite-backups.js';
import { keepValuesOutOfErrors, withoutValues } from './sqlite-errors.js';

export interface SqliteAppDatabase {
  readonly dialect: 'sqlite';
  readonly db: BetterSQLite3Database<typeof schema>;
  readonly schema: typeof schema;
  readonly accessRepository: AccessRepository;
  /** The copy of the data as it was before migrating. Undefined when there was nothing to migrate or to copy. */
  readonly backupFile: string | undefined;
  /**
   * Takes what was deleted out of the database file and its log at once. Call it after a deletion has
   * been saved, never within its transaction. It never throws: what goes wrong is in the log of the app.
   */
  readonly takeOutDeleted: () => void;
  readonly close: () => Promise<void>;
}

export interface SqliteOptions {
  readonly path: string;
  readonly clock: Clock;
  /** Recorded with each migration this start applies. */
  readonly appVersion: string;
  /** Defaults to the migrations this package ships. Tests add later ones. */
  readonly migrationsFolder?: string;
  /** Told when old copies are removed, or cannot be, which does not stop the start. */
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
    resolve(
      options.path === IN_MEMORY ? open(options, copyComparer(options.logger)) : openFile(options),
    );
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
    flushNewDataFolder(path);
    // One for the whole start, so that a copy that cannot be read is named in the log once.
    const isSame = copyComparer(options.logger);
    const database = open({ ...options, path }, isSame);
    // Only now: a start that failed throws before this, and leaves every copy where it is.
    removeOldBackups(path, {
      ...options,
      justUsed: database.backupFile,
      isSame,
      readUpgrades: () => recordedUpgrades(database.db),
    });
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
    throw new ProblemError(
      'START-17',
      'Another process is still starting on the same database. Try again later.',
      describeError(error),
    );
  }
  return () => {
    lock.close();
  };
}

export interface ExistingSqliteOptions extends Pick<
  SqliteOptions,
  'path' | 'migrationsFolder' | 'logger'
> {
  /** The user that this program runs as, from `process.geteuid`. Windows has none. */
  readonly userId: number | undefined;
}

/**
 * Opens the file that the app uses, for another program of Unlisted that runs beside it, or while it is
 * stopped. It makes no file, changes nothing by opening, and takes no lock of a start.
 *
 * SQLite makes files beside the database, such as its log. Those of another user would lock the app out, so it
 * is refused to everybody but the owner of the file.
 */
export function openExistingSqlite(options: ExistingSqliteOptions): Promise<SqliteAppDatabase> {
  return new Promise((resolve) => {
    const path = existingFile(options);
    const client = new Database(path, { fileMustExist: true });
    resolve(
      onConnection(client, options.logger, () => {
        const folder = options.migrationsFolder ?? migrationsFolderFor('sqlite');
        refuseUnlessUpToDate(planMigrations(folder, recordedMigrations(client)));
        return undefined;
      }),
    );
  });
}

/** The real path of a database that is there and belongs to this user. Changes nothing. */
function existingFile({ path, userId }: ExistingSqliteOptions): string {
  if (path === IN_MEMORY) {
    throw new ProblemError(
      'START-09',
      'DATABASE_URL names a database that is only in memory, so no other program can use it',
    );
  }
  const file = statSync(path, { throwIfNoEntry: false });
  if (file === undefined) {
    throw new ProblemError(
      'START-09',
      'There is no database at the place that DATABASE_URL names. Nothing was made there. Use the ' +
        'settings of the app, and begin in the same folder if the path does not begin with a /',
    );
  }
  if (userId !== undefined && file.uid !== userId) {
    throw new ProblemError(
      'START-09',
      `The database belongs to the user with the number ${String(file.uid)}, and this program runs as ` +
        `the one with the number ${String(userId)}. It could leave files that the app cannot use, so ` +
        'nothing was opened. Run it as the same user as the app',
    );
  }
  return realpathSync(path);
}

function open(options: SqliteOptions, isSame: CompareCopies): SqliteAppDatabase {
  const client = new Database(options.path);
  return onConnection(client, options.logger, () => {
    const backupFile = migrateSafely(client, options, isSame);
    // Only now, because it is written into the file, and a database that is refused may belong to
    // another program.
    client.pragma('journal_mode = WAL');
    return backupFile;
  });
}

/** Gives the connection its settings, and then has `prepare` look at the database. It closes when that throws. */
function onConnection(
  client: Database.Database,
  logger: Logger | undefined,
  prepare: () => string | undefined,
): SqliteAppDatabase {
  try {
    client.pragma('busy_timeout = 5000');
    const db = drizzle(client, { schema });
    // First, because it can refuse, and then the file must still be as it was. There is one exception,
    // for every refusal and every failed upgrade: if an earlier run that was cut off, or another
    // program, left committed changes in a -wal file beside it, SQLite moves them into the file on
    // closing. Nothing is lost by that.
    keepValuesOutOfErrors(db);
    // Each commit waits for the disk. The driver's own setting for a write-ahead log does not, and
    // then a power cut can undo the last ones. Set before migrating, to cover that as well: unlike
    // the journal mode, it belongs to this connection and is not written into the file.
    client.pragma('synchronous = FULL');
    // Also before migrating, because an upgrade can delete data too.
    leaveNothingDeleted(client);
    const backupFile = prepare();
    return {
      dialect: 'sqlite',
      db,
      schema,
      accessRepository: new SqliteAccessRepository(db),
      backupFile,
      takeOutDeleted: () => {
        takeOutDeleted(client, logger);
      },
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

/**
 * SQLite only marks the place of deleted data as free, and leaves the data in the file. With these
 * settings it overwrites the place with zeros, cuts off the old end of its log when it begins the log
 * again, and keeps what it sets aside during a change in memory. Otherwise it would write the very
 * texts that it overwrites to a temporary file outside the folder of the database.
 *
 * They belong to this connection, like `synchronous`. Deleted data is still in the file until SQLite moves
 * the change from the log into it, which it does after about 4 MB of changes and on closing. The log can
 * have the data until the next change after that, which begins the log again, or until closing.
 * `takeOutDeleted` does both at once.
 * See docs/architecture/decisions/0013-stored-replies.md.
 */
const LEAVE_NOTHING_DELETED = {
  secure_delete: 1,
  journal_size_limit: 0,
  // In memory.
  temp_store: 2,
};

function leaveNothingDeleted(client: Database.Database): void {
  for (const [setting, value] of Object.entries(LEAVE_NOTHING_DELETED)) {
    client.pragma(`${setting} = ${String(value)}`);
    if (client.pragma(setting, { simple: true }) === value) continue;
    // Only another build of SQLite than the one of the app could do that. The app tells people that
    // something is deleted, so it does not go on without a word when that is not so.
    throw new ProblemError(
      'APP-01',
      `SQLite does not take the setting ${setting}, so it could keep deleted data in its files. ` +
        'Nothing was changed. Install Unlisted again, with the SQLite that comes with it.',
    );
  }
}

/**
 * Moves every saved change from the log into the file, and empties the log. The deletion has been saved
 * by then, so nothing that goes wrong here may look as if it had failed.
 */
function takeOutDeleted(client: Database.Database, logger: Logger | undefined): void {
  const warn: Logger['warn'] = (...entry) => {
    try {
      logger?.warn(...entry);
    } catch {
      // There is nowhere left to report it.
    }
  };
  try {
    if (moveLogIntoFile(client)) return;
  } catch (error) {
    warn(
      'What was just deleted could not be taken out of the files of the database at once. It is ' +
        'deleted, but can still be in them until later changes, or until Unlisted stops',
      { problemCode: diskProblem(error) ?? 'APP-01', ...describeError(error) },
    );
    return;
  }
  warn(
    'Another program is using the database, so what was just deleted can still be in its files. ' +
      'It leaves them with later changes, or when Unlisted stops',
  );
}

/** False if another program was using the database, and SQLite could not do all of it. */
function moveLogIntoFile(client: Database.Database): boolean {
  const timeout = Number(client.pragma('busy_timeout', { simple: true }));
  // Otherwise the whole app would stand still until the other program is done, or for 5 seconds.
  client.pragma('busy_timeout = 0');
  try {
    // The first of its three numbers says whether something was in the way.
    return client.pragma('wal_checkpoint(TRUNCATE)', { simple: true }) === 0;
  } finally {
    client.pragma(`busy_timeout = ${String(timeout)}`);
  }
}

function migrateSafely(
  client: Database.Database,
  options: SqliteOptions,
  isSame: CompareCopies,
): string | undefined {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('sqlite');
  const plan = planMigrations(migrationsFolder, recordedMigrations(client));
  let backupFile: string | undefined;
  if (plan.pending.length > 0) {
    const taken = plan.newNames.filter(({ name }) => holderOf(client, name) !== 'nothing');
    if (taken.length > 0) throw namesTaken(plan, taken);
    // Read once, for the name of the copy and the record of the upgrade. If the clock is corrected
    // in between, two readings would hide that this copy is older by name than one made before it.
    const startedAt = options.clock.now();
    if (options.path !== IN_MEMORY && hasTables(client)) {
      backupFile = backUp(client, options.path, plan.version, startedAt, isSame, options.logger);
    }
    // SQLite changes most things by rebuilding the table. With foreign keys on, dropping the old
    // table would delete every row that refers to it, and the setting cannot change in a transaction.
    client.pragma('foreign_keys = OFF');
    const rows = versionRows(plan, options.appVersion, startedAt);
    applyMigrations(client, plan.pending, rows);
  } else {
    // Checked at every start, so that the app never runs on data that something else has broken.
    const broken = brokenReferences(client);
    if (broken.length > 0) {
      throw new ProblemError(
        'START-20',
        `The database has broken references in: ${broken.join(', ')}. ` +
          'Restore the backup taken before the last upgrade.',
      );
    }
  }
  client.pragma('foreign_keys = ON');
  return backupFile;
}

function hasTables(client: Database.Database): boolean {
  return client.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table'`).get() !== undefined;
}

/** The data, the history and the version number change together or not at all. */
function applyMigrations(
  client: Database.Database,
  steps: readonly MigrationStep[],
  rows: VersionRow[],
): void {
  let broken: string[] = [];
  const upgrade = client.transaction(() => {
    // Drizzle's own table, so that its tools can still read the history.
    client.exec(
      'CREATE TABLE IF NOT EXISTS __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)',
    );
    const record = client.prepare(
      'INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)',
    );
    for (const step of steps) {
      for (const statement of step.statements) runMigrationStatement(client, statement);
      record.run(step.hash, step.writtenAt);
    }
    // Its error is SQLite's own: these rows hold only version numbers and a time.
    if (rows.length > 0) drizzle(client).insert(schema.databaseVersion).values(rows).run();
    // Before the commit, so that everything above is undone.
    broken = brokenReferences(client);
    if (broken.length > 0) throw new Error('The upgrade would leave broken references');
  });
  try {
    upgrade.immediate();
  } catch (error) {
    if (broken.length === 0) throw error;
    // Everything is undone by now, so this is how the database was. An upgrade may repair such
    // references, so they are no reason to stop before it.
    const brokenBefore = brokenReferences(client);
    if (brokenBefore.length === 0) {
      throw new ProblemError(
        'START-20',
        `The upgrade would leave broken references in: ${broken.join(', ')}. It was undone, so ` +
          'the database is as it was. Run the version of Unlisted that you used before.',
      );
    }
    throw new ProblemError(
      'START-20',
      `The database already had broken references in: ${brokenBefore.join(', ')}. The upgrade was ` +
        'undone, so the database is as it was, but earlier versions of Unlisted refuse it too. ' +
        'Restore a backup from before the references broke; the copy made for this upgrade has them.',
    );
  }
}

function runMigrationStatement(client: Database.Database, statement: string): void {
  try {
    client.exec(statement);
  } catch (error) {
    // The statement works on stored data, which SQLite can quote.
    throw withoutValues(error, statement);
  }
}

const VERSION_TABLE = getTableConfig(schema.databaseVersion);

const HISTORY_TABLE = '__drizzle_migrations';
/** The columns that the app uses, as Drizzle and every version of the app make them. */
const HISTORY_COLUMNS: readonly Column[] = [
  { name: 'hash', type: 'text' },
  { name: 'created_at', type: 'numeric' },
];

function recordedMigrations(client: Database.Database): RecordedMigrations {
  const holder = holderOf(client, HISTORY_TABLE);
  // SQLite cannot give the columns of a view whose table is gone.
  const columns = holder === 'table' ? columnsOf(client, HISTORY_TABLE) : [];
  return {
    history: hasHistory(HISTORY_TABLE, holder, HISTORY_COLUMNS, columns)
      ? client
          .prepare<[], string>('SELECT hash FROM __drizzle_migrations ORDER BY created_at')
          .pluck()
          .all()
      : [],
    ...recordedVersions(client),
  };
}

/** Tables, views and indexes share their names, and SQLite ignores capitals in them. */
function holderOf(client: Database.Database, name: string): Holder {
  const holder = client
    .prepare<[string], { type: string; name: string }>(
      `SELECT type, name FROM sqlite_master WHERE name = ? COLLATE NOCASE AND type <> 'trigger'`,
    )
    .get(name);
  if (holder === undefined) return 'nothing';
  return holder.type === 'table' && holder.name === name ? 'table' : 'something-else';
}

function columnsOf(client: Database.Database, table: string): Column[] {
  return client.prepare<[string], Column>('SELECT name, type FROM pragma_table_info(?)').all(table);
}

function recordedVersions(
  client: Database.Database,
): Pick<RecordedMigrations, 'versions' | 'changedColumns'> {
  const holder = holderOf(client, VERSION_TABLE.name);
  if (holder === 'nothing') return { versions: 'absent', changedColumns: [] };
  if (holder === 'something-else') return { versions: 'name-taken', changedColumns: [] };
  const columns = columnsOf(client, VERSION_TABLE.name);
  const expected = VERSION_TABLE.columns.map((c) => ({ name: c.name, type: c.getSQLType() }));
  return {
    versions: columns.some(({ name }) => name === 'version')
      ? client.prepare<[]>('SELECT version FROM database_version ORDER BY version').pluck().all()
      : 'unreadable',
    changedColumns: changedColumns(expected, columns),
  };
}

/** Read without the schema, which would turn a damaged time into an invalid date. */
function recordedUpgrades(db: SqliteAppDatabase['db']): RecordedUpgrade[] {
  return db.all(sql`SELECT version, applied_at AS "appliedAt" FROM database_version`);
}

/** Takes away other users' access to something made earlier, for example a restored copy. */
function restrictToOwner(path: string): void {
  const mode = statSync(path, { throwIfNoEntry: false })?.mode;
  if (mode !== undefined && (mode & 0o077) !== 0) chmodSync(path, mode & 0o700);
}

/** The tables with a row that refers to one that is not there. */
function brokenReferences(client: Database.Database): string[] {
  return client
    .prepare<[], string>('SELECT DISTINCT "table" FROM pragma_foreign_key_check ORDER BY 1')
    .pluck()
    .all();
}
