import { ProblemError, describeError, type Logger, type ProblemCode } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { keepValuesOutOfErrors } from './postgres-errors.js';

/**
 * How many connections to compare. Several poolers can share one address and know nothing of each other.
 * As long as there are fewer of them than connections, two connections meet at the same one. With more
 * poolers than that, each connection can be alone at one, and then nothing is noticed.
 */
const CONNECTIONS = 4;

/**
 * How often to ask. The first time is enough when nobody else uses the pooler. The others are for one
 * that is busy, where a session can go to somebody else between two questions.
 */
const ROUNDS = 5;

const NO_CONNECTION: ProblemCode = 'DATABASE-02';

/**
 * Refuses a pooler that gives a session of the server to another connection after each transaction. The
 * lock for a start would then stay on a session that lives on, and the next start would wait for ever.
 *
 * Several connections ask which process of the server they talk to. Without such a pooler, each one always
 * has the same process, and never that of another.
 */
export async function checkSessions(
  connect: () => Promise<pg.PoolClient>,
  connectOther: () => Promise<pg.PoolClient>,
  logger: Logger,
): Promise<void> {
  const first = await connect();
  // Together, so that a pool that is too small makes a start wait only once.
  const tries = await Promise.allSettled(Array.from({ length: CONNECTIONS - 1 }, connectOther));
  const others = tries.flatMap((one) => (one.status === 'fulfilled' ? [one.value] : []));
  let passed = false;
  try {
    await compare([first, ...others]);
    passed = true;
  } finally {
    // The start goes on with the first one. A server that allows only a few would otherwise still count it.
    first.release(!passed);
    for (const other of others) other.release(true);
  }
  // No reason to stop: the app works also where there is no room for so many at the moment.
  const missing = tries.find((one) => one.status === 'rejected');
  if (missing !== undefined) warnOfTooFew(logger, 1 + others.length, missing.reason);
}

async function compare(clients: readonly pg.PoolClient[]): Promise<void> {
  const owners = new Map<number | undefined, pg.PoolClient>();
  let order = clients;
  for (let round = 0; round < ROUNDS; round += 1) {
    for (const client of order) {
      const process = await processOf(client);
      const isNew = !owners.has(process);
      if (isNew ? round > 0 : owners.get(process) !== client) {
        throw new ProblemError(
          'START-21',
          'A pooler between Unlisted and Postgres, such as PgBouncer, gives the connections of Unlisted ' +
            'another session of the server after each transaction. Unlisted cannot work with that. Set ' +
            'pool_mode = session for its database, or connect to Postgres directly',
        );
      }
      owners.set(process, client);
    }
    // Each round goes in the opposite order. So of the connections at one pooler, the last one asks it
    // twice in a row. In the same order, a pooler that gives out two sessions in turn would always give
    // two connections the same ones.
    order = order.toReversed();
  }
}

async function processOf(client: pg.PoolClient): Promise<number | undefined> {
  const db = drizzle(client);
  keepValuesOutOfErrors(db);
  const { rows } = await db.execute<{ process: number }>(sql`select pg_backend_pid() as process`);
  return rows[0]?.process;
}

function warnOfTooFew(logger: Logger, opened: number, why: unknown): void {
  logger.warn(
    `A start compares ${String(CONNECTIONS)} connections to Postgres, to notice a pooler in the wrong ` +
      'mode. It did not get all of them, so it may have waited for them, and may have missed such a ' +
      'pooler. Unlisted uses up to 10 at the same time: check how many Postgres, or a pooler such as ' +
      'PgBouncer, allows for it',
    { problemCode: NO_CONNECTION, opened, ...fieldsOf(why) },
  );
}

const fieldsOf = (why: unknown): Readonly<Record<string, string>> =>
  why instanceof ProblemError ? { ...why.origin, reason: why.message } : describeError(why);
