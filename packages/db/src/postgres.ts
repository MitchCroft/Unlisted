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

export function connectPostgres(connectionString: string, logger: Logger): PostgresConnection {
  const pool = new pg.Pool({ connectionString });
  // Without a listener, losing an idle connection would stop the whole process.
  pool.on('error', () => {
    logger.warn('Lost an idle Postgres connection');
  });
  const db = drizzle(pool, { schema });
  return {
    db,
    exclusively: (work) =>
      work({ db, applyMigrations: (migrationsFolder) => migrate(db, { migrationsFolder }) }),
    close: () => pool.end(),
  };
}

/** Migrates the database if it has to change. On failure the connection is left for the caller. */
export async function preparePostgres(
  connection: PostgresConnection,
  options: PostgresPrepareOptions = {},
): Promise<PostgresAppDatabase> {
  const { db } = connection;
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('postgres');
  const applied = await appliedMigrations(db);
  if (countPendingMigrations(migrationsFolder, applied) > 0) {
    if (applied.length > 0) {
      if (options.backup === undefined) {
        throw new Error(
          'The Postgres database must be backed up before it is migrated, and no backup step is configured.',
        );
      }
      await options.backup();
    }
    await connection.exclusively((session) => session.applyMigrations(migrationsFolder));
  }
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
