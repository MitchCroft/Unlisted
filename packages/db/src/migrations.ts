import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';

export type Dialect = 'sqlite' | 'postgres';

export function migrationsFolderFor(dialect: Dialect): string {
  return fileURLToPath(new URL(`../migrations/${dialect}`, import.meta.url));
}

/** What a database says about itself. */
export interface RecordedMigrations {
  /** The hash of each migration that has run, oldest first. */
  readonly history: readonly string[];
  /**
   * What `database_version` holds as versions, lowest first. Another program may have made the table,
   * so they need not be numbers. `absent` when nothing has that name, `out-of-sight` when only a
   * schema that the connection does not look in has it, `name-taken` when something that is not the
   * app's table has it, and `unreadable` when the table has no `version` column.
   */
  readonly versions: readonly unknown[] | 'absent' | 'out-of-sight' | 'name-taken' | 'unreadable';
  /** The app's columns of `database_version` that are missing or have another type. */
  readonly changedColumns: readonly string[];
}

export interface Column {
  readonly name: string;
  readonly type: string;
}

/** The names of the expected columns that are not there with the same type. */
export function changedColumns(expected: readonly Column[], found: readonly Column[]): string[] {
  // The two sides differ in capitals and spaces: `timestamp (3)` in a migration is `timestamp(3)`.
  const plain = (type: string): string => type.toLowerCase().replaceAll(' ', '');
  const types = new Map(found.map(({ name, type }) => [name, plain(type)]));
  return expected.filter(({ name, type }) => types.get(name) !== plain(type)).map((c) => c.name);
}

/** For something that another program may have made. */
const OWN_DATABASE =
  'Use a database of its own for Unlisted, or restore a backup if no other program uses this one.';

/** For something of the app. On Postgres, the database can also hold the data of other programs. */
export const RESTORE =
  'Restore a backup, into a database of its own if another program uses this one too.';

const nameTaken = (name: string): Error =>
  new Error(
    `The name ${name} is already used by something else in this database, such as a view, ` +
      `an index or a table spelled with capitals. Another program may have made it. ${OWN_DATABASE}`,
  );

/** For a database without a history in which something has the names of the app's tables. */
export const tableNamesTaken = (names: readonly string[]): Error =>
  new Error(
    'Unlisted has to make its tables, but their names are already used in this database: ' +
      `${names.join(', ')}. If they are the tables of Unlisted, its migration history is gone. ` +
      `${RESTORE} If another program made them, use a database of its own for Unlisted.`,
  );

/** What has a name in the database. Only a `table` can be read and added to. */
export type Holder = 'nothing' | 'table' | 'something-else';

/**
 * Whether there is a migration history to read. Refuses one that cannot be read or added to. That is
 * never one that the app made: Drizzle and every version of the app make it with the same columns.
 */
export function hasHistory(
  name: string,
  holder: Holder,
  expected: readonly Column[],
  found: readonly Column[],
): boolean {
  if (holder === 'nothing') return false;
  if (holder === 'something-else') throw nameTaken(name);
  const problems = changedColumns(expected, found).map((column) =>
    found.some((one) => one.name === column)
      ? `${column} has another type`
      : `${column} is missing`,
  );
  if (problems.length === 0) return true;
  throw new Error(
    `The table ${name}, which holds the migration history, cannot be used (${problems.join(', ')}). ` +
      `Another program may have made or changed it. ${OWN_DATABASE}`,
  );
}

export interface MigrationStep {
  readonly statements: readonly string[];
  readonly hash: string;
  /** When the migration was written, which is what Drizzle keeps in the history. */
  readonly writtenAt: number;
}

export interface MigrationPlan {
  /** The version the database is now. 0 when no migration has run. */
  readonly version: number;
  readonly pending: readonly MigrationStep[];
}

export interface VersionRow {
  readonly version: number;
  readonly appVersion: string | null;
  readonly appliedAt: Date | null;
}

/** The migration that adds `database_version`. A database from before it has only the history. */
export const FIRST_NUMBERED_VERSION = 2;

const numbersUpTo = (version: number): number[] =>
  version < FIRST_NUMBERED_VERSION ? [] : Array.from({ length: version }, (_, i) => i + 1);

/** Anything but a number may be another program's data, so it is not repeated in a message. */
const describeVersion = (value: unknown): string =>
  Number.isInteger(value) ? String(value) : 'not a whole number';

/**
 * Works out which migrations are waiting. The version of a database is how many have run.
 *
 * Migrations are forward-only, so what the database has recorded must be the start of the list this
 * version of the app ships. Anything else is refused, because running old code on a newer database,
 * or skipping a migration that was merged out of order, could damage the data without a sign.
 */
export function planMigrations(
  migrationsFolder: string,
  { history, versions, changedColumns: changed }: RecordedMigrations,
): MigrationPlan {
  const version = history.length;
  const known = readMigrationFiles({ migrationsFolder });
  if (version > 0 && history[0] !== known[0]?.hash) {
    throw new Error(
      'The migration history in this database does not begin with the first step of Unlisted, so ' +
        'another program that uses Drizzle, or a different version of Unlisted, may have made it. ' +
        OWN_DATABASE,
    );
  }
  if (versions === 'name-taken') throw nameTaken('database_version');
  if (versions === 'out-of-sight') {
    throw new Error(
      `This database has a migration history (migrations recorded: ${String(version)}), but Unlisted ` +
        'cannot see its table database_version. A table with that name is in a schema that is not in ' +
        'the search path of the connection, or that its Postgres user may not use. Correct the ' +
        `search path or the rights of the user. If it is not the table of Unlisted: ${RESTORE}`,
    );
  }
  if (versions === 'unreadable') {
    throw new Error(
      'The table database_version has no version column, so the version of this database cannot be ' +
        `read (migrations recorded: ${String(version)}; this app supports up to version ` +
        `${String(known.length)}). Another program may have made the table. ${OWN_DATABASE}`,
    );
  }
  // An empty table is refused too: this app never leaves one.
  const recorded =
    versions === 'absent' ? versions : versions.map(describeVersion).join(', ') || 'none';
  if (recorded !== (numbersUpTo(version).join(', ') || 'absent')) {
    throw new Error(
      `The database's version number does not match its migration history (versions recorded: ` +
        `${recorded}; migrations recorded: ${String(version)}). ` +
        // With all the columns it is the app's own table, so the history was changed or is gone.
        (changed.length === 0 ? RESTORE : OWN_DATABASE),
    );
  }
  if (version > known.length) {
    throw new Error(
      `This database is version ${String(version)}; this app supports up to version ` +
        `${String(known.length)}. It was migrated by a newer or different version of Unlisted. ` +
        'Run that version, or restore the backup taken before the upgrade.',
    );
  }
  if (history.some((hash, position) => hash !== known[position]?.hash)) {
    throw new Error(
      `This database is version ${String(version)}, reached by different steps from the ones this ` +
        `app has, which supports up to version ${String(known.length)}. It was migrated by a ` +
        'newer or different version of Unlisted. ' +
        'Run that version, or restore the backup taken before the upgrade.',
    );
  }
  // Last, because a newer version may have changed the table itself, and that is what to say then.
  if (changed.length > 0) {
    throw new Error(
      `The table database_version has been changed (columns: ${changed.join(', ')}), so an upgrade ` +
        `could not be recorded in it. ${RESTORE}`,
    );
  }
  return {
    version,
    pending: known.slice(version).map((migration) => ({
      statements: migration.sql,
      hash: migration.hash,
      writtenAt: migration.folderMillis,
    })),
  };
}

/** The rows to add to `database_version` in the transaction that runs the plan. */
export function versionRows(
  { version, pending }: MigrationPlan,
  appVersion: string,
  appliedAt: Date,
): VersionRow[] {
  const alreadyNumbered = numbersUpTo(version).length;
  return numbersUpTo(version + pending.length)
    .slice(alreadyNumbered)
    .map((number) =>
      number > version
        ? { version: number, appVersion, appliedAt }
        : { version: number, appVersion: null, appliedAt: null },
    );
}
