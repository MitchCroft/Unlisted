import { fileURLToPath } from 'node:url';
import { ProblemError } from '@unlisted/core';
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

const nameTaken = (name: string): ProblemError =>
  new ProblemError(
    'START-10',
    `The name ${name} is already used by something else in this database, such as a view, ` +
      `an index or a table spelled with capitals. Another program may have made it. ${OWN_DATABASE}`,
  );

/** For a database in which something has names that the plan needs. */
export function namesTaken({ version }: MigrationPlan, taken: readonly NewName[]): ProblemError {
  const list = (names: readonly NewName[]): string =>
    names
      .map(({ name }) => name)
      .sort()
      .join(', ');
  const tables = taken.filter(({ table }) => table === undefined);
  if (version === 0 && tables.length > 0) {
    return new ProblemError(
      'START-10',
      'Unlisted has to make its tables, but their names are already used in this database: ' +
        `${list(tables)}. If they are the tables of Unlisted, its migration history is gone. ` +
        `${RESTORE} If another program made them, use a database of its own for Unlisted.`,
    );
  }
  return new ProblemError(
    'START-10',
    'Unlisted has to make tables or indexes whose names are already used in this database: ' +
      `${list(taken)}. Another program may have made them. ${OWN_DATABASE}`,
  );
}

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
  throw new ProblemError(
    'START-10',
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

/** Something that the waiting steps make, whose name nothing may have yet. */
export interface NewName {
  readonly name: string;
  /** The table that an index is for. Absent for a table. */
  readonly table?: string;
}

export interface MigrationPlan {
  /** The version the database is now. 0 when no migration has run. */
  readonly version: number;
  readonly pending: readonly MigrationStep[];
  readonly newNames: readonly NewName[];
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
    throw new ProblemError(
      'START-10',
      'The migration history in this database does not begin with the first step of Unlisted, so ' +
        'another program that uses Drizzle, or a different version of Unlisted, may have made it. ' +
        OWN_DATABASE,
    );
  }
  if (versions === 'name-taken') throw nameTaken('database_version');
  if (versions === 'out-of-sight') {
    throw new ProblemError(
      'START-18',
      `This database has a migration history (migrations recorded: ${String(version)}), but Unlisted ` +
        'cannot see its table database_version. A table with that name is in a schema that is not in ' +
        'the search path of the connection, or that its Postgres user may not use. Correct the ' +
        `search path or the rights of the user. If it is not the table of Unlisted: ${RESTORE}`,
    );
  }
  if (versions === 'unreadable') {
    throw new ProblemError(
      'START-10',
      'The table database_version has no version column, so the version of this database cannot be ' +
        `read (migrations recorded: ${String(version)}; this app supports up to version ` +
        `${String(known.length)}). Another program may have made the table. ${OWN_DATABASE}`,
    );
  }
  // An empty table is refused too: this app never leaves one.
  const recorded =
    versions === 'absent' ? versions : versions.map(describeVersion).join(', ') || 'none';
  if (recorded !== (numbersUpTo(version).join(', ') || 'absent')) {
    throw new ProblemError(
      'START-10',
      `The database's version number does not match its migration history (versions recorded: ` +
        `${recorded}; migrations recorded: ${String(version)}). ` +
        // With all the columns it is the app's own table, so the history was changed or is gone.
        (changed.length === 0 ? RESTORE : OWN_DATABASE),
    );
  }
  if (version > known.length) {
    throw new ProblemError(
      'START-16',
      `This database is version ${String(version)}; this app supports up to version ` +
        `${String(known.length)}. It was migrated by a newer or different version of Unlisted. ` +
        'Run that version, or restore the backup taken before the upgrade.',
    );
  }
  if (history.some((hash, position) => hash !== known[position]?.hash)) {
    throw new ProblemError(
      'START-16',
      `This database is version ${String(version)}, reached by different steps from the ones this ` +
        `app has, which supports up to version ${String(known.length)}. It was migrated by a ` +
        'newer or different version of Unlisted. ' +
        'Run that version, or restore the backup taken before the upgrade.',
    );
  }
  // Last, because a newer version may have changed the table itself, and that is what to say then.
  if (changed.length > 0) {
    throw new ProblemError(
      'START-10',
      `The table database_version has been changed (columns: ${changed.join(', ')}), so an upgrade ` +
        `could not be recorded in it. ${RESTORE}`,
    );
  }
  const steps = known.map((migration) => ({
    statements: migration.sql,
    hash: migration.hash,
    writtenAt: migration.folderMillis,
  }));
  const pending = steps.slice(version);
  return { version, pending, newNames: newNames(steps.slice(0, version), pending) };
}

/**
 * Leaves out names that may be free by the time they are needed, because an upgrade that would work
 * must not be refused: those the app has had before, also by a rename, and those that an earlier
 * waiting step drops. An index goes with its table, whoever made it, so none is looked for after that.
 */
function newNames(applied: readonly MigrationStep[], pending: readonly MigrationStep[]): NewName[] {
  const namesAfter = (words: string, statement: string): string[] =>
    [
      ...statement.matchAll(
        new RegExp(`\\b(?:${words})\\s+(?:IF (?:NOT )?EXISTS\\s+)?["\`]?(\\w+)`, 'gi'),
      ),
    ].flatMap((match) => match[1] ?? []);
  const statementsOf = (steps: readonly MigrationStep[]): string[] =>
    steps.flatMap(({ statements }) => statements);
  const mayBeFree = new Set(
    statementsOf(applied).flatMap((one) => namesAfter('TABLE|INDEX|CONSTRAINT|TO', one)),
  );
  // Not with IF NOT EXISTS, which accepts what is there.
  const making = /^\s*CREATE (?:TABLE ["`](\w+)|(?:UNIQUE )?INDEX ["`](\w+)["`] ON ["`](\w+))/;
  const dropped = new Set<string>();
  const found: NewName[] = [];
  for (const statement of statementsOf(pending)) {
    const [, newTable, index, table] = making.exec(statement) ?? [];
    const name = newTable ?? index;
    if (name !== undefined && !mayBeFree.has(name) && !dropped.has(table ?? '')) {
      found.push(table === undefined ? { name } : { name, table });
      mayBeFree.add(name);
    }
    for (const gone of namesAfter('DROP (?:TABLE|INDEX)', statement)) {
      mayBeFree.add(gone);
      dropped.add(gone);
    }
  }
  return found;
}

/**
 * For a program that only uses a database, which the app itself makes and brings up to date. It refuses the
 * one that the app would still have to change.
 */
export function refuseUnlessUpToDate({ version, pending }: MigrationPlan): void {
  if (pending.length === 0) return;
  throw new ProblemError(
    'START-10',
    version === 0
      ? 'There are no tables of Unlisted in this database. Nothing was changed. Use the settings of ' +
          'the app. If it has never run yet, start it: it makes them'
      : `This database is version ${String(version)}, and this version of Unlisted uses version ` +
          `${String(version + pending.length)}. Nothing was changed. Start this version of Unlisted, ` +
          'which brings the database up to date, and wait until it runs',
  );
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
