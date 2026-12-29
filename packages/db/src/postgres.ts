import type { AccessRepository, Clock, Logger } from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig, type PgDatabase, type PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { PostgresAccessRepository } from './access/postgres-access-repository.js';
import {
  FIRST_NUMBERED_VERSION,
  changedColumns,
  hasHistory,
  migrationsFolderFor,
  planMigrations,
  versionRows,
  type Column,
  type Holder,
  type MigrationStep,
  type RecordedMigrations,
  type VersionRow,
} from './migrations.js';
import { PostgresQueryError, connectionTimeout, keepValuesOutOfErrors } from './postgres-errors.js';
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

const HISTORY_TABLE = 'drizzle.__drizzle_migrations';
/** The columns that the app uses, as Drizzle and every version of the app make them. */
const HISTORY_COLUMNS: readonly Column[] = [
  { name: 'hash', type: 'text' },
  { name: 'created_at', type: 'bigint' },
];

const PERMISSION_DENIED = '42501';

async function recordedMigrations(db: PostgresDatabase): Promise<RecordedMigrations> {
  try {
    const history = await recordedHistory(db);
    return { history, ...(await recordedVersions(db, history.length)) };
  } catch (error) {
    if (!(error instanceof PostgresQueryError) || error.code !== PERMISSION_DENIED) throw error;
    throw new Error(
      'The Postgres user that Unlisted connects as may not read the tables in which Unlisted ' +
        `records its upgrades (${HISTORY_TABLE} and database_version). Another user or program may ` +
        'have made them. Give the user the rights to these tables and to the schema drizzle, or ' +
        'use a database of its own for Unlisted.',
      { cause: error },
    );
  }
}

async function recordedHistory(db: PostgresDatabase): Promise<string[]> {
  const holder = await holderOf(db, HISTORY_TABLE);
  const columns = await columnsOf(db, HISTORY_TABLE);
  if (!hasHistory(HISTORY_TABLE, holder, HISTORY_COLUMNS, columns)) return [];
  const rows = await db
    .select({ hash: sql<string>`hash` })
    .from(sql`drizzle.__drizzle_migrations`)
    .orderBy(sql`created_at`);
  return rows.map((row) => row.hash);
}

/**
 * Tables, indexes and types share their names. A view or a table on another server is as good as a
 * table when Postgres can add rows to it. `relevant` limits which holders count.
 */
async function holderOf(
  db: PostgresDatabase,
  name: string,
  relevant: SQL = sql`true`,
): Promise<Holder> {
  const [holder] = await db
    // 8 stands for adding rows.
    .select({ table: sql<boolean>`relation and pg_relation_is_updatable(oid, true) & 8 = 8` })
    .from(
      sql`(
        select oid, relnamespace as schema, true as relation
          from pg_catalog.pg_class where oid = to_regclass(${name})
        union all
        select oid, typnamespace, false
          from pg_catalog.pg_type where oid = to_regtype(${name})
      ) as holder`,
    )
    .where(relevant)
    .orderBy(sql`relation desc`)
    .limit(1);
  if (holder === undefined) return 'nothing';
  return holder.table ? 'table' : 'something-else';
}

function columnsOf(db: PostgresDatabase, table: string): Promise<Column[]> {
  return db
    .select({
      name: sql<string>`attname`,
      type: sql<string>`format_type(atttypid, atttypmod)`,
    })
    .from(sql`pg_catalog.pg_attribute`)
    .where(sql`attrelid = to_regclass(${table}) and attnum > 0 and not attisdropped`);
}

/**
 * What is in the way of `database_version` before the app has made it: anything in the schema where
 * the app will, and a table beside the app's own tables, which means that the history was lost. A new
 * app has none yet, but its migrations need them in `public`. The connection can look in other
 * schemas as well, where a table of another program does no harm.
 */
const IN_THE_WAY = sql`(
  schema = (select oid from pg_catalog.pg_namespace where nspname = current_schema())
  or relation and schema in (
    select oid from pg_catalog.pg_namespace where nspname = 'public'
    union all
    select relnamespace from pg_catalog.pg_class where oid = to_regclass('account')
  )
)`;

/** Once the app has made it, it is what the queries of the app find, in whichever schema that is. */
const FOUND_BY_QUERIES = sql`relation`;

async function recordedVersions(
  db: PostgresDatabase,
  version: number,
): Promise<Pick<RecordedMigrations, 'versions' | 'changedColumns'>> {
  const { databaseVersion } = schema;
  const { name, columns: expected } = getTableConfig(databaseVersion);
  const made = version >= FIRST_NUMBERED_VERSION;
  const holder = await holderOf(db, name, made ? FOUND_BY_QUERIES : IN_THE_WAY);
  if (holder === 'nothing') {
    const outOfSight = made && (await isTableAnywhere(db, name));
    return { versions: outOfSight ? 'out-of-sight' : 'absent', changedColumns: [] };
  }
  if (holder === 'something-else') return { versions: 'name-taken', changedColumns: [] };
  const columns = await columnsOf(db, name);
  const changed = changedColumns(
    expected.map((column) => ({ name: column.name, type: column.getSQLType() })),
    columns,
  );
  if (!columns.some((column) => column.name === 'version')) {
    return { versions: 'unreadable', changedColumns: changed };
  }
  // As JSON, because the column can have any type. That keeps numbers and text apart, so that a
  // message never shows digits out of a text.
  const rows = await db.select({ version: sql`to_json(version)` }).from(databaseVersion);
  const steps = Array.from({ length: version }, (_, index) => index + 1);
  return {
    versions: rows
      // The right numbers count also as text: then only the type is wrong, which has its own message.
      .map((row) => steps.find((step) => String(step) === String(row.version)) ?? row.version)
      .sort((one, other) => Number(one) - Number(other)),
    changedColumns: changed,
  };
}

/** Also in a schema that the user may not use, or that the connection does not look in. */
async function isTableAnywhere(db: PostgresDatabase, name: string): Promise<boolean> {
  const found = await db
    .select({ oid: sql`oid` })
    .from(sql`pg_catalog.pg_class`)
    .where(sql`relname = ${name} and relkind = 'r'`)
    .limit(1);
  return found.length > 0;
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
