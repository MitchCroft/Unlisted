import { setTimeout as wait } from 'node:timers/promises';
import {
  ProblemError,
  describeError,
  type AccessRepository,
  type Clock,
  type Logger,
  type Timers,
} from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { getTableConfig, type PgDatabase, type PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { PostgresAccessRepository } from './access/postgres-access-repository.js';
import {
  FIRST_NUMBERED_VERSION,
  RESTORE,
  changedColumns,
  hasHistory,
  migrationsFolderFor,
  planMigrations,
  namesTaken,
  refuseUnlessUpToDate,
  versionRows,
  type Column,
  type Holder,
  type MigrationPlan,
  type MigrationStep,
  type NewName,
  type RecordedMigrations,
  type VersionRow,
} from './migrations.js';
import { warnIfChangesCanBeLost } from './postgres-durability.js';
import { PostgresQueryError, connectionTimeout, keepValuesOutOfErrors } from './postgres-errors.js';
import { clientWithOwnLevel } from './postgres-isolation.js';
import { checkAddress, explainNotReached, hasNoFreePlace } from './postgres-not-reached.js';
import { QueryLimit } from './postgres-query-limit.js';
import { checkSessions } from './postgres-sessions.js';
import * as schema from './schema/postgres.js';
import { StartWait } from './start-wait.js';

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
   * Throws a `ProblemError` if a pooler shares the sessions of the server between connections. The lock of
   * `exclusively` would then stay after its connection. It calls `signedIn` when it has a connection, and
   * from then on waits only for answers.
   */
  readonly checkSessions: (signedIn: () => void) => Promise<void>;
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
  readonly timers: Timers;
  /** Recorded with each migration this start applies. */
  readonly appVersion: string;
  /** Defaults to the migrations this package ships. Tests add later ones. */
  readonly migrationsFolder?: string;
  /**
   * Takes a backup, and resolves only once it is complete. The app cannot copy a Postgres server's
   * data itself, so without this step a database that already holds data is not migrated.
   */
  readonly backup?: () => Promise<void>;
  /** Hears when the start has to wait, and when Postgres is set to lose its last changes. */
  readonly logger?: Logger;
  /** How long to wait for the answer about that. Tests pass a shorter time. */
  readonly settingLimitMs?: number;
}

/** Any fixed number will do, as long as every version of the app uses the same one. */
const START_LOCK = 7_112_026;

/**
 * How long to wait for a connection: for the server to answer, or for one that is in use to come free.
 * It does not limit queries, migrations, or the wait for another start to finish.
 */
const CONNECTION_LIMIT_MS = 30_000;

/**
 * A start takes more connections for a moment, only to compare them. No other start may fail for that.
 *
 * - Behind a pooler with too few places, a start keeps its first connection while it waits for the others.
 *   It waits only this part of the limit, so that another start still gets that place in time.
 * - A server or a pooler without a free place refuses at once. A start asks again, for twice as long as
 *   another one can keep its place in that way. The time counts, and not the tries: each answer can take
 *   long too.
 */
const PART_FOR_COMPARING = 1 / 6;
const PART_FOR_A_PLACE = 2 * PART_FOR_COMPARING;
/** The pause between two of these tries, as a part of their whole time. */
const PAUSE = 1 / 40;

/**
 * How long to wait for the answer to one query. Migrations, everything before them and the wait for
 * another start have no limit, because they can take long.
 */
const QUERY_LIMIT_MS = 60_000;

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
    Client: ReturnType<typeof clientWithOwnLevel>,
  ) {
    super({
      connectionString,
      connectionTimeoutMillis: limitMs,
      keepAlive: true,
      keepAliveInitialDelayMillis: KEEP_ALIVE_AFTER_MS,
      Client,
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

/** Throws a `ProblemError` for an address that cannot be used. Tests pass shorter limits. */
export function connectPostgres(
  connectionString: string,
  logger: Logger,
  connectionLimitMs = CONNECTION_LIMIT_MS,
  queryLimitMs = QUERY_LIMIT_MS,
): PostgresConnection {
  checkAddress(connectionString);
  const Client = clientWithOwnLevel(logger);
  const queryLimit = new QueryLimit(queryLimitMs, logger);
  const makePool = (limitMs: number): pg.Pool => {
    const pool = new LimitedPool(connectionString, limitMs, Client);
    // Losing a connection that has no listener would stop the whole process. The pool only listens while
    // a connection is idle, so each one gets a listener for as long as it lives.
    pool.on('connect', (client) => {
      queryLimit.apply(client);
      let reported = false;
      client.on('error', (error) => {
        // One loss can show twice: as the server's last message, and as the end of the connection. The
        // first one says more. It has no problem code, because the app gets a new connection by itself.
        if (!reported) logger.warn('Lost a Postgres connection', describeError(error));
        reported = true;
      });
    });
    // The pool repeats what the listener above has reported.
    pool.on('error', () => undefined);
    return pool;
  };
  const pool = makePool(connectionLimitMs);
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
  const waitForPlace = async (): Promise<pg.PoolClient> => {
    const limitMs = Math.ceil(connectionLimitMs * PART_FOR_A_PLACE);
    const time = AbortSignal.timeout(limitMs);
    for (;;) {
      try {
        return await pool.connect();
      } catch (error) {
        if (time.aborted || !hasNoFreePlace(error)) throw explainNotReached(error);
        await wait(limitMs * PAUSE);
      }
    }
  };
  return {
    db,
    checkSessions: async (signedIn) => {
      const others = makePool(connectionLimitMs * PART_FOR_COMPARING);
      try {
        const connectFirst = async (): Promise<pg.PoolClient> => {
          const client = await waitForPlace();
          signedIn();
          return client;
        };
        await checkSessions(connectFirst, () => connectOrExplain(others), logger);
      } finally {
        await others.end();
      }
    },
    exclusively: async (work) => {
      const client = await connectOrExplain(pool);
      queryLimit.lift(client);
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

async function connectOrExplain(pool: pg.Pool): Promise<pg.PoolClient> {
  try {
    return await pool.connect();
  } catch (error) {
    throw explainNotReached(error);
  }
}

/** Migrates the database if it has to change. On failure the connection is left for the caller. */
export async function preparePostgres(
  connection: PostgresConnection,
  options: PostgresPrepareOptions,
): Promise<PostgresAppDatabase> {
  const migrationsFolder = options.migrationsFolder ?? migrationsFolderFor('postgres');
  const wait = new StartWait(options.timers, options.logger);
  // The history is read inside the lock, so a start that had to wait sees what the other one did.
  const upgrade = async ({ db }: MigrationSession): Promise<void> => {
    keepValuesOutOfErrors(db);
    const plan = planMigrations(migrationsFolder, await recordedMigrations(db));
    if (plan.pending.length === 0) return;
    await checkBeforeMigrating(db, plan);
    const mustBackUp = await hasAnyTable(db);
    wait.nowFor('upgrade');
    if (mustBackUp) {
      if (options.backup === undefined) {
        throw new ProblemError(
          'START-19',
          'The Postgres database must be backed up before it is migrated, and no backup step is configured.',
        );
      }
      await options.backup();
    }
    const rows = versionRows(plan, options.appVersion, options.clock.now());
    try {
      await applyMigrations(db, plan.pending, rows);
    } catch (error) {
      if (isUnfitting(error)) throw doesNotFit(error);
      if (!isPermissionDenied(error)) throw error;
      // The check before knows only the rights that every upgrade needs.
      throw missingRights(
        `It was refused at: ${firstLine(error.query)}. The upgrade was undone, so the ` +
          'database is as it was',
        error,
      );
    }
  };
  try {
    await connection.checkSessions(() => {
      wait.begin();
    });
    wait.nowFor('turn');
    await connection.exclusively(async (session) => {
      wait.nowFor('answer');
      await upgrade(session);
      wait.nowFor('answer');
      // Here, because this needs no other connection, and this one is closed afterwards in any case.
      if (options.logger !== undefined) {
        await warnIfChangesCanBeLost(session.db, options.logger, options.settingLimitMs);
      }
    });
  } finally {
    wait.end();
  }
  return onConnection(connection);
}

function onConnection({ db, close }: PostgresConnection): PostgresAppDatabase {
  keepValuesOutOfErrors(db);
  return {
    dialect: 'postgres',
    db,
    schema,
    accessRepository: new PostgresAccessRepository(db),
    close,
  };
}

/**
 * For another program of Unlisted that runs beside the app, or while it is stopped. It changes nothing by
 * opening, and takes no lock of a start. On failure the connection is left for the caller.
 */
export async function openExistingPostgres(
  connection: PostgresConnection,
  migrationsFolder = migrationsFolderFor('postgres'),
): Promise<PostgresAppDatabase> {
  const database = onConnection(connection);
  // One view of both tables, in case the app is upgrading them at this moment.
  const recorded = await database.db
    .transaction((tx) => recordedMigrations(tx), {
      isolationLevel: 'repeatable read',
      accessMode: 'read only',
    })
    .catch((error: unknown) => {
      throw explainNotReached(error);
    });
  refuseUnlessUpToDate(planMigrations(migrationsFolder, recorded));
  return database;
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

/**
 * Refuses what would make the upgrade fail, before anything is copied or changed. Each check is for
 * something that the upgrade always needs, because one that would work must not be refused. There is
 * one exception, on purpose: without a history, with the tables of an earlier app in `public`, a
 * start in another schema would work and show an empty app beside the old data.
 */
async function checkBeforeMigrating(db: PostgresDatabase, plan: MigrationPlan): Promise<void> {
  const [place] = await db.select({ schema: sql`current_schema()` }).from(sql`(select 1) as one`);
  const makesTablesInPublic = place?.schema === 'public';
  if (plan.version === 0) {
    if (!makesTablesInPublic) {
      throw new ProblemError(
        'START-18',
        'This database has no migration history, so Unlisted has to make its tables. Its tables ' +
          'have to be in the schema public, but the connection would not make them there: another ' +
          'schema comes first in its search path, such as one with the name of its Postgres user, ' +
          'or the user may not use public. Put public first in the search path, and give the user ' +
          'the rights to it. If Unlisted has used this database before, do not start it like that: ' +
          RESTORE,
      );
    }
  }
  const taken = await namesInUse(db, plan.newNames);
  if (taken.length > 0) throw namesTaken(plan, taken);
  const outOfSight: string[] = [];
  for (const table of alteredTables(plan.pending)) {
    if ((await holderOf(db, table, FOUND_BY_QUERIES)) === 'nothing') outOfSight.push(table);
  }
  if (outOfSight.length > 0) {
    throw new ProblemError(
      'START-18',
      `This database has a migration history (migrations recorded: ${String(plan.version)}), but the ` +
        `connection does not find the tables that this upgrade changes: ${outOfSight.join(', ')}. ` +
        'They are in a schema that is not in its search path, or that its Postgres user may not ' +
        'use, and so may be the other tables of Unlisted. Correct the search path ' +
        `or the rights of the user. If the tables are gone: ${RESTORE}`,
    );
  }
  const missing = await rightsMissingFor(db, plan, makesTablesInPublic);
  if (missing.length > 0) throw missingRights(`It lacks: ${missing.join(', ')}`);
}

/**
 * The names that something has where the upgrade needs them. That is the first schema of the search
 * path for a table, and the schema of its table for an index, which shares no names with types.
 */
async function namesInUse(db: PostgresDatabase, names: readonly NewName[]): Promise<NewName[]> {
  const newTables = new Set(names.map(({ name, table }) => (table === undefined ? name : '')));
  const taken: NewName[] = [];
  for (const one of names) {
    const { name, table } = one;
    const place =
      table === undefined || newTables.has(table)
        ? IN_FIRST_SCHEMA
        : sql`schema = (
            select relnamespace from pg_catalog.pg_class where oid = to_regclass(${`"${table}"`})
          )`;
    const inTheWay = table === undefined ? place : sql`relation and ${place}`;
    if ((await holderOf(db, `"${name}"`, inTheWay)) !== 'nothing') taken.push(one);
  }
  return taken;
}

/** The rights that the upgrade certainly needs and its user does not have. */
async function rightsMissingFor(
  db: PostgresDatabase,
  { version, pending }: MigrationPlan,
  makesTablesInPublic: boolean,
): Promise<string[]> {
  const needed: Record<string, SQL> = {
    // Postgres asks for the first two also when the schema and the table are already there.
    'CREATE on the database': sql`has_database_privilege(current_database(), 'CREATE')`,
    'CREATE on the schema drizzle': sql`(
      select has_schema_privilege(oid, 'CREATE') from pg_catalog.pg_namespace where nspname = 'drizzle'
    )`,
    [`INSERT on ${HISTORY_TABLE}`]: mayInsertInto(HISTORY_TABLE),
  };
  if (version >= FIRST_NUMBERED_VERSION) {
    needed['INSERT on database_version'] = mayInsertInto('database_version');
  }
  for (const table of alteredTables(pending)) {
    // Only the owner may alter a table.
    needed[`ownership of the table ${table}`] = sql`(
      select pg_has_role(relowner, 'USAGE') from pg_catalog.pg_class
        where oid = to_regclass(${`"${table}"`})
    )`;
  }
  if (tablesAfter('CREATE TABLE', pending).length > 0) {
    // The name of another schema stays out of the message, because it may be of another program.
    const schemaOfNewTables = makesTablesInPublic
      ? 'schema public'
      : 'first schema of its search path';
    needed[`CREATE on the ${schemaOfNewTables}`] =
      sql`has_schema_privilege(current_schema(), 'CREATE')`;
  }
  const [answers] = await db.select(needed).from(sql`(select 1) as one`);
  // The answer is null for something that is not there yet, and that this user will own.
  return Object.keys(needed).filter((right) => answers?.[right] === false);
}

/** Also true for a right to some of the columns, which can be enough. */
const mayInsertInto = (table: string): SQL =>
  sql`has_any_column_privilege(to_regclass(${table}), 'INSERT')`;

/** The tables that the steps alter, without those that they make themselves. */
function alteredTables(steps: readonly MigrationStep[]): string[] {
  const made = new Set(tablesAfter('CREATE TABLE', steps));
  return [...new Set(tablesAfter('ALTER TABLE', steps))].filter((name) => !made.has(name)).sort();
}

const tablesAfter = (words: string, steps: readonly MigrationStep[]): string[] =>
  steps
    .flatMap((step) => step.statements)
    .flatMap((one) => new RegExp(`^\\s*${words} "(\\w+)"`).exec(one)?.[1] ?? []);

function missingRights(what: string, refusal?: PostgresQueryError): ProblemError {
  return new ProblemError(
    'START-18',
    `The Postgres user that Unlisted connects as may not do what this upgrade needs. ${what}. ` +
      'Give the user the missing rights, for example as the owner of the tables of Unlisted and of ' +
      'the schemas they are in, with CREATE on the database, or use a database of its own for ' +
      'Unlisted. If its search path finds a table of another program before one of Unlisted, ' +
      'correct the search path instead.',
    refusal && describeError(refusal),
  );
}

/**
 * The checks before the upgrade cannot see everything of another program that can be in the way, such
 * as a table that the connection finds before the one of the app.
 */
const doesNotFit = (error: PostgresQueryError): ProblemError =>
  new ProblemError(
    'START-10',
    `The upgrade stopped at a step that does not fit this database (${error.code ?? 'no code'}): ` +
      `${firstLine(error.query)}. The upgrade was undone, so the database is as it was. Another ` +
      'program may have a table that the search path finds before one of Unlisted: then correct ' +
      'the search path. Or it may have something with a name that Unlisted needs: then use a ' +
      'database of its own for Unlisted. Or a table of Unlisted was moved out of the schema ' +
      'public: then move it back. Or the schema public was renamed: then give it its name back.',
    describeError(error),
  );

/**
 * A step of the upgrade is text of the app's own, and can be long. Without quotes, because the log
 * would show each with a backslash.
 */
const firstLine = (statement = 'an unknown step'): string =>
  statement.trim().replace(/\n.*/s, '').replace(/;$/, '').replaceAll('"', '');

function isPermissionDenied(error: unknown): error is PostgresQueryError {
  return error instanceof PostgresQueryError && error.code === '42501';
}

/** A column that is not there, something of another kind, such as a view, and a name that is in use. */
const UNFITTING = ['42703', '42809', '42P07'];

/** A table that is not in `public`, and a `public` that is not there, because it was renamed. */
const NOT_IN_PUBLIC = ['42P01', '3F000'];

function isUnfitting(error: unknown): error is PostgresQueryError {
  if (!(error instanceof PostgresQueryError)) return false;
  // Steps look in `public` for the tables that new ones refer to, wherever the others are found.
  const namesPublic = error.query?.includes('"public".') === true;
  const code = error.code ?? '';
  return UNFITTING.includes(code) || (namesPublic && NOT_IN_PUBLIC.includes(code));
}

async function recordedMigrations(db: PostgresDatabase): Promise<RecordedMigrations> {
  try {
    const history = await recordedHistory(db);
    return { history, ...(await recordedVersions(db, history.length)) };
  } catch (error) {
    if (!isPermissionDenied(error)) throw error;
    throw new ProblemError(
      'START-18',
      'The Postgres user that Unlisted connects as may not read the tables in which Unlisted ' +
        `records its upgrades (${HISTORY_TABLE} and database_version). Another user or program may ` +
        'have made them. Give the user the rights to these tables and to the schema drizzle, or ' +
        'use a database of its own for Unlisted.',
      describeError(error),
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

/** Where Postgres makes a table. */
const IN_FIRST_SCHEMA = sql`schema = (
  select oid from pg_catalog.pg_namespace where nspname = current_schema()
)`;

/**
 * What is in the way of `database_version` before the app has made it: anything in the schema where
 * the app will, and a table in `public`, where the app's other tables are. The connection can look in
 * other schemas as well, where a table of another program does no harm.
 */
const IN_THE_WAY = sql`(
  ${IN_FIRST_SCHEMA}
  or relation and schema = (select oid from pg_catalog.pg_namespace where nspname = 'public')
)`;

/**
 * Without a history, a table with all of the app's columns also counts beside an `account`, in any
 * schema. The app's tables were then moved there, and a start would show an empty app beside them.
 */
const OF_A_MOVED_APP = sql`(
  ${IN_THE_WAY}
  or relation and schema in (select relnamespace from pg_catalog.pg_class where relname = 'account')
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
  const columns = await columnsOf(db, name);
  const changed = changedColumns(
    expected.map((column) => ({ name: column.name, type: column.getSQLType() })),
    columns,
  );
  const relevantBeforeMade = version === 0 && changed.length === 0 ? OF_A_MOVED_APP : IN_THE_WAY;
  const holder = await holderOf(db, name, made ? FOUND_BY_QUERIES : relevantBeforeMade);
  if (holder === 'nothing') {
    const outOfSight = made && (await isTableAnywhere(db, name));
    return { versions: outOfSight ? 'out-of-sight' : 'absent', changedColumns: [] };
  }
  if (holder === 'something-else') return { versions: 'name-taken', changedColumns: [] };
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
