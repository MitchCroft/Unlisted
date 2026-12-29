import type { Logger } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { PostgresQueryError } from './postgres-errors.js';

/** Where `synchronous_commit` can be set, by the names that Postgres has for it. The last one counts. */
const PLACES: Readonly<Record<string, string>> = {
  database: 'the database',
  user: 'the database user',
  'database user': 'the database user in this database',
  client: 'the connection, in the options of DATABASE_URL or in PGOPTIONS',
};

/**
 * Warns when Postgres may lose changes that it has confirmed. A lost change can be the start of a
 * job, which then runs again. The app starts all the same, also when the setting cannot be read.
 * Every connection of the app gets the same setting, unless somebody changes it while the app runs.
 */
export async function warnIfChangesCanBeLost<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
  logger: Logger,
): Promise<void> {
  let failure: Readonly<Record<string, string | undefined>> = {};
  try {
    const [found] = await db
      .select({ value: sql`setting`, source: sql<string>`source` })
      .from(sql`pg_catalog.pg_settings`)
      .where(sql`name = 'synchronous_commit'`);
    if (found !== undefined) {
      if (found.value === 'off') {
        logger.warn(
          'Postgres may lose its last changes when it crashes, because synchronous_commit is off. ' +
            'If the start of a job is lost, the job can run a second time, and brokers can be ' +
            `written to twice. It is off for ${PLACES[found.source] ?? 'the whole server'}. ` +
            'Set it to on there, and start the app again',
        );
      }
      return;
    }
  } catch (error) {
    failure =
      error instanceof PostgresQueryError
        ? { error: 'PostgresQueryError', code: error.code }
        : { error: 'unknown' };
  }
  logger.warn(
    'The Postgres setting synchronous_commit could not be read. Check that synchronous_commit is ' +
      'not off for the connection of Unlisted, or Postgres may lose its last changes when it ' +
      'crashes, and a job can run a second time',
    failure,
  );
}
