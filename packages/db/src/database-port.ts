import pg from 'pg';
import { parseDatabaseUrl } from './open-database.js';

/**
 * The port that the driver connects to, which can also come from an option of the address or from `PGPORT`.
 * Undefined for a file of SQLite. Only for an address that `openDatabase` has taken: for any other, what
 * the driver throws can hold the address.
 */
export function databasePort(url: string): number | undefined {
  const target = parseDatabaseUrl(url);
  if (target.dialect === 'sqlite') return undefined;
  return new pg.Client({ connectionString: target.connectionString }).port;
}
