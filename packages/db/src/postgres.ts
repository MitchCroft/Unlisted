import type { AccessRepository } from '@unlisted/core';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { migrationsFolderFor } from './migrations.js';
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
  readonly applyMigrations: (migrationsFolder: string) => Promise<void>;
  readonly close: () => Promise<void>;
}

export interface PostgresPrepareOptions {
  readonly migrationsFolder?: string;
  readonly backup?: () => Promise<void>;
}

export async function preparePostgres(
  connection: PostgresConnection,
  options: PostgresPrepareOptions = {},
): Promise<PostgresAppDatabase> {
  await connection.applyMigrations(options.migrationsFolder ?? migrationsFolderFor('postgres'));
  return {
    dialect: 'postgres',
    db: connection.db,
    schema,
    accessRepository: {
      findOwner: () => Promise.resolve(undefined),
      findGrant: () => Promise.resolve(undefined),
    },
    close: connection.close,
  };
}
