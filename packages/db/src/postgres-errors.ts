import { DatabaseError, UNWRITABLE_VALUE } from '@unlisted/core';
import { DrizzleQueryError } from 'drizzle-orm';
import type {
  PgDatabase,
  PgQueryResultHKT,
  PgSession,
  PreparedQueryConfig,
} from 'drizzle-orm/pg-core';
import type { TablesRelationalConfig } from 'drizzle-orm/relations';
import { guardColumns, guardSql, placeIn, type Refuse } from './unwritable-values.js';

/**
 * A failed query, without the values it carried. Drizzle puts every value in its error, and Postgres
 * quotes values in its message, `detail` and `where`. So this holds only what is listed here, and
 * has no `cause`: anything a later version of either adds stays out.
 *
 * When the connection is lost before the answer comes, a commit may still have been saved, and so may
 * a query outside a transaction. The error says so, and nothing is ever repeated here.
 */
export class PostgresQueryError extends DatabaseError {
  override readonly name = 'PostgresQueryError';
  readonly place: string | undefined;

  constructor(
    /** The SQL, with `$1` and so on where the values go. Undefined when it is not known. */
    readonly query: string | undefined,
    /**
     * Postgres's own code, such as `23505`, or the system's, such as `ECONNRESET`. `UNWRITABLE_VALUE` for
     * a value that a column cannot turn into what is stored.
     */
    readonly code: string | undefined,
    readonly table: string | undefined,
    readonly column: string | undefined,
    readonly constraint: string | undefined,
    /**
     * A commit, or a query outside a transaction, got no clear answer, so its changes may or may not
     * have been saved. Look at what is saved before trying again. Reads are not told apart. When this
     * is false, nothing of this query was saved, with one exception: a query in a transaction that
     * worked, but whose returned row could not be read. It is saved if the app hides this error.
     */
    readonly outcomeUnknown: boolean,
    /** Says more in the message. It must hold no value and no address. */
    explanation?: string,
  ) {
    const reason =
      [code, explanation].filter((part) => part !== undefined).join(', ') || 'no error code';
    super(
      (outcomeUnknown
        ? `No clear answer from Postgres (${reason}), so any changes may or may not have been saved`
        : `Postgres query failed (${reason})`) + `: ${query ?? 'unknown query'}`,
    );
    this.place = placeIn({ code, table, column });
  }
}

/** Why a connection could not be made. What needed it was never sent. */
const notConnected = new WeakSet<object>();
/** The words of these are the app's own, so they can be shown. */
const inOwnWords = new WeakSet<object>();

/** Marks what a connection that could not be made failed with, and gives it back. */
export function markNotConnected<T>(error: T): T {
  if (error instanceof Error) notConnected.add(error);
  return error;
}

/** For a connection that could not be made. */
export function neverConnected(words: string): Error {
  const error = new Error(words);
  inOwnWords.add(error);
  return markNotConnected(error);
}

/** For work that was never sent, because it got no connection in time. */
export const connectionTimeout = (what: string, limitMs: number): Error =>
  neverConnected(`${what} within ${String(limitMs / 1000)} seconds`);

/** Whether it is one of the two above, so that its message can be shown. */
export const isNeverConnected = (error: Error): boolean =>
  notConnected.has(error) && inOwnWords.has(error);

/** For a query that was sent and got no answer in time. A change can have been saved all the same. */
export function noAnswer(limitMs: number): Error {
  const error = new Error(`no answer within ${String(limitMs / 1000)} seconds`);
  inOwnWords.add(error);
  return error;
}

/** For a value that could not be turned into what is stored, so that nothing was sent. */
const refuse: Refuse = (reason, table, column) => {
  const code = column && UNWRITABLE_VALUE;
  return new PostgresQueryError(undefined, code, table, column, undefined, false, reason);
};

/**
 * What a code looks like: `23505` from Postgres, `ECONNRESET` from the system. A value that the driver
 * turns into text can throw an error of its own, whose code can be anything.
 */
const CODE = /^(?:[A-Z][A-Z0-9_]*|[0-9A-Z]{5})$/;

/** `canSave` is false for a query that cannot save anything by itself, such as one in a transaction. */
function withoutValues(error: unknown, canSave: boolean, query?: string): PostgresQueryError {
  if (error instanceof PostgresQueryError) return error;
  const fromDrizzle = error instanceof DrizzleQueryError;
  const reason = fromDrizzle ? error.cause : error;
  const text = (property: string): string | undefined => {
    if (typeof reason !== 'object' || reason === null) return undefined;
    const value: unknown = Reflect.get(reason, property);
    return typeof value === 'string' ? value : undefined;
  };
  const code = CODE.test(text('code') ?? '') ? text('code') : undefined;
  const severity = text('severity');
  // Only the server names these. On any other error they can be anything.
  const name = (property: string) => (severity === undefined ? undefined : text(property));
  const wasNeverSent = reason instanceof Error && notConnected.has(reason);
  const isOwn = reason instanceof Error && inOwnWords.has(reason);
  return new PostgresQueryError(
    fromDrizzle ? error.query : query,
    code,
    name('table'),
    name('column'),
    name('constraint'),
    canSave && !wasNeverSent && !refused(code, severity),
    isOwn ? reason.message : undefined,
  );
}

/** These only come while connecting, so the query was never sent. 57P03 is a server still starting. */
const NEVER_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', '57P03'];

/** Whether the query was never sent, or was turned down, so that nothing of it was saved. */
const refused = (code: string | undefined, severity: string | undefined): boolean =>
  (code !== undefined && NEVER_CONNECTED.includes(code)) || wasTurnedDown(code, severity);

/**
 * Whether the server itself turned the query down and carried on. Only the server gives a severity.
 * The two kinds of code in the last line are for a connection that failed or was ended.
 */
export function wasTurnedDown(code: string | undefined, severity: string | undefined): boolean {
  if (code === undefined || severity === undefined) return false;
  return !['FATAL', 'PANIC'].includes(severity) && !/^(08|57P)/.test(code);
}

/**
 * After a failed query, Postgres undoes the transaction even when it is told to commit. It says so
 * only in its answer, which Drizzle does not look at.
 */
function wasRolledBack(answer: unknown): boolean {
  return (
    typeof answer === 'object' && answer !== null && Reflect.get(answer, 'command') === 'ROLLBACK'
  );
}

function nothingSaved(query: string): PostgresQueryError {
  return new PostgresQueryError(
    query,
    undefined,
    undefined,
    undefined,
    undefined,
    false,
    'an earlier query of this transaction failed, so nothing was saved',
  );
}

const guarded = new WeakSet();

/** The sessions whose transaction has not reached its commit. What fails there is undone by the server. */
const inTransaction = new WeakSet();

/**
 * Makes every query of this database, in and out of transactions, fail with `PostgresQueryError`.
 * The database's session and the columns of its schema are changed in place, because Drizzle's query
 * builders each hold on to them. A column still writes what it can write as before.
 */
export function keepValuesOutOfErrors<Schema extends Record<string, unknown>>(
  db: PgDatabase<PgQueryResultHKT, Schema>,
): void {
  guard(db._.session);
  guardColumns(db._.fullSchema, refuse);
}

function guard<Schema extends Record<string, unknown>, Tables extends TablesRelationalConfig>(
  session: PgSession<PgQueryResultHKT, Schema, Tables>,
): void {
  if (guarded.has(session)) return;
  guarded.add(session);
  guardSql(session, refuse);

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
      const { sql } = prepared.getQuery();
      try {
        const result = await execute(...values);
        if (sql === 'commit' && wasRolledBack(result)) throw nothingSaved(sql);
        return result;
      } catch (error) {
        // Drizzle rolls back after a failure, and passes that failure on only if this succeeds. It can
        // only fail when the connection is lost, and then the server rolls back by itself.
        if (/^rollback( to savepoint \w+)?$/.test(sql)) return undefined;
        const canSave = !inTransaction.has(session) && !/^begin\b/.test(sql);
        throw withoutValues(error, canSave, sql);
      }
    };
    return prepared;
  };

  session.all = async <T>(...args: Parameters<typeof session.all>) => {
    try {
      return await original.all<T>(...args);
    } catch (error) {
      throw withoutValues(error, !inTransaction.has(session));
    }
  };

  // A transaction can have a session of its own. The driver can also fail outside the app's work, for
  // example at the commit; what the app itself throws is passed on as it is.
  session.transaction = async (work, config) => {
    let thrownByWork: { readonly error: unknown } | undefined;
    // It can fail before anything is sent, when it gets no connection.
    let query: string | undefined = 'begin';
    let committing = false;
    try {
      return await original.transaction(async (transaction) => {
        query = undefined;
        const own = transaction._.session;
        guard(own);
        // Not `session`, which other queries can be using outside this transaction.
        inTransaction.add(own);
        try {
          const result = await work(transaction);
          committing = true;
          return result;
        } catch (error) {
          thrownByWork = { error };
          throw error;
        } finally {
          inTransaction.delete(own);
        }
      }, config);
    } catch (error) {
      if (thrownByWork?.error === error) throw error;
      throw withoutValues(error, committing, query);
    }
  };
}
