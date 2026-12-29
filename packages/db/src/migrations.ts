import { fileURLToPath } from 'node:url';
import { readMigrationFiles } from 'drizzle-orm/migrator';

export type Dialect = 'sqlite' | 'postgres';

export function migrationsFolderFor(dialect: Dialect): string {
  return fileURLToPath(new URL(`../migrations/${dialect}`, import.meta.url));
}

/**
 * How many migrations are waiting, given the hashes the database has recorded, oldest first.
 *
 * Migrations are forward-only, so what the database has recorded must be the start of the list this
 * version ships. Drizzle itself only compares dates: it would silently run old code on a newer
 * database, or skip a migration that was merged out of order.
 */
export function countPendingMigrations(
  migrationsFolder: string,
  applied: readonly string[],
): number {
  const known = readMigrationFiles({ migrationsFolder }).map((migration) => migration.hash);
  if (applied.some((hash, position) => hash !== known[position])) {
    throw new Error(
      'The database was migrated by a newer or different version of Unlisted. ' +
        'Run that version, or restore the backup taken before the upgrade.',
    );
  }
  return known.length - applied.length;
}
