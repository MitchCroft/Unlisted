import { createServer, type AddressInfo } from 'node:net';
import { inspect } from 'node:util';
import { RecordingLogger } from '@unlisted/testing';
import { eq, getTableColumns, getTableName, is, sql, type Column } from 'drizzle-orm';
import {
  PgTable,
  alias,
  bigint,
  json,
  jsonb,
  numeric,
  pgMaterializedView,
  pgTable,
  text,
  timestamp,
} from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { describe, expect, it } from 'vitest';
import { keepValuesOutOfErrors } from './postgres-errors.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from './postgres.js';
import * as appSchema from './schema/postgres.js';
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

/** The error of what fails, and undefined for what works. */
async function outcomeOf(work: () => PromiseLike<unknown>): Promise<unknown> {
  try {
    await work();
    return undefined;
  } catch (error) {
    return error;
  }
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
    // The names are from the server's answer, so they are not for the log.
    const names = { table: 'account', column: 'display_name', place: undefined };
    expect(error).toMatchObject({ code: '23502', ...names });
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
    ).toEqual([{ ...markedAccount, addressKnownBy: 'nobody' }]);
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

/** Values that fail while they are turned into what a column stores. */
const REFUSED: [string, () => unknown][] = [
  ['refers to itself', () => circular({})],
  ['refers to itself deeper down', () => ({ list: [circular({})] })],
  ['holds a number that JSON does not have', () => ({ [MARKER]: 1n })],
  ['is nested too deeply', nestedTooDeeply],
  ['fails in its own conversion', () => ({ toJSON: fail })],
  ['fails in the conversion of a part', () => ({ [MARKER]: { toJSON: fail } })],
  [
    'fails when it is read',
    () => Object.defineProperty({}, MARKER, { get: fail, enumerable: true }),
  ],
  ['fails with something that is no error', () => ({ toJSON: failWithText })],
  ['is a proxy that fails when it is read', () => new Proxy({ [MARKER]: 1 }, { get: failForText })],
  ['is a proxy that fails when it is listed', () => new Proxy({}, { ownKeys: fail })],
  ['is a time that fails', () => Object.assign(new Date(), TIME_THAT_FAILS)],
];

/** Values that already fail when Drizzle asks them what they are, before their column sees them. */
const UNASKABLE: [string, () => unknown][] = [
  ['has no prototype and refers to itself', () => circular(Object.create(null) as object)],
  ['is a proxy without a kind', () => new Proxy({}, { getPrototypeOf: fail })],
  ['names something else as its kind', () => Object.create({ constructor: MARKER }) as unknown],
];

function circular(object: object): object {
  return Object.assign(object, { [MARKER]: object });
}

function nestedTooDeeply(): unknown {
  let value: unknown = MARKER;
  for (let depth = 0; depth < 100_000; depth += 1) value = { [MARKER]: value };
  return value;
}

/** Everything about this error quotes the value. */
function fail(): never {
  throw Object.assign(new Error(`bad ${MARKER}`, { cause: new Error(MARKER) }), {
    code: MARKER,
    table: MARKER,
    column: MARKER,
    value: { [MARKER]: MARKER },
  });
}

function failWithText(): never {
  // eslint-disable-next-line @typescript-eslint/only-throw-error -- a value can throw anything
  throw MARKER;
}

function failForText(_target: object, key: string | symbol): unknown {
  return key === MARKER || key === 'toJSON' ? fail() : undefined;
}

const TIME_THAT_FAILS = { getTime: fail, toISOString: fail, toJSON: fail };

/** The kinds of column that turn a value into something else, which can fail. */
const CONVERTED = new Map([
  ['json', true],
  ['date', true],
  ['boolean', false],
  ['number', false],
  ['string', false],
]);

/** Every table of the schema, so that a new column is checked without a change here. */
const TABLES = Object.values<unknown>(appSchema)
  .filter((table) => is(table, PgTable))
  .map((table): [string, PgTable] => [getTableName(table), table]);

function expectCannotWrite(error: unknown, name: string): void {
  const [table, column] = name.split('.');
  expect(printed(error)).not.toContain(MARKER);
  const code = 'UNWRITABLE_VALUE';
  expect(error).toMatchObject({ name: 'PostgresQueryError', code, table, column, place: name });
  expect(error).toMatchObject({ outcomeUnknown: false });
  expect(String(error)).toContain(`cannot write ${name}`);
  expect(error).not.toHaveProperty('cause');
}

describe('[logging] a value that cannot be written stays out of Postgres errors', () => {
  it.each(TABLES)('names each column of %s, and nothing of the value', async (name, table) => {
    const { db } = await openPostgres();
    for (const [key, column] of Object.entries<Column>(getTableColumns(table))) {
      const converted = CONVERTED.get(column.dataType);
      if (converted === undefined) throw new Error(`say if it can fail: ${column.dataType}`);
      for (const [kind, value] of REFUSED) {
        const row = { [key]: value() };
        for (const write of [
          () => db.insert(table).values([{}, row] as never),
          () => db.update(table).set(row),
        ]) {
          const error = await outcomeOf(write);
          expect(printed(error), `${key} ${kind}`).not.toContain(MARKER);
          if (converted) expectCannotWrite(error, `${name}.${column.name}`);
          else if (error !== undefined) expect(error).toMatchObject({ name: 'PostgresQueryError' });
        }
      }
    }
  });

  it('covers every way to give a value to a query', async () => {
    const { db } = await openPostgres();
    const { authProvider } = appSchema;
    const other = alias(authProvider, 'other');
    for (const [, value] of REFUSED) {
      const config = value() as Record<string, never>;
      const provider = { id: 'provider-1' } as typeof authProvider.$inferInsert;
      const target = authProvider.id;
      const writes = [
        () =>
          db.insert(authProvider).values(provider).onConflictDoUpdate({ target, set: { config } }),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config })
            .returning(),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config })
            .prepare('x')
            .execute(),
        () => db.update(authProvider).set({ config }).where(eq(authProvider.id, 'x')),
        () => db.select().from(authProvider).where(eq(authProvider.config, config)),
        () => db.select().from(other).where(eq(other.config, config)),
        () => db.query.authProvider.findFirst({ where: eq(authProvider.config, config) }),
        () => db.delete(authProvider).where(eq(authProvider.config, config)),
        () => db.execute(sql`select ${sql.param(config, authProvider.config)}`),
        () => db._.session.all(sql`select ${sql.param(config, authProvider.config)}`),
        () => db.transaction((tx) => tx.insert(authProvider).values({ ...provider, config })),
        () =>
          db.transaction((tx) =>
            tx.transaction((inner) => inner.update(authProvider).set({ config })),
          ),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config: sql.placeholder('config') })
            .prepare('y')
            .execute({ config }),
      ];
      for (const write of writes) {
        expectCannotWrite(await outcomeOf(write), 'auth_provider.config');
      }
    }
    expect(await db.$count(authProvider)).toBe(0);
  });

  it('covers kinds of columns, defaults and updates that the schema does not use yet', async () => {
    let made: () => unknown = () => ({});
    const kinds = pgTable('kinds', {
      id: text('id'),
      plain: json('plain'),
      list: jsonb('list').array(),
      lists: jsonb('lists').array().array(),
      times: timestamp('times').array(),
      exact: numeric('exact', { mode: 'bigint' }),
      large: bigint('large', { mode: 'bigint' }),
      preset: jsonb('preset').$defaultFn(() => made()),
      changed: jsonb('changed').$onUpdateFn(() => made()),
    });
    const db = drizzle(await emptyPostgres(), { schema: { kinds } });
    keepValuesOutOfErrors(db);
    await db.execute(`create table kinds (id text, plain json, list jsonb[], lists jsonb[][],
      times timestamp[], exact numeric, large bigint, preset jsonb, changed jsonb)`);
    const textThatFails = { toString: fail, [Symbol.toPrimitive]: fail };
    for (const [key, value] of [
      ['plain', circular({})],
      ['list', [1, circular({})]],
      ['lists', [[{ toJSON: fail }]]],
      ['times', [new Date(NaN)]],
      ['times', [TIME_THAT_FAILS]],
      ['exact', textThatFails],
    ] as const) {
      const error = await outcomeOf(() => db.insert(kinds).values({ [key]: value }));
      expectCannotWrite(error, `kinds.${key}`);
    }
    for (const maker of [fail, ...[...REFUSED, ...UNASKABLE].map(([, value]) => value)]) {
      made = maker;
      expectCannotWrite(await outcomeOf(() => db.insert(kinds).values({})), 'kinds.preset');
      const insert = () => db.insert(kinds).values({ preset: 1 });
      expectCannotWrite(await outcomeOf(insert), 'kinds.changed');
      expectCannotWrite(await outcomeOf(() => db.update(kinds).set({ id: 'x' })), 'kinds.changed');
    }
    made = () => ({ made: true });
    const row = {
      plain: { a: [1, null] },
      list: [{ a: 1 }, ['b']],
      lists: [[{ a: 1 }], [{ b: 2 }]],
      times: [START],
      exact: 6n,
      large: 5n,
    };
    await db.insert(kinds).values(row);
    expect(await db.select().from(kinds)).toEqual([
      { ...row, id: null, preset: { made: true }, changed: { made: true } },
    ]);
  });

  it('keeps out what an error of a value itself says, when the value belongs to no column', async () => {
    const { db, schema } = await openPostgres();
    await db.insert(schema.account).values(markedAccount);
    const unreadable = Object.defineProperty({}, 'getSQL', { get: fail });
    const failures = [
      () => db.execute(sql`select ${unreadable}`),
      () =>
        db
          .select()
          .from(schema.account)
          .where(sql`1 = ${unreadable}`),
      () => db.execute(sql`select ${circular({})}`.inlineParams()),
      () => db.execute(sql`select ${{ toJSON: fail, toString: fail }}::text`),
      () => db.execute(sql`select ${{ toJSON: fail, toString: fail }}::jsonb`),
      () => db.select({ id: sql`id`.mapWith(fail) }).from(schema.account),
    ];
    for (const failure of failures) {
      const error = await outcomeOf(failure);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ name: 'PostgresQueryError', code: undefined });
    }
  });

  it('does not save an object without a prototype, and its error does not quote it', async () => {
    const { db } = await openPostgres();
    const config = circular(Object.create(null) as object);
    const row = { config } as typeof appSchema.authProvider.$inferInsert;
    const error = await outcomeOf(() => db.insert(appSchema.authProvider).values(row));
    expect(error).toBeInstanceOf(Error);
    expect(printed(error)).not.toContain(MARKER);
    expect(await db.$count(appSchema.authProvider)).toBe(0);
  });

  it('writes everything else as before, and keeps the advice of Drizzle', async () => {
    const { db } = await openPostgres();
    const { authProvider } = appSchema;
    const provider = {
      id: 'provider-1',
      kind: 'local',
      config: {},
      enabled: true,
      allowedEmailDomains: ['example.org'],
      groupRules: {},
    } as const;
    await db.insert(authProvider).values(provider);
    const time = new Date('2026-12-29T10:20:30.123Z');
    const values: [unknown, unknown][] = [
      [
        { b: 1, a: [true, null, undefined], none: undefined },
        { b: 1, a: [true, null, null] },
      ],
      [
        { time, own: { toJSON: () => 'own' } },
        { time: time.toISOString(), own: 'own' },
      ],
      [Object.freeze({ constructor: 'x', getSQL: 1 }), { constructor: 'x', getSQL: 1 }],
      [new Proxy({ a: 1 }, {}), { a: 1 }],
      [[], []],
      [5, 5],
    ];
    for (const [value, stored] of values) {
      const set = { config: value as Record<string, never> };
      const [updated] = await db.update(authProvider).set(set).returning();
      expect(updated).toEqual({
        ...provider,
        ...{ config: stored },
        encryptedSecret: null,
        autoProvision: false,
        defaultRole: 'user',
      });
      const target = authProvider.id;
      const insert = db.insert(authProvider).values(provider).onConflictDoUpdate({ target, set });
      expect(await insert.returning({ config: authProvider.config })).toEqual([{ config: stored }]);
    }
    expect(await outcomeOf(() => db.insert(authProvider).values([]))).toMatchObject({
      message: 'values() must be called with at least one value',
    });
    expect(await outcomeOf(() => db.update(authProvider).set({}))).toMatchObject({
      message: 'No values to set',
    });
  });
});
