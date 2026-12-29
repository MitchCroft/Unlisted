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
  /** The numbers in `database_version`, lowest first. Empty when there is no such table. */
  readonly versions: readonly number[];
}

export interface MigrationStep {
  /** The version of the database once this step is done. */
  readonly version: number;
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
const FIRST_NUMBERED_VERSION = 2;

const numbersUpTo = (version: number): number[] =>
  version < FIRST_NUMBERED_VERSION ? [] : Array.from({ length: version }, (_, i) => i + 1);

/**
 * Works out which migrations are waiting. The version of a database is how many have run.
 *
 * Migrations are forward-only, so what the database has recorded must be the start of the list this
 * version of the app ships. Anything else is refused, because running old code on a newer database,
 * or skipping a migration that was merged out of order, could damage the data without a sign.
 */
export function planMigrations(
  migrationsFolder: string,
  { history, versions }: RecordedMigrations,
): MigrationPlan {
  const version = history.length;
  if (versions.join() !== numbersUpTo(version).join()) {
    throw new Error(
      `The database's version number does not match its migration history (versions recorded: ` +
        `${versions.join(', ') || 'none'}; migrations recorded: ${String(version)}). ` +
        'Restore a backup.',
    );
  }
  const known = readMigrationFiles({ migrationsFolder });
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
  return {
    version,
    pending: known.slice(version).map((migration, position) => ({
      version: version + position + 1,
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
