import { ProblemError } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { keepValuesOutOfErrors } from './postgres-errors.js';

/**
 * How often to ask. The first time is enough when nobody else uses the pooler. The others are for one
 * that is busy, where a session can go to somebody else between two questions.
 */
const ROUNDS = 5;

/**
 * Refuses a pooler that gives a session of the server to another connection after each transaction. The
 * lock for a start would then stay on a session that lives on, and the next start would wait for ever.
 *
 * Two connections ask which process of the server they talk to. Without such a pooler, each one always has
 * the same process, and never that of the other.
 */
export async function checkSessions(connect: () => Promise<pg.PoolClient>): Promise<void> {
  const first = await connect();
  // Without a second one, there is no such pooler: it would have had a session for it, because the first
  // one is not in a transaction. Whatever needs a second one later says why there is none.
  const second = await connect().catch(() => undefined);
  let passed = false;
  try {
    if (second !== undefined) await compare(first, second);
    passed = true;
  } finally {
    // The start goes on with the first one. A server that allows only one would otherwise still count it.
    first.release(!passed);
    second?.release(true);
  }
}

async function compare(first: pg.PoolClient, second: pg.PoolClient): Promise<void> {
  let own: number | undefined;
  let other: number | undefined;
  for (let round = 0; round < ROUNDS; round += 1) {
    // The first one asks twice in a row. If both asked in turn, a pooler that gives out two sessions in
    // turn would always give them the same ones.
    const now = await processOf(first);
    const again = await processOf(first);
    const ofSecond = await processOf(second);
    own ??= now;
    other ??= ofSecond;
    if (now !== own || again !== own || ofSecond !== other || other === own) {
      throw new ProblemError(
        'START-21',
        'A pooler between Unlisted and Postgres, such as PgBouncer, gives the connections of Unlisted ' +
          'another session of the server after each transaction. Unlisted cannot work with that. Set ' +
          'pool_mode = session for its database, or connect to Postgres directly',
      );
    }
  }
}

async function processOf(client: pg.PoolClient): Promise<number | undefined> {
  const db = drizzle(client);
  keepValuesOutOfErrors(db);
  const { rows } = await db.execute<{ process: number }>(sql`select pg_backend_pid() as process`);
  return rows[0]?.process;
}
