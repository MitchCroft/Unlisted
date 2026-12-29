import { DrizzleQueryError } from 'drizzle-orm';
import type {
  PgDatabase,
  PgQueryResultHKT,
  PgSession,
  PreparedQueryConfig,
} from 'drizzle-orm/pg-core';
import type { TablesRelationalConfig } from 'drizzle-orm/relations';

/**
 * A failed query, without the values it carried. Drizzle puts every value in its error, and Postgres
 * quotes values in its message, `detail` and `where`. So this holds only what is listed here, and
 * has no `cause`: anything a later version of either adds stays out.
 *
 * When the connection is lost before the answer comes, a commit may still have been saved, and so may
 * a query outside a transaction. The message says so for a commit. Neither is ever repeated here.
 */
export class PostgresQueryError extends Error {
  override readonly name = 'PostgresQueryError';

  constructor(
    /** The SQL, with `$1` and so on where the values go. */
    readonly query: string | undefined,
    /** Postgres's own code, such as `23505`, or the system's, such as `ECONNRESET`. */
    readonly code: string | undefined,
    readonly table: string | undefined,
    readonly column: string | undefined,
    readonly constraint: string | undefined,
    /** The commit was sent, or was about to be, and the server did not say what became of it. */
    readonly commitUnconfirmed = false,
  ) {
    const reason = code ?? 'no error code';
    super(
      commitUnconfirmed
        ? `Postgres did not confirm a commit (${reason}), so the changes may or may not have been saved`
        : `Postgres query failed (${reason}): ${query ?? 'unknown query'}`,
    );
  }
}

function withoutValues(error: unknown, query?: string): PostgresQueryError {
  if (error instanceof PostgresQueryError) return error;
  const fromDrizzle = error instanceof DrizzleQueryError;
  const reason = fromDrizzle ? error.cause : error;
  const text = (property: string): string | undefined => {
    if (typeof reason !== 'object' || reason === null) return undefined;
    const value: unknown = Reflect.get(reason, property);
    return typeof value === 'string' ? value : undefined;
  };
  const sql = fromDrizzle ? error.query : query;
  const code = text('code');
  return new PostgresQueryError(
    sql,
    code,
    text('table'),
    text('column'),
    text('constraint'),
    sql === 'commit' && !refused(code, text('severity')),
  );
}

/**
 * Whether the server itself turned the query down and carried on, so nothing of it was saved. Only the
 * server gives a severity. The two kinds of code are for a connection that failed or was ended.
 */
function refused(code: string | undefined, severity: string | undefined): boolean {
  if (code === undefined || severity === undefined) return false;
  return !['FATAL', 'PANIC'].includes(severity) && !/^(08|57P)/.test(code);
}

const guarded = new WeakSet();

/**
 * Makes every query of this database, in and out of transactions, fail with `PostgresQueryError`.
 * The database's session is changed in place, because Drizzle's query builders each hold on to it.
 */
export function keepValuesOutOfErrors<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
): void {
  guard(db._.session);
}

function guard<Schema extends Record<string, unknown>, Tables extends TablesRelationalConfig>(
  session: PgSession<PgQueryResultHKT, Schema, Tables>,
): void {
  if (guarded.has(session)) return;
  guarded.add(session);

  const original = {
    prepareQuery: session.prepareQuery.bind(session),
    all: session.all.bind(session),
    transaction: session.transaction.bind(session),
  };

  // Everything but `all` and `transaction` runs through a prepared query's `execute`.
  session.prepareQuery = <T extends PreparedQueryConfig>(
    ...args: Parameters<typeof session.prepareQuery<T>>
  ) => {
    const prepared = original.prepareQuery<T>(...args);
    const execute = prepared.execute.bind(prepared);
    prepared.execute = async (...values) => {
      try {
        return await execute(...values);
      } catch (error) {
        const { sql } = prepared.getQuery();
        // Drizzle rolls back after a failure, and passes that failure on only if this succeeds. It can
        // only fail when the connection is lost, and then the server rolls back by itself.
        if (/^rollback( to savepoint \w+)?$/.test(sql)) return undefined;
        throw withoutValues(error, sql);
      }
    };
    return prepared;
  };

  session.all = async <T>(...args: Parameters<typeof session.all>) => {
    try {
      return await original.all<T>(...args);
    } catch (error) {
      throw withoutValues(error);
    }
  };

  // A transaction can have a session of its own. The driver can also fail outside the app's work, for
  // example at the commit; what the app itself throws is passed on as it is.
  session.transaction = async (work, config) => {
    let thrownByWork: { readonly error: unknown } | undefined;
    try {
      return await original.transaction(async (transaction) => {
        guard(transaction._.session);
        try {
          return await work(transaction);
        } catch (error) {
          thrownByWork = { error };
          throw error;
        }
      }, config);
    } catch (error) {
      if (thrownByWork?.error === error) throw error;
      throw withoutValues(error);
    }
  };
}
