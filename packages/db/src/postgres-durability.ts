import type { Logger, ProblemCode } from '@unlisted/core';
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

/** Everything else is set for the server. The other two settings can only be set there. */
const WHOLE_SERVER = 'the whole server';

/** A server that has just done the upgrade answers at once. The start must not wait for one that is gone. */
const LIMIT_MS = 5_000;

const CAN_LOSE_CHANGES: ProblemCode = 'DATABASE-03';

interface Setting {
  readonly name: string;
  readonly value: unknown;
  readonly source: string;
}

type Answer =
  | { readonly settings: readonly Setting[] }
  | { readonly failure: Readonly<Record<string, unknown>> };

/**
 * Warns when Postgres may lose changes that it has confirmed. A lost change can be the start of a
 * job, which then runs again. The app starts all the same, also when the settings cannot be read.
 * Every connection of the app gets the same settings, unless somebody changes them while the app runs.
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
  const answer = await Promise.race([readSettings(db), timeUp]);
  clearTimeout(timer);
  if ('failure' in answer) {
    logger.warn(
      'The Postgres settings synchronous_commit, fsync and full_page_writes could not be read. ' +
        'Check that none of them is off for the connection of Unlisted, or Postgres may lose its ' +
        'last changes when it crashes, and a job can run a second time',
      { problemCode: CAN_LOSE_CHANGES, ...answer.failure },
    );
    return;
  }
  const off = answer.settings.filter(({ value }) => value === 'off');
  if (off.length > 0) logger.warn(warningFor(off), { problemCode: CAN_LOSE_CHANGES });
}

function warningFor(off: readonly Setting[]): string {
  const places = new Map<string, string[]>();
  for (const { name, source } of off) {
    const place = PLACES[source] ?? WHOLE_SERVER;
    places.set(place, [...(places.get(place) ?? []), name]);
  }
  const where = [...places].map(
    ([place, names]) =>
      `${names.join(' and ')} ${names.length === 1 ? 'is' : 'are'} off for ${place}`,
  );
  const canDamage = off.some(({ name }) => name !== 'synchronous_commit');
  return (
    (canDamage
      ? 'Postgres may lose changes or damage the whole database when its machine crashes'
      : 'Postgres may lose its last changes when it crashes') +
    `, because ${where.join(', and ')}. If the start of a job is lost, the job can run a second ` +
    `time, and brokers can be written to twice. Set ${off.length === 1 ? 'it' : 'them'} to on there, ` +
    // Postgres does not look at the settings of the server again by itself.
    (places.has(WHOLE_SERVER) ? 'let Postgres read its settings again or restart it, ' : '') +
    'and start the app again' +
    (canDamage
      ? '. Some providers turn fsync or full_page_writes off because their storage does not need ' +
        'them. A file system such as ZFS needs fsync, but not full_page_writes. Leave off only what ' +
        'yours does not need'
      : '')
  );
}

/** Never fails, so that an answer after the time limit goes unnoticed, whatever it is. */
async function readSettings<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
): Promise<Answer> {
  try {
    const settings = await db
      .select({ name: sql<string>`name`, value: sql`setting`, source: sql<string>`source` })
      .from(sql`pg_catalog.pg_settings`)
      .where(sql`name in ('synchronous_commit', 'fsync', 'full_page_writes')`)
      .orderBy(sql`name = 'synchronous_commit' desc`, sql`name`);
    return settings.length === 3 ? { settings } : { failure: {} };
  } catch (error) {
    const isClean = error instanceof PostgresQueryError;
    return {
      failure: isClean ? { error: 'PostgresQueryError', code: error.code } : { error: 'unknown' },
    };
  }
}
