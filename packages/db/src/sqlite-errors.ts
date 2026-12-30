import { DatabaseError, UNREADABLE_VALUE, UNWRITABLE_VALUE } from '@unlisted/core';
import Database from 'better-sqlite3';
import { DrizzleError, is } from 'drizzle-orm';
import { BetterSQLiteSession, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { TablesRelationalConfig } from 'drizzle-orm/relations';
import {
  SQLiteTable,
  SQLiteText,
  SQLiteTextJson,
  getTableConfig,
  type PreparedQueryConfig,
  type SQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { guardColumns, guardSql, placeIn, type Refuse } from './unwritable-values.js';

interface Details {
  readonly code?: string | undefined;
  readonly table?: string | undefined;
  readonly column?: string | undefined;
  readonly constraint?: string | undefined;
  /** Text that is safe to show with the code, or in place of it. */
  readonly reason?: string | undefined;
}

/**
 * A failed query, without the values it carried or read. JavaScript quotes text that is not JSON, and
 * SQLite quotes values in some messages. So this holds only what is listed here, and has no `cause`:
 * anything a later version of either adds stays out. The Postgres one is `PostgresQueryError`.
 */
export class SqliteQueryError extends DatabaseError {
  override readonly name = 'SqliteQueryError';
  /**
   * SQLite's own code, such as `SQLITE_CONSTRAINT_UNIQUE`. `UNREADABLE_VALUE` for a damaged value, and
   * `UNWRITABLE_VALUE` for one that a column cannot turn into what is stored.
   */
  readonly code: string | undefined;
  readonly table: string | undefined;
  /** Several names, separated by commas, when a constraint covers several columns. */
  readonly column: string | undefined;
  readonly constraint: string | undefined;
  readonly place: string | undefined;

  constructor(
    /** The SQL, with `?` where the values go. Undefined when it could not be put together. */
    readonly query: string | undefined,
    details: Details,
  ) {
    const reason = [details.code, details.reason].filter((part) => part !== undefined).join(', ');
    super(`SQLite query failed (${reason || 'no error code'}): ${query ?? 'unknown query'}`);
    this.code = details.code;
    this.table = details.table;
    this.column = details.column;
    this.constraint = details.constraint;
    this.place = placeIn(details);
  }
}

/** Thrown by a column, which does not know the query. It never leaves this file. */
class UnreadableValue extends Error {
  constructor(
    readonly table: string,
    readonly column: string,
  ) {
    super('unreadable value');
  }
}

/** For a value that could not be turned into what is stored, so that nothing was sent. */
const refuse: Refuse = (reason, table, column) =>
  new SqliteQueryError(undefined, { code: column && UNWRITABLE_VALUE, table, column, reason });

/** The table and column of a damaged value. Undefined when something else went wrong. */
export function damagedPlace(error: unknown): string | undefined {
  return error instanceof SqliteQueryError && error.code === UNREADABLE_VALUE
    ? error.place
    : undefined;
}

/** The error to throw in place of one that may hold values. */
export function withoutValues(error: unknown, query?: string): SqliteQueryError {
  if (error instanceof SqliteQueryError) return error;
  if (error instanceof UnreadableValue) {
    const { table, column } = error;
    const reason = `cannot read ${table}.${column}`;
    return new SqliteQueryError(query, { code: UNREADABLE_VALUE, table, column, reason });
  }
  if (!(error instanceof Database.SqliteError)) return new SqliteQueryError(query, {});
  const { code, message } = error;
  return new SqliteQueryError(query, { code, ...namesIn(code, message, query) });
}

/**
 * SQLite gives names only in its message. They are taken from it where they are known to come from
 * the schema or from the query itself, and never otherwise: a text search, for example, says "no such
 * column" about a part of the text that was searched for.
 */
function namesIn(code: string, message: string, query: string | undefined): Details {
  switch (code) {
    case 'SQLITE_CONSTRAINT_PRIMARYKEY':
    case 'SQLITE_CONSTRAINT_UNIQUE':
    case 'SQLITE_CONSTRAINT_NOTNULL': {
      const list = /^(?:UNIQUE|NOT NULL) constraint failed: (\w+\.\w+(?:, \w+\.\w+)*)$/.exec(
        message,
      );
      const names = list?.[1]?.split(', ').map((name) => name.split('.'));
      return { table: names?.[0]?.[0], column: names?.map(([, column]) => column).join(', ') };
    }
    case 'SQLITE_CONSTRAINT_CHECK':
      return { constraint: /^CHECK constraint failed: (\w+)$/.exec(message)?.[1] };
    case 'SQLITE_ERROR': {
      // Records that are read through a relation. SQLite does not say which column holds the bytes.
      if (message === 'JSON cannot hold BLOB values') return { reason: message };
      const name =
        /^no such (?:table|column): (\S+)$/.exec(message)?.[1] ??
        /^(?:table|index|view|trigger) (\S+) already exists$/.exec(message)?.[1];
      return name !== undefined && query?.includes(name) === true ? { reason: message } : {};
    }
    default:
      return {};
  }
}

interface TableColumns {
  readonly name: string;
  readonly columns: readonly SQLiteColumn[];
}

const guarded = new WeakSet();

/**
 * Makes every query of this database, in and out of transactions, fail with `SqliteQueryError`. The
 * database's session and the columns of its schema are changed in place, because Drizzle's query
 * builders each hold on to them. A column still writes as before and reads every value that it can
 * write; what it cannot have written is an error, see `isDamaged`.
 */
export function keepValuesOutOfErrors<Schema extends Record<string, unknown>>(
  db: BetterSQLite3Database<Schema>,
): void {
  // Drizzle leaves the session out of its types for SQLite. Without it nothing would be guarded, so
  // a version of Drizzle that moves it must not go unnoticed.
  const session: unknown = Reflect.get(db, 'session');
  if (!isSession(session)) {
    throw new Error('Cannot find the session of the SQLite database to keep values out of errors.');
  }
  guardSession(session);
  guardSql(session, refuse);
  const { fullSchema } = db._;
  guardColumns(fullSchema, refuse);
  for (const table of Object.values(fullSchema)) {
    if (!is(table, SQLiteTable)) continue;
    const { name, columns }: TableColumns = getTableConfig(table);
    for (const column of columns) guardColumn(name, column);
  }
}

const isSession = (value: unknown): value is Session => value instanceof BetterSQLiteSession;

function guardColumn(table: string, column: SQLiteColumn): void {
  if (guarded.has(column)) return;
  guarded.add(column);
  const read = column.mapFromDriverValue.bind(column);
  column.mapFromDriverValue = (stored) => {
    let value: unknown;
    try {
      value = read(stored);
    } catch {
      throw new UnreadableValue(table, column.name);
    }
    if (isDamaged(column, stored, value)) throw new UnreadableValue(table, column.name);
    return value;
  };
}

/**
 * SQLite stores text and bytes in a column of any type, and Drizzle then reads an invalid time, a "no"
 * or the value itself, without an error. Postgres refuses such a value when it is written. Bytes are
 * damage in a JSON column too, even if they spell JSON: the app writes text, and SQLite never finds
 * bytes when it looks for text. Any number passes in a number column, also a fraction, because the app
 * can write one. Drizzle never asks a column to read an empty value.
 */
function isDamaged(column: SQLiteColumn, stored: unknown, value: unknown): boolean {
  // A number never gets here, because SQLite turns it into text in these columns.
  if (is(column, SQLiteText) || is(column, SQLiteTextJson)) return typeof stored !== 'string';
  switch (column.dataType) {
    case 'number':
      return typeof stored !== 'number';
    case 'boolean':
      return stored !== 0 && stored !== 1;
    case 'date':
      return (
        typeof stored !== 'number' || !(value instanceof Date) || Number.isNaN(value.getTime())
      );
    default:
      return false;
  }
}

/** The same function, failing without values. */
const guard =
  <Args extends unknown[], Result>(run: (...args: Args) => Result, query?: string) =>
  (...args: Args): Result => {
    try {
      return run(...args);
    } catch (error) {
      throw withoutValues(error, query);
    }
  };

type Session = BetterSQLiteSession<Record<string, unknown>, TablesRelationalConfig>;
type PreparedConfig = Omit<PreparedQueryConfig, 'statement' | 'run'>;

function guardSession(session: Session): void {
  if (guarded.has(session)) return;
  guarded.add(session);

  const original = {
    prepareQuery: session.prepareQuery.bind(session),
    run: session.run.bind(session),
    transaction: session.transaction.bind(session),
  };

  // Everything runs through one of these four functions of a prepared query.
  session.prepareQuery = <T extends PreparedConfig>(
    ...args: Parameters<typeof session.prepareQuery<T>>
  ) => {
    const { sql } = args[0];
    const prepared = guard(() => original.prepareQuery<T>(...args), sql)();
    prepared.run = guard(prepared.run.bind(prepared), sql);
    prepared.all = guard(prepared.all.bind(prepared), sql);
    prepared.get = guard(prepared.get.bind(prepared), sql);
    prepared.values = guard(prepared.values.bind(prepared), sql);
    return prepared;
  };

  // Drizzle wraps the error of this one in its own.
  session.run = (query) => {
    try {
      return original.run(query);
    } catch (error) {
      throw withoutValues(error instanceof DrizzleError ? error.cause : error);
    }
  };

  // SQLite can also fail outside the app's work, for example at the commit. What the app itself
  // throws is passed on as it is, and so are the driver's fixed texts about using it wrongly.
  session.transaction = (work, config) => {
    let thrownByWork: { readonly error: unknown } | undefined;
    try {
      return original.transaction((transaction) => {
        try {
          return work(transaction);
        } catch (error) {
          thrownByWork = { error };
          throw error;
        }
      }, config);
    } catch (error) {
      if (thrownByWork?.error === error || error instanceof TypeError) throw error;
      throw withoutValues(error);
    }
  };
}
