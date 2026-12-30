import type { Logger } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { PostgresQueryError } from './postgres-errors.js';

/** Where `synchronous_commit` can be set, by the names that Postgres has for it. The last one counts. */
const PLACES: Readonly<Record<string, string>> = {
  global: 'all database users (ALTER ROLE ALL)',
  database: 'the database',
  user: 'the database user',
  'database user': 'the database user in this database',
  client: 'the connection, in the options of DATABASE_URL or in PGOPTIONS',
};

/** For the server's own setting, which Postgres does not look at again by itself. */
const WHOLE_SERVER = {
  place: 'the whole server',
  thenDo: 'let Postgres read its settings again or restart it, ',
};

/** A server that has just done the upgrade answers at once. The start must not wait for one that is gone. */
const LIMIT_MS = 5_000;

type Answer =
  | { readonly value: unknown; readonly source: string }
  | { readonly failure: Readonly<Record<string, unknown>> };

/**
 * Warns when Postgres may lose changes that it has confirmed. A lost change can be the start of a
 * job, which then runs again. The app starts all the same, also when the setting cannot be read.
 * Every connection of the app gets the same setting, unless somebody changes it while the app runs.
 *
 * After the time limit the question may still be waiting. Close the connection of `db` afterwards.
 */
export async function warnIfChangesCanBeLost<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
  logger: Logger,
  limitMs = LIMIT_MS,
): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<Answer>((resolve) => {
    timer = setTimeout(resolve, limitMs, { failure: { error: 'no answer in time', limitMs } });
  });
  const answer = await Promise.race([readSetting(db), timeUp]);
  clearTimeout(timer);
  if ('failure' in answer) {
    logger.warn(
      'The Postgres setting synchronous_commit could not be read. Check that synchronous_commit is ' +
        'not off for the connection of Unlisted, or Postgres may lose its last changes when it ' +
        'crashes, and a job can run a second time',
      answer.failure,
    );
  } else if (answer.value === 'off') {
    const place = PLACES[answer.source];
    logger.warn(
      'Postgres may lose its last changes when it crashes, because synchronous_commit is off. ' +
        'If the start of a job is lost, the job can run a second time, and brokers can be ' +
        `written to twice. It is off for ${place ?? WHOLE_SERVER.place}. Set it to on there, ` +
        `${place === undefined ? WHOLE_SERVER.thenDo : ''}and start the app again`,
    );
  }
}

/** Never fails, so that an answer after the time limit goes unnoticed, whatever it is. */
async function readSetting<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
): Promise<Answer> {
  try {
    const [found] = await db
      .select({ value: sql`setting`, source: sql<string>`source` })
      .from(sql`pg_catalog.pg_settings`)
      .where(sql`name = 'synchronous_commit'`);
    return found ?? { failure: {} };
  } catch (error) {
    const isClean = error instanceof PostgresQueryError;
    return {
      failure: isClean ? { error: 'PostgresQueryError', code: error.code } : { error: 'unknown' },
    };
  }
}
