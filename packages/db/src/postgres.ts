import type { AccessRepository, Clock, Logger } from '@unlisted/core';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig, type PgDatabase, type PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { PostgresAccessRepository } from './access/postgres-access-repository.js';
import {
  changedColumns,
  migrationsFolderFor,
  planMigrations,
  versionRows,
  type Column,
  type MigrationStep,
  type RecordedMigrations,
  type VersionRow,
} from './migrations.js';
import { connectionTimeout, keepValuesOutOfErrors } from './postgres-errors.js';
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
}

export interface PostgresPrepareOptions {
  readonly clock: Clock;
  /** Recorded with each migration this start applies. */
  readonly appVersion: string;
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

/**
 * How long to wait for a connection: for the server to answer, or for one that is in use to come free.
 * It does not limit queries, migrations, or the wait for another start to finish.
 */
const CONNECTION_LIMIT_MS = 30_000;

/**
 * How long a connection may be quiet before the system checks whether the other side still answers,
 * so that a query does not wait for a server that is gone. It does not limit a slow query: a server
 * that is still working answers the check.
 */
const KEEP_ALIVE_AFTER_MS = 30_000;

type ConnectCallback = Parameters<pg.Pool['connect']>[0];

/** Every query and transaction gets its connection through `connect`, also inside the driver. */
class LimitedPool extends pg.Pool {
  constructor(
    connectionString: string,
    private readonly limitMs: number,
  ) {
    super({
      connectionString,
      connectionTimeoutMillis: limitMs,
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEP_ALIVE_AFTER_MS,
    });
  }

  override connect(): Promise<pg.PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<pg.PoolClient> | undefined {
    if (callback === undefined) {
      return super.connect().catch((error: unknown) => {
        throw this.explain(error);
      });
    }
    super.connect((error, client, done) => {
      callback(error && this.explain(error), client, done);
    });
    return undefined;
  }

  /** The driver tells its time limits apart from other failures only by their messages. */
  private explain<Failure>(error: Failure): Failure | Error {
    const message = error instanceof Error ? error.message : undefined;
    if (message === 'Connection terminated due to connection timeout') {
      return connectionTimeout('no connection to Postgres', this.limitMs);
    }
    if (message === 'timeout exceeded when trying to connect') {
      return connectionTimeout('no free connection to Postgres', this.limitMs);
    }
    return error;
  }
}

/** Tests pass a shorter limit. */
export function connectPostgres(
  connectionString: string,
  logger: Logger,
  connectionLimitMs = CONNECTION_LIMIT_MS,
): PostgresConnection {
  const pool = new LimitedPool(connectionString, connectionLimitMs);
  // Losing a connection that has no listener would stop the whole process. The pool only listens while
  // a connection is idle, so each one gets a listener for as long as it lives.
  pool.on('connect', (client) => {
    let reported = false;
    client.on('error', () => {
      // One loss can show twice: as the server's last message, and as the end of the connection.
      if (!reported) logger.warn('Lost a Postgres connection');
      reported = true;
    });
  });
  // The pool repeats what the listener above has reported.
  pool.on('error', () => undefined);
  const db = drizzle(pool, { schema });
  // Drizzle's own version never gives the connection back when `begin` fails, so the pool runs out.
  db._.session.transaction = async (work, config) => {
    const client = await pool.connect();
    let succeeded = false;
    try {
      const result = await drizzle(client, { schema }).transaction(work, config);
      succeeded = true;
      return result;
    } finally {
      // After a failure the connection may be lost without the driver knowing it yet, so it is closed.
      // The pool does the same after a failed query.
      client.release(!succeeded);
    }
  };
  return {
    db,
    exclusively: async (work) => {
      const client = await pool.connect();
      try {
        const session = drizzle(client, { schema });
        keepValuesOutOfErrors(session);
        await session.execute(sql`SELECT pg_advisory_lock(${START_LOCK})`);
        return await work({ db: session });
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
  options: PostgresPrepareOptions,
): Promise<PostgresAppDatabase> {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('postgres');
  // The history is read inside the lock, so a start that had to wait sees what the other one did.
  await connection.exclusively(async ({ db }) => {
    keepValuesOutOfErrors(db);
    const plan = planMigrations(migrationsFolder, await recordedMigrations(db));
    if (plan.pending.length === 0) return;
    if (await hasAnyTable(db)) {
      if (options.backup === undefined) {
        throw new Error(
          'The Postgres database must be backed up before it is migrated, and no backup step is configured.',
        );
      }
      await options.backup();
    }
    const rows = versionRows(plan, options.appVersion, options.clock.now());
    await applyMigrations(db, plan.pending, rows);
  });
  const { db } = connection;
  keepValuesOutOfErrors(db);
  return {
    dialect: 'postgres',
    db,
    schema,
    accessRepository: new PostgresAccessRepository(db),
    close: connection.close,
  };
}

/** The data, the history and the version number change together or not at all. */
async function applyMigrations(
  db: PostgresDatabase,
  steps: readonly MigrationStep[],
  rows: VersionRow[],
): Promise<void> {
  await db.transaction(async (transaction) => {
    // Drizzle's own table, so that its tools can still read the history.
    await transaction.execute('CREATE SCHEMA IF NOT EXISTS drizzle');
    await transaction.execute(
      'CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint)',
    );
    for (const step of steps) {
      for (const statement of step.statements) await transaction.execute(statement);
      await transaction.execute(
        sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${step.hash}, ${step.writtenAt})`,
      );
    }
    if (rows.length > 0) await transaction.insert(schema.databaseVersion).values(rows);
  });
}

async function recordedMigrations(db: PostgresDatabase): Promise<RecordedMigrations> {
  const history = (await hasTable(db, 'drizzle.__drizzle_migrations'))
    ? await db
        .select({ hash: sql<string>`hash` })
        .from(sql`drizzle.__drizzle_migrations`)
        .orderBy(sql`created_at`)
    : [];
  return { history: history.map((row) => row.hash), ...(await recordedVersions(db)) };
}

async function recordedVersions(
  db: PostgresDatabase,
): Promise<Pick<RecordedMigrations, 'versions' | 'changedColumns'>> {
  const [holder] = await db
    .select({ kind: sql<string>`relkind` })
    .from(sql`pg_catalog.pg_class`)
    .where(sql`oid = to_regclass('database_version')`);
  if (holder === undefined) return { versions: 'absent', changedColumns: [] };
  // An index, for example. Tables, also partitioned or foreign ones, and views can be read.
  if (!['r', 'p', 'f', 'v'].includes(holder.kind)) {
    return { versions: 'name-taken', changedColumns: [] };
  }
  const columns: Column[] = await db
    .select({
      name: sql<string>`attname`,
      type: sql<string>`format_type(atttypid, atttypmod)`,
    })
    .from(sql`pg_catalog.pg_attribute`)
    .where(sql`attrelid = to_regclass('database_version') and attnum > 0 and not attisdropped`);
  const { databaseVersion } = schema;
  const expected = getTableConfig(databaseVersion).columns.map((column) => ({
    name: column.name,
    type: column.getSQLType(),
  }));
  const changed = changedColumns(expected, columns);
  if (!columns.some(({ name }) => name === 'version')) {
    return { versions: 'unreadable', changedColumns: changed };
  }
  const rows = await db
    .select({ version: databaseVersion.version })
    .from(databaseVersion)
    .orderBy(databaseVersion.version);
  return { versions: rows.map((row) => row.version), changedColumns: changed };
}

async function hasTable(db: PostgresDatabase, name: string): Promise<boolean> {
  const [table] = await db
    .select({ exists: sql<boolean>`to_regclass(${name}) is not null` })
    .from(sql`(select 1) as one`);
  return table?.exists === true;
}

/** Tables that belong to something else count too, because a mistake here could harm them. */
async function hasAnyTable(db: PostgresDatabase): Promise<boolean> {
  const rows = await db
    .select({ name: sql<string>`tablename` })
    .from(sql`pg_catalog.pg_tables`)
    .where(sql`schemaname not in ('pg_catalog', 'information_schema')`)
    .limit(1);
  return rows.length > 0;
}
