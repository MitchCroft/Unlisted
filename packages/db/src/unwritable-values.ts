import { UNREADABLE_VALUE, UNWRITABLE_VALUE } from '@unlisted/core';
import { SQL, Table, getTableColumns, getTableName, is, type Column } from 'drizzle-orm';

/**
 * Keeps values out of the errors from before there is a query, on both databases. Drizzle turns each
 * value into what is stored first, and that can run code of the value, such as its `toJSON`. JavaScript
 * also quotes the property names of an object that refers to itself. `sqlite-errors.ts` and
 * `postgres-errors.ts` cover the queries themselves.
 */

/** Makes the error to throw. The names come from the schema, and it must hold nothing else. */
export type Refuse = (reason: string, table?: string, column?: string) => Error;

/**
 * `DatabaseError.place` of a failed query. Only our own two codes stand for names from the schema: with
 * the others, SQLite gives them in a text and Postgres in its answer.
 */
export function placeIn({
  code,
  table,
  column,
}: {
  readonly code?: string | undefined;
  readonly table?: string | undefined;
  readonly column?: string | undefined;
}): string | undefined {
  const isOwn = code === UNREADABLE_VALUE || code === UNWRITABLE_VALUE;
  return isOwn && table !== undefined && column !== undefined ? `${table}.${column}` : undefined;
}

const guarded = new WeakSet();

/** The errors made here, to tell them from anything that a value can throw. */
const refusals = new WeakSet();

/**
 * Makes a value that a column of this schema cannot turn into what is stored fail with the name of the
 * column and nothing of the value. What can be written is written as before. The columns are changed in
 * place.
 */
export function guardColumns(schema: Readonly<Record<string, unknown>>, refuse: Refuse): void {
  for (const table of Object.values(schema)) {
    if (!is(table, Table)) continue;
    const columns: Readonly<Record<string, Column>> = getTableColumns(table);
    for (const column of Object.values(columns)) guardColumn(getTableName(table), column, refuse);
  }
}

function guardColumn(table: string, column: Column, refuse: Refuse): void {
  if (guarded.has(column)) return;
  guarded.add(column);
  const writing = <Result>(run: () => Result): Result =>
    refusing(run, () => refuse(`cannot write ${table}.${column.name}`, table, column.name));
  const write = column.mapToDriverValue.bind(column);
  column.mapToDriverValue = (value) => writing(() => write(value));
  const making = (make: (() => unknown) | undefined) =>
    make &&
    (() =>
      writing(() => {
        const value = make();
        // Drizzle asks this next, and it can fail as well.
        is(value, SQL);
        return value;
      }));
  Object.assign(column, {
    defaultFn: making(column.defaultFn),
    onUpdateFn: making(column.onUpdateFn),
  });
}

/**
 * Every query of this session becomes SQL in its dialect. What fails there and not in a column is a
 * value that was put into the SQL without one.
 */
export function guardSql(session: object, refuse: Refuse): void {
  // Drizzle leaves the dialect out of its types. If a later version moves it, that must not go unnoticed.
  const dialect: unknown = Reflect.get(session, 'dialect');
  if (typeof dialect !== 'object' || dialect === null || !('sqlToQuery' in dialect)) {
    throw new Error('Cannot find the dialect of the database to keep values out of errors.');
  }
  if (guarded.has(dialect)) return;
  guarded.add(dialect);
  const original = dialect.sqlToQuery as (...args: unknown[]) => unknown;
  dialect.sqlToQuery = (...args: unknown[]) =>
    refusing(
      () => original.apply(dialect, args),
      () => refuse('cannot turn a value into SQL'),
    );
}

function refusing<Result>(run: () => Result, refusal: () => Error): Result {
  try {
    return run();
  } catch (error) {
    if (refusals.has(error as WeakKey)) throw error;
    const refused = refusal();
    refusals.add(refused);
    throw refused;
  }
}
