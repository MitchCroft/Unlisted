import { createServer, type AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { RecordingLogger } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { pgMaterializedView, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from './postgres.js';
import { APP, START, connectPglite, sharedPostgres } from './test-support.js';

const emptyPostgres = sharedPostgres();

/** Stands in for personal data. It must not be found anywhere in an error. */
const MARKER = 'marker-5f1c';

const openPostgres = async (): Promise<PostgresAppDatabase> =>
  preparePostgres(connectPglite(await emptyPostgres()), APP);

const markedAccount = {
  id: 'account-marked',
  displayName: MARKER,
  email: `${MARKER}@example.org`,
  role: 'user',
  status: 'active',
  createdAt: START,
  updatedAt: START,
} as const;

async function failureOf(work: PromiseLike<unknown>): Promise<unknown> {
  try {
    await work;
  } catch (error) {
    return error;
  }
  throw new Error('expected the query to fail');
}

/** What a console prints, including the stack, the cause and every property. */
const printed = (error: unknown): string =>
  inspect(error, { depth: null, showHidden: true, getters: true });

describe('[logging] stored values stay out of Postgres errors', () => {
  it('keeps the values of a failed insert out, and the query and what broke in', async () => {
    const { db, schema } = await openPostgres();
    await db.insert(schema.account).values(markedAccount);

    const error = await failureOf(db.insert(schema.account).values(markedAccount));

    expect(printed(error)).not.toContain(MARKER);
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ code: '23505', table: 'account', constraint: 'account_pkey' });
    expect(String(error)).toContain('23505');
    expect(String(error)).toContain('insert into "account"');
  });

  it('keeps out the whole row, which Postgres adds when a check fails', async () => {
    const { db } = await openPostgres();
    const error = await failureOf(
      db.execute(
        sql`insert into account values ('x', ${MARKER}, ${MARKER}, 'no-role', 'active', now(), now())`,
      ),
    );
    expect(printed(error)).not.toContain(MARKER);
    expect(error).toMatchObject({ code: '23514', constraint: 'account_role_check' });
  });

  it('names the column that must not be empty, without the row that Postgres adds', async () => {
    const { db } = await openPostgres();
    const error = await failureOf(
      db.execute(
        sql`insert into account values ('x', null, ${MARKER}, 'user', 'active', now(), now())`,
      ),
    );
    expect(printed(error)).not.toContain(MARKER);
    expect(error).toMatchObject({ code: '23502', table: 'account', column: 'display_name' });
  });

  it('keeps out a value that Postgres quotes in its message', async () => {
    const { db, schema } = await openPostgres();
    const notANumber = sql`${MARKER}::text::integer = 1`;
    const numbers = pgMaterializedView('numbers', { displayName: text('display_name') }).existing();
    const failures = [
      () => db.select().from(schema.account).where(notANumber),
      () => db.query.account.findFirst({ where: notANumber }),
      () => db.update(schema.account).set({ status: 'x' }).where(notANumber).returning(),
      () => db.update(schema.account).set({ status: 'x' }).where(notANumber),
      () => db.delete(schema.account).where(notANumber),
      () => db.delete(schema.account).where(notANumber).returning(),
      () => db.query.account.findMany({ where: notANumber }),
      () => db.selectDistinct().from(schema.account).where(notANumber),
      () => db.insert(schema.account).select(db.select().from(schema.account).where(notANumber)),
      () => db.execute(sql`select 1 where ${notANumber}`),
      () => db.refreshMaterializedView(numbers),
      () => db.$count(schema.account, notANumber),
      () => db.select().from(schema.account).where(notANumber).prepare('named').execute(),
      () => db._.session.all(sql`select 1 where ${notANumber}`),
    ];
    // An empty table would not evaluate the condition.
    await db.insert(schema.account).values(markedAccount);
    // Filling this view reads the stored name as a number, which fails.
    await db.execute(
      'CREATE MATERIALIZED VIEW numbers AS SELECT display_name::integer FROM account WITH NO DATA',
    );
    for (const failure of failures) {
      const error = await failureOf(failure());
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ code: '22P02' });
    }
  });

  it('keeps out a value that could not be read back', async () => {
    const { db, schema } = await openPostgres();
    await db.insert(schema.account).values(markedAccount);
    const unreadable = sql`display_name`.mapWith((value: unknown) => {
      throw new Error(`cannot read ${String(value)}`);
    });
    const error = await failureOf(db.select({ unreadable }).from(schema.account));
    expect(printed(error)).not.toContain(MARKER);
    expect(String(error)).toContain('from "account"');
  });

  it('covers transactions, nested ones, and a failure that only shows at the commit', async () => {
    const { db, schema } = await openPostgres();
    await db.insert(schema.account).values(markedAccount);
    await db.execute('CREATE TABLE late (value text UNIQUE DEFERRABLE INITIALLY DEFERRED)');

    const inside = await failureOf(
      db.transaction((transaction) => transaction.insert(schema.account).values(markedAccount)),
    );
    const nested = await failureOf(
      db.transaction((outer) =>
        outer.transaction((inner) => inner.insert(schema.account).values(markedAccount)),
      ),
    );
    const atCommit = await failureOf(
      db.transaction((transaction) =>
        transaction.execute(sql`insert into late values (${MARKER}), (${MARKER})`),
      ),
    );

    for (const error of [inside, nested, atCommit]) {
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ code: '23505' });
    }
  });

  it('passes the settings of a transaction on', async () => {
    const { db } = await openPostgres();
    const settings = await db.transaction(
      (transaction) =>
        transaction
          .select({
            isolation: sql`current_setting('transaction_isolation')`,
            readOnly: sql`current_setting('transaction_read_only')`,
          })
          .from(sql`(select 1) as one`),
      { isolationLevel: 'serializable', accessMode: 'read only' },
    );
    expect(settings).toEqual([{ isolation: 'serializable', readOnly: 'on' }]);
  });

  it("leaves the app's own errors, and results, as they are", async () => {
    const { db, schema } = await openPostgres();
    const own = new Error('the app changed its mind');
    const thrown = await failureOf(
      db.transaction(async (transaction) => {
        await transaction.insert(schema.account).values(markedAccount);
        throw own;
      }),
    );
    expect(thrown).toBe(own);
    expect(await db.$count(schema.account)).toBe(0);

    await db.transaction((transaction) => transaction.insert(schema.account).values(markedAccount));
    expect(
      await db.select().from(schema.account).where(eq(schema.account.displayName, MARKER)),
    ).toEqual([markedAccount]);
  });
});

describe('[connection-refused] a Postgres server that cannot be reached', () => {
  /** A port that was free a moment ago, so that nothing listens on it. */
  async function unusedPort(): Promise<number> {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    await new Promise((resolve) => server.close(resolve));
    return port;
  }

  it('names the step at which a transaction failed when it never began', async () => {
    const url = `postgres://user@127.0.0.1:${String(await unusedPort())}/name`;
    const connection = connectPostgres(url, new RecordingLogger());
    try {
      keepValuesOutOfErrors(connection.db);
      let began = false;
      const error = await failureOf(
        connection.db.transaction(() => {
          began = true;
          return Promise.resolve();
        }),
      );
      expect(began).toBe(false);
      expect(error).toMatchObject({ code: 'ECONNREFUSED', query: 'begin', outcomeUnknown: false });
      expect(String(error)).not.toContain('unknown query');
    } finally {
      await connection.close();
    }
  });
});
