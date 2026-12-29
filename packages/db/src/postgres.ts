import type { AccessRepository, Logger } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { PostgresAccessRepository } from './access/postgres-access-repository.js';
import { countPendingMigrations, migrationsFolderFor } from './migrations.js';
import * as schema from './schema/postgres.js';

export type PostgresDatabase = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface PostgresAppDatabase {
  readonly dialect: 'postgres';
  readonly db: PostgresDatabase;
  readonly schema: typeof schema;
  readonly accessRepository: AccessRepository;
  readonly close: () => Promise<void>;
}

/** A connected client. The driver is chosen by the caller, so tests can use an in-process Postgres. */
export interface PostgresConnection {
  readonly db: PostgresDatabase;
  /**
   * Runs one piece of work at a time, across every process that uses the database, on a session that
   * holds the lock. The lock goes with the session, so a crash cannot leave it behind.
   */
  readonly exclusively: <T>(work: (session: MigrationSession) => Promise<T>) => Promise<T>;
  readonly close: () => Promise<void>;
}

export interface MigrationSession {
  readonly db: PostgresDatabase;
  readonly applyMigrations: (migrationsFolder: string) => Promise<void>;
}

export interface PostgresPrepareOptions {
  /** Defaults to the migrations this package ships. Tests add later ones. */
  readonly migrationsFolder?: string;
  /**
   * Takes a backup, and resolves only once it is complete. The app cannot copy a Postgres server's
   * data itself, so without this step a database that already holds data is not migrated.
   */
  readonly backup?: () => Promise<void>;
}

/** Any fixed number will do, as long as every version of the app uses the same one. */
const START_LOCK = 7_112_026;

export function connectPostgres(connectionString: string, logger: Logger): PostgresConnection {
  const pool = new pg.Pool({ connectionString });
  // Without a listener, losing an idle connection would stop the whole process.
  const reportLoss = (): void => {
    logger.warn('Lost a Postgres connection');
  };
  pool.on('error', reportLoss);
  const db = drizzle(pool, { schema });
  return {
    db,
    exclusively: async (work) => {
      const client = await pool.connect();
      // The pool only listens while a connection is idle; a failed query reports the loss itself.
      client.on('error', reportLoss);
      try {
        await client.query('SELECT pg_advisory_lock($1)', [START_LOCK]);
        const session = drizzle(client, { schema });
        return await work({
          db: session,
          applyMigrations: (migrationsFolder) => migrate(session, { migrationsFolder }),
        });
      } finally {
        // Closing the session, rather than returning it to the pool, is what frees the lock.
        client.release(true);
      }
    },
    close: () => pool.end(),
  };
}

/** Migrates the database if it has to change. On failure the connection is left for the caller. */
export async function preparePostgres(
  connection: PostgresConnection,
  options: PostgresPrepareOptions = {},
): Promise<PostgresAppDatabase> {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('postgres');
  // The history is read inside the lock, so a start that had to wait sees what the other one did.
  await connection.exclusively(async ({ db, applyMigrations }) => {
    if (countPendingMigrations(migrationsFolder, await appliedMigrations(db)) === 0) return;
    if (await holdsData(db)) {
      if (options.backup === undefined) {
        throw new Error(
          'The Postgres database must be backed up before it is migrated, and no backup step is configured.',
        );
      }
      await options.backup();
    }
    await applyMigrations(migrationsFolder);
  });
  const { db } = connection;
  return {
    dialect: 'postgres',
    db,
    schema,
    accessRepository: new PostgresAccessRepository(db),
    close: connection.close,
  };
}

async function appliedMigrations(db: PostgresDatabase): Promise<string[]> {
  const migrations = sql`drizzle.__drizzle_migrations`;
  const [table] = await db
    .select({
      exists: sql<boolean>`to_regclass('drizzle.__drizzle_migrations') is not null`,
    })
    .from(sql`(select 1) as one`);
  if (table?.exists !== true) return [];
  const rows = await db
    .select({ hash: sql<string>`hash` })
    .from(migrations)
    .orderBy(sql`created_at`);
  return rows.map((row) => row.hash);
}

/**
 * Whether there is any table except the migration history, which is left behind empty when the very
 * first migration fails. Tables that belong to something else count too.
 */
async function holdsData(db: PostgresDatabase): Promise<boolean> {
  const rows = await db
    .select({ name: sql<string>`tablename` })
    .from(sql`pg_catalog.pg_tables`)
    .where(
      sql`schemaname not in ('pg_catalog', 'information_schema')
        and (schemaname, tablename) <> ('drizzle', '__drizzle_migrations')`,
    )
    .limit(1);
  return rows.length > 0;
}
