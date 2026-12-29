import { Column, SQL, Table, getTableColumns, getTableName, is } from 'drizzle-orm';

/**
 * The part of `sqlite-errors.ts` that `postgres-errors.ts` needs as well: errors from before there is
 * a query. Drizzle turns each value into what is stored first, and that can run code of the value, such
 * as its `toJSON`. JavaScript also quotes the property names of an object that refers to itself.
 */

/** Makes the error to throw. The names come from the schema, and it must hold nothing else. */
export type Refuse = (reason: string, table?: string, column?: string) => Error;

/** The classes of Drizzle that take the rows of an insert and an update. */
interface Builders {
  readonly insert: { readonly prototype: object };
  readonly insertQuery: { readonly prototype: object };
  readonly update: { readonly prototype: object };
}

const guarded = new WeakSet();

/** The errors made here, to tell them from anything that a value can throw. */
const refusals = new WeakSet();

/**
 * Makes writing a value to a table of this schema fail with the name of its column and nothing of the
 * value. What can be written is written as before. Columns are changed in place, and so are Drizzle's
 * builders, which it makes anew for each query.
 */
export function guardWrites(
  schema: Readonly<Record<string, unknown>>,
  builders: Builders,
  refuse: Refuse,
): void {
  for (const table of Object.values(schema)) {
    if (!is(table, Table)) continue;
    const columns: Readonly<Record<string, Column>> = getTableColumns(table);
    for (const column of Object.values(columns)) guardColumn(getTableName(table), column, refuse);
  }

  const checked = (table: Table, row: unknown): Row => checkRow(table, row as Row, refuse);
  changeInput(builders.insert.prototype, 'values', ({ table }, rows) =>
    Array.isArray(rows) ? rows.map((row: unknown) => checked(table, row)) : checked(table, rows),
  );
  changeInput(builders.update.prototype, 'set', ({ table }, row) => checked(table, row));
  changeInput(builders.insertQuery.prototype, 'onConflictDoUpdate', ({ config }, input) => {
    const conflict = input as { readonly set: unknown };
    return { ...conflict, set: checked(config.table, conflict.set) };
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

function guardColumn(table: string, column: Column, refuse: Refuse): void {
  if (guarded.has(column)) return;
  guarded.add(column);
  const writing = <Result>(run: () => Result): Result =>
    refusing(run, () => refuse(`cannot write ${table}.${column.name}`, table, column.name));
  const write = column.mapToDriverValue.bind(column);
  column.mapToDriverValue = (value) => writing(() => write(value));
  const { defaultFn, onUpdateFn } = column;
  Object.assign(column, {
    defaultFn: defaultFn && (() => writing(() => askKind(defaultFn()))),
    onUpdateFn: onUpdateFn && (() => writing(() => askKind(onUpdateFn()))),
  });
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

/**
 * Drizzle asks each value whether it is SQL before the column sees it. That fails for an object without
 * a prototype, and can run code of a value.
 */
function askKind<Value>(value: Value): Value {
  is(value, SQL);
  is(value, Column);
  return value;
}

type Row = Readonly<Record<string, unknown>>;

/** Asks every value of a row its kind while the name of its column is still known. */
function checkRow(table: Table, row: Row, refuse: Refuse): Row {
  const name = getTableName(table);
  const columns: Readonly<Record<string, Column | undefined>> = getTableColumns(table);
  const check = (key: string): unknown =>
    refusing(
      () => askKind(row[key]),
      () => {
        const column = columns[key]?.name;
        return refuse(
          `cannot write ${name}${column === undefined ? '' : `.${column}`}`,
          name,
          column,
        );
      },
    );
  return refusing(
    () => Object.fromEntries(Object.keys(row).map((key) => [key, check(key)])),
    () => refuse(`cannot write ${name}`, name),
  );
}

/** What Drizzle's builders hold. It is not in their types. */
interface Builder {
  readonly table: Table;
  readonly config: { readonly table: Table };
}

function changeInput(
  prototype: object,
  method: string,
  change: (builder: Builder, input: unknown) => unknown,
): void {
  if (guarded.has(prototype)) return;
  guarded.add(prototype);
  const original = Reflect.get(prototype, method) as (this: Builder, input: unknown) => unknown;
  Reflect.set(prototype, method, function (this: Builder, input: unknown) {
    return original.call(this, change(this, input));
  });
}
