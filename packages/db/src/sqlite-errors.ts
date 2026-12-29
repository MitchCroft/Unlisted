import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

/** Not written yet: the tests beside this show what it has to do. */
export function keepValuesOutOfErrors<Schema extends Record<string, unknown>>(
  db: BetterSQLite3Database<Schema>,
): void {
  void db;
}
