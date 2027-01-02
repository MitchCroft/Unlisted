import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import Database from 'better-sqlite3';
import type { Table } from 'drizzle-orm';
import { eq, getTableColumns, is, max, min, relations, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import {
  SQLiteTable,
  alias,
  blob,
  getTableConfig,
  numeric,
  sqliteTable,
  text,
  type SQLiteColumn,
} from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import * as schema from './schema/sqlite.js';
import { SqliteQueryError, keepValuesOutOfErrors } from './sqlite-errors.js';
import { openSqlite } from './sqlite.js';
import { APP, START, addMigration, openTestSqlite, withTempFolder } from './test-support.js';

/**
 * Stands in for personal data. It must not be found anywhere in an error. It is short because
 * JavaScript quotes only the first ten characters of text that is not JSON.
 */
const MARKER = 'mk5f1c';
const DAMAGED = `${MARKER} is not JSON`;

const markedAccount = {
  id: 'account-marked',
  displayName: MARKER,
  email: `${MARKER}@example.org`,
  role: 'user',
  status: 'active',
  createdAt: START,
  updatedAt: START,
} as const;

/** Works for what fails at once and for what fails when awaited. */
async function failureOf(work: () => unknown): Promise<unknown> {
  try {
    await work();
  } catch (error) {
    return error;
  }
  throw new Error('expected the query to fail');
}

/** The error of what fails, and undefined for what works. */
async function outcomeOf(work: () => unknown): Promise<unknown> {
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

/** How a console prints bytes that hold the marker. */
const MARKER_BYTES = inspect(Buffer.from(MARKER)).slice('<Buffer '.length, -1);

const DAMAGED_PROVIDER = sql`insert into auth_provider
  (id, kind, config, enabled, allowed_email_domains, group_rules)
  values ('provider-1', 'local', ${DAMAGED}, 1, '[]', '{}')`;

describe('[logging] stored values stay out of SQLite errors', () => {
  it('names the table and column of damaged JSON, without its text, and leaves it as it is', async () => {
    const { db } = await openTestSqlite();
    db.run(DAMAGED_PROVIDER);
    const { authProvider } = schema;
    const other = alias(authProvider, 'other');
    const reads = [
      () => db.select().from(authProvider),
      () => db.select().from(authProvider).get(),
      () => db.select({ config: authProvider.config }).from(authProvider).all(),
      () => db.select().from(other),
      () => db.select().from(authProvider).leftJoin(other, eq(other.id, authProvider.id)),
      () => db.select().from(authProvider).prepare().execute(),
      () => db.query.authProvider.findFirst(),
      () => db.query.authProvider.findMany().sync(),
      () => db.update(authProvider).set({ enabled: false }).returning(),
      () => db.transaction((transaction) => transaction.select().from(authProvider).all()),
    ];
    for (const read of reads) {
      const error = await failureOf(read);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({
        name: 'SqliteQueryError',
        code: 'UNREADABLE_VALUE',
        table: 'auth_provider',
        column: 'config',
        place: 'auth_provider.config',
      });
      expect(String(error)).toContain('cannot read auth_provider.config');
      expect(String(error)).toContain('"auth_provider"');
      expect(db.values(sql`select config from auth_provider`)).toEqual([[DAMAGED]]);
    }
  });

  it('names the column of damaged JSON in a related record', async () => {
    const client = new Database(':memory:');
    const db = drizzle(client, {
      schema: {
        ...schema,
        identityRelations: relations(schema.identity, ({ one }) => ({
          provider: one(schema.authProvider, {
            fields: [schema.identity.issuer],
            references: [schema.authProvider.id],
          }),
        })),
      },
    });
    keepValuesOutOfErrors(db);
    client.exec(
      `CREATE TABLE identity (id, account_id, issuer, subject, email_at_login, email_verified);
       CREATE TABLE auth_provider (id, kind, config, encrypted_secret, enabled, auto_provision,
         allowed_email_domains, group_rules, default_role);
       INSERT INTO identity (id, issuer) VALUES ('identity-1', 'provider-1')`,
    );
    db.run(DAMAGED_PROVIDER);
    const read = () => db.query.identity.findMany({ with: { provider: true } });
    const error = await failureOf(read);
    expect(printed(error)).not.toContain(MARKER);
    expect(error).toMatchObject({ table: 'auth_provider', column: 'config' });

    db.run(sql`update auth_provider set config = '{"a":[1]}'`);
    expect(await read()).toMatchObject([{ provider: { config: { a: [1] } } }]);
  });

  it('says which constraint a statement broke, without the values it carried', async () => {
    const { db } = await openTestSqlite();
    db.insert(schema.account).values(markedAccount).run();
    const identity = {
      id: 'identity-1',
      accountId: markedAccount.id,
      issuer: MARKER,
      subject: MARKER,
      emailAtLogin: markedAccount.email,
      emailVerified: true,
    };
    db.insert(schema.identity).values(identity).run();
    const other = { ...markedAccount, id: `${MARKER}-2` };
    db.insert(schema.account).values(other).run();
    const account = (id: string | null, name: string | null, role: string): SQL =>
      sql`insert into account
        (id, display_name, email, role, status, created_at, updated_at)
        values (${id}, ${name}, ${MARKER}, ${role}, 'active', 0, 0)`;

    const cases: [() => unknown, { code: string; [name: string]: string | undefined }][] = [
      [
        () => db.insert(schema.account).values(markedAccount),
        { code: 'SQLITE_CONSTRAINT_PRIMARYKEY', table: 'account', column: 'id' },
      ],
      [
        // Of an account of its own, which has nobody yet.
        () => {
          const second = { ...identity, id: 'identity-2', accountId: other.id };
          return db.insert(schema.identity).values(second);
        },
        { code: 'SQLITE_CONSTRAINT_UNIQUE', table: 'identity', column: 'issuer, subject' },
      ],
      [
        () => {
          const second = { ...identity, id: 'identity-2', subject: `${MARKER}-2` };
          return db.insert(schema.identity).values(second);
        },
        { code: 'SQLITE_CONSTRAINT_UNIQUE', table: 'identity', column: 'account_id, issuer' },
      ],
      [
        () => db.run(account(MARKER, null, 'user')),
        { code: 'SQLITE_CONSTRAINT_NOTNULL', table: 'account', column: 'display_name' },
      ],
      [
        () => db.run(account(MARKER, MARKER, MARKER)),
        { code: 'SQLITE_CONSTRAINT_CHECK', constraint: 'account_role_check' },
      ],
      [
        () =>
          db
            .insert(schema.identity)
            .values({ ...identity, id: MARKER, issuer: 'other', accountId: MARKER })
            .run(),
        { code: 'SQLITE_CONSTRAINT_FOREIGNKEY', table: undefined, constraint: undefined },
      ],
    ];
    for (const [work, expected] of cases) {
      const error = await failureOf(work);
      expect(printed(error)).not.toContain(MARKER);
      // SQLite gives these names in a text, so they are not for the log.
      expect(error).toMatchObject({ name: 'SqliteQueryError', place: undefined, ...expected });
      expect(String(error)).toContain(expected.code);
      expect(String(error)).toContain('insert into');
    }
  });

  it('keeps out values that SQLite quotes, however the query is run', async () => {
    const { db } = await openTestSqlite();
    db.insert(schema.account).values(markedAccount).run();
    // SQLite repeats a path that it cannot follow.
    const badPath = sql`json_extract('{}', ${MARKER}) = 1`;
    const { account } = schema;
    const failures = [
      () => db.select().from(account).where(badPath),
      () => db.select().from(account).where(badPath).get(),
      () => db.select().from(account).where(badPath).values(),
      () => db.selectDistinct().from(account).where(badPath).all(),
      () => db.query.account.findFirst({ where: badPath }),
      () => db.query.account.findMany({ where: badPath }).sync(),
      () => db.update(account).set({ status: 'x' }).where(badPath),
      () => db.update(account).set({ status: 'x' }).where(badPath).returning(),
      () => db.delete(account).where(badPath).run(),
      () => db.insert(account).select(db.select().from(account).where(badPath)),
      () => db.$count(account, badPath),
      () => db.run(sql`select 1 where ${badPath}`),
      () => db.all(sql`select 1 where ${badPath}`),
      () => db.get(sql`select 1 where ${badPath}`),
      () => db.values(sql`select 1 where ${badPath}`),
    ];
    for (const failure of failures) {
      const error = await failureOf(failure);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ name: 'SqliteQueryError', code: 'SQLITE_ERROR' });
      expect(String(error)).toContain('json_extract');
    }
  });

  it('keeps out values of a wrong type, and one that could not be read back', async () => {
    const { db } = await openTestSqlite();
    db.insert(schema.account).values(markedAccount).run();
    db.run(sql`create table strict_table (number integer) strict`);
    const unreadable = sql`display_name`.mapWith((value: unknown) => {
      throw Object.assign(new Error(`cannot read ${String(value)}`), { code: value });
    });
    const failures = [
      () => db.run(sql`insert into strict_table values (${MARKER})`),
      () => db.run(sql`insert into strict_table values (${{ name: MARKER }})`),
      () => db.select({ unreadable }).from(schema.account),
    ];
    for (const failure of failures) {
      const error = await failureOf(failure);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ name: 'SqliteQueryError' });
    }
  });

  it('says what is missing only when the query already names it', async () => {
    const { db } = await openTestSqlite();
    const missing = await failureOf(() => db.run(sql`select * from nowhere`));
    expect(String(missing)).toContain('no such table: nowhere');
    const taken = await failureOf(() => db.run(sql`create table account (id text)`));
    expect(String(taken)).toContain('table account already exists');

    // A text search reads the part before a colon as a column.
    db.run(sql`create virtual table search using fts5(body)`);
    const search = await failureOf(() =>
      db.all(sql`select * from search where search match ${`${MARKER}:x`}`),
    );
    expect(printed(search)).not.toContain(MARKER);
    expect(search).toMatchObject({ code: 'SQLITE_ERROR' });
  });

  it('covers transactions, nested ones, and a failure that only shows at the commit', async () => {
    const { db } = await openTestSqlite();
    db.insert(schema.account).values(markedAccount).run();
    db.run(
      sql`create table late (value text references account (id) deferrable initially deferred)`,
    );
    const insert = schema.account;
    const inside = await failureOf(() =>
      db.transaction((transaction) => transaction.insert(insert).values(markedAccount).run()),
    );
    const nested = await failureOf(() =>
      db.transaction((outer) =>
        outer.transaction((inner) => inner.insert(insert).values(markedAccount).run()),
      ),
    );
    const atCommit = await failureOf(() =>
      db.transaction((transaction) => transaction.run(sql`insert into late values (${MARKER})`)),
    );
    for (const error of [inside, nested, atCommit]) {
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({
        name: 'SqliteQueryError',
        code: expect.stringContaining('SQLITE_CONSTRAINT_') as string,
      });
    }
    expect(db.values(sql`select count(*) from late`)).toEqual([[0]]);
  });

  it('keeps stored values out when an upgrade fails, and leaves the data as it was', async () => {
    await withTempFolder(async (folder) => {
      const migrationsFolder = join(folder, 'migrations');
      await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
      const options = { path: join(folder, 'unlisted.db'), migrationsFolder, ...APP };
      const before = await openSqlite(options);
      before.db.insert(schema.account).values(markedAccount).run();
      await before.close();
      await addMigration(migrationsFolder, '0009_uses_stored_text', [
        `UPDATE account SET status = json_extract('{}', display_name)`,
      ]);

      const error = await failureOf(() => openSqlite(options));

      expect(printed(error)).not.toContain(MARKER);
      expect(String(error)).toContain('UPDATE account SET status');
      const client = new Database(options.path, { readonly: true });
      expect(client.prepare('SELECT display_name, status FROM account').all()).toEqual([
        { display_name: MARKER, status: 'active' },
      ]);
      client.close();
    });
  });

  it('passes the settings of a transaction on', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ path, ...APP });
      const other = new Database(path, { timeout: 0 });
      const write = (): void => {
        other.exec('BEGIN IMMEDIATE; ROLLBACK');
      };
      // Nothing is written yet, so only the setting can make the other connection wait.
      database.db.transaction(
        () => {
          expect(write).toThrow('database is locked');
        },
        { behavior: 'immediate' },
      );
      expect(write).not.toThrow();
      other.close();
      await database.close();
    });
  });

  it("leaves the app's own errors, the driver's advice, and results as they are", async () => {
    const { db } = await openTestSqlite();
    const own = new Error('the app changed its mind');
    const thrown = await failureOf(() =>
      db.transaction((transaction) => {
        transaction.insert(schema.account).values(markedAccount).run();
        throw own;
      }),
    );
    expect(thrown).toBe(own);
    expect(await db.$count(schema.account)).toBe(0);

    const asynchronous = await failureOf(() => db.transaction(() => Promise.resolve()));
    expect(String(asynchronous)).toContain('cannot return a promise');

    db.transaction((transaction) => transaction.insert(schema.account).values(markedAccount).run());
    expect(
      await db.select().from(schema.account).where(eq(schema.account.displayName, MARKER)),
    ).toEqual([{ ...markedAccount, addressKnownBy: 'nobody' }]);
  });
});

/** Every column of the schema, so that a new one is checked without a change here. */
const COLUMNS = Object.values<unknown>(schema)
  .filter((table) => is(table, SQLiteTable))
  .flatMap((table) => {
    const { name, columns }: { name: string; columns: SQLiteColumn[] } = getTableConfig(table);
    return columns.map((column): [string, SQLiteTable, SQLiteColumn] => [
      `${name}.${column.name}`,
      table,
      column,
    ]);
  });

/** What the app can write, for each kind of column. */
const NUMBERS = [0, 1, -1, 143, 1.5, 2 ** 31, -(2 ** 31) - 1, 2 ** 70, Infinity].concat(
  Number.MAX_SAFE_INTEGER,
  Number.MIN_SAFE_INTEGER,
);
const TIMES = [0, 1, -1, 999, 8.64e15, -8.64e15]
  .concat(
    Date.parse('2026-12-29T10:20:30Z'),
    Date.parse('2026-12-29T10:20:30.123Z'),
    Date.parse('1931-02-03T04:05:06.789Z'),
  )
  .map((time) => new Date(time));
const TEXTS = ['', '0', '143', 'null', '{}', 'text with ünïcödé and \u0000'];
const JSON_VALUES = [{}, [], { list: [1, null, { a: 'b' }] }, 'text', '', 5, false];
const WRITABLE = new Map<string, readonly unknown[]>([
  ['string', TEXTS],
  ['json', JSON_VALUES],
  ['number', NUMBERS],
  ['date', TIMES],
  ['boolean', [true, false]],
]);

/** An empty database with every column of the schema, none of which has a type or a rule. */
function openWithoutRules() {
  const client = new Database(':memory:');
  const db = drizzle(client, {
    schema: {
      ...schema,
      jobRelations: relations(schema.job, ({ one }) => ({
        person: one(schema.person, {
          fields: [schema.job.personId],
          references: [schema.person.id],
        }),
      })),
      personRelations: relations(schema.person, ({ many }) => ({ jobs: many(schema.job) })),
    },
  });
  keepValuesOutOfErrors(db);
  for (const table of new Set(COLUMNS.map(([, table]) => table))) {
    const { name, columns } = getTableConfig(table);
    client.exec(`CREATE TABLE ${name} (${columns.map((column) => column.name).join(', ')})`);
  }
  return db;
}

describe('[logging] a damaged value in a SQLite database is reported, not read as something else', () => {
  it.each(COLUMNS)(
    'reports text and bytes that do not belong in %s, and leaves them as they are',
    async (name, table, column) => {
      const [tableName, columnName] = name.split('.');
      const bytes = [Buffer.from(DAMAGED), Buffer.from(`{"${MARKER}":1}`), Buffer.alloc(0)];
      for (const stored of column.dataType === 'string' ? bytes : [DAMAGED, ...bytes]) {
        const db = openWithoutRules();
        db.run(sql`insert into ${table} (${sql.identifier(column.name)}) values (${stored})`);

        const error = await failureOf(() => db.select({ value: column }).from(table));

        expect(printed(error)).not.toContain(MARKER);
        expect(printed(error)).not.toContain(MARKER_BYTES);
        expect(error).toMatchObject({
          name: 'SqliteQueryError',
          code: 'UNREADABLE_VALUE',
          table: tableName,
          column: columnName,
          place: name,
        });
        expect(String(error)).toContain(`cannot read ${name}`);
        expect(db.values(sql`select ${column} from ${table}`)).toEqual([[stored]]);
      }
    },
  );

  it.each(COLUMNS)(
    'reads everything that can be written to %s, and an empty value as empty',
    (_name, table, column) => {
      const values = WRITABLE.get(column.dataType);
      if (values === undefined) throw new Error(`list what can be written: ${column.dataType}`);
      const db = openWithoutRules();
      const name = sql.identifier(column.name);
      for (const value of [...values, null]) {
        db.delete(table).run();
        const stored = value === null ? null : sql.param(value, column);
        db.run(sql`insert into ${table} (${name}) values (${stored})`);
        expect(db.select({ value: column }).from(table).all()).toEqual([{ value }]);
      }
    },
  );

  it('keeps what can be written through the types of the real tables', async () => {
    const { db } = await openTestSqlite();
    const { account, authProvider, job, person } = schema;
    db.insert(account).values(markedAccount).run();
    db.insert(person)
      .values({
        id: 'person-1',
        ownerAccountId: markedAccount.id,
        displayName: 'person-1',
        reviewMode: 'every_batch',
        status: 'active',
      })
      .run();
    db.run(sql`insert into job (id, person_id, kind, state, created_at)
      values ('job-1', 'person-1', 'kind', 'state', 0)`);
    expect(db.select().from(job).get()).toMatchObject({
      startedAt: null,
      finishedAt: null,
      exitCode: null,
      attempt: 1,
    });
    for (const attempt of NUMBERS) {
      const [row] = db.update(job).set({ attempt, exitCode: attempt }).returning().all();
      expect(row).toMatchObject({ attempt, exitCode: attempt });
    }
    for (const time of TIMES) {
      const [row] = db.update(job).set({ createdAt: time, startedAt: time }).returning().all();
      expect(row).toMatchObject({ createdAt: time, startedAt: time });
    }
    db.insert(authProvider)
      .values({
        id: 'provider-1',
        kind: 'local',
        config: {},
        enabled: true,
        allowedEmailDomains: [],
        groupRules: {},
      })
      .run();
    // `autoProvision` has the default of the table.
    expect(db.select().from(authProvider).get()).toMatchObject({
      enabled: true,
      autoProvision: false,
    });
  });

  it('reports numbers and bytes that are no time, no yes and no no', async () => {
    const { job, person } = schema;
    const bytes = Buffer.from(MARKER);
    const cases: [SQLiteTable, SQLiteColumn, unknown][] = [
      ...[8.64e15 + 1, -8.64e15 - 1, Infinity, bytes, '1767000000000', '2026-12-29', ''].map(
        (value): [SQLiteTable, SQLiteColumn, unknown] => [job, job.startedAt, value],
      ),
      ...[2, -1, 0.5, bytes, '1', '0', 'true', ''].map(
        (value): [SQLiteTable, SQLiteColumn, unknown] => [person, person.autopilot, value],
      ),
      ...[bytes, '1', ''].map((value): [SQLiteTable, SQLiteColumn, unknown] => [
        job,
        job.exitCode,
        value,
      ]),
    ];
    for (const [table, column, value] of cases) {
      const db = openWithoutRules();
      db.run(sql`insert into ${table} (${sql.identifier(column.name)}) values (${value})`);
      const error = await failureOf(() => db.select({ value: column }).from(table));
      expect(error).toMatchObject({ name: 'SqliteQueryError', column: column.name });
    }
  });

  it.each([
    ['created_at', 'job'],
    ['exit_code', 'job'],
    ['attempt', 'job'],
    ['autopilot', 'person'],
  ])('reports text in %s of the real table %s, however it is read', async (column, table) => {
    const { db } = await openTestSqlite();
    const { job, person } = schema;
    db.insert(schema.account).values(markedAccount).run();
    db.run(sql`insert into person (id, owner_account_id, display_name, review_mode, status)
      values ('person-1', ${markedAccount.id}, 'person-1', 'every_batch', 'active')`);
    db.run(sql`insert into job (id, person_id, kind, state, created_at)
      values ('job-1', 'person-1', 'kind', 'state', 0)`);
    db.run(
      sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = ${DAMAGED} where true`,
    );
    const other = alias(job, 'other');
    const inner = db.select().from(job).innerJoin(person, eq(person.id, job.personId)).as('inner');
    const reads = [
      () => db.select().from(job).innerJoin(person, eq(person.id, job.personId)),
      () => db.select().from(person).leftJoin(other, eq(person.id, other.personId)),
      () => db.select().from(inner),
      () => (table === 'job' ? db.query.job.findFirst() : db.query.person.findMany()),
      () =>
        table === 'job'
          ? db.update(job).set({ logRef: 'x' }).returning()
          : db.update(person).set({ status: 'x' }).returning(),
    ];
    for (const read of reads) {
      const error = await failureOf(read);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ name: 'SqliteQueryError', table, column });
      expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', place: `${table}.${column}` });
    }
    // The last of these saved the row before it could not read it back; a transaction undoes that.
    const state = sql`select job.log_ref, person.status from job, person`;
    const saved = db.values(state);
    expect(saved).toEqual([table === 'job' ? ['x', 'active'] : [null, 'x']]);
    const undone = await failureOf(() =>
      db.transaction((transaction) =>
        table === 'job'
          ? transaction.update(job).set({ logRef: 'y' }).returning().all()
          : transaction.update(person).set({ status: 'y' }).returning().all(),
      ),
    );
    expect(undone).toMatchObject({ table, column });
    expect(db.values(state)).toEqual(saved);
  });

  it('reads related records, whose values come as JSON, in the same way', async () => {
    const db = openWithoutRules();
    const { job, person } = schema;
    const time = new Date('2026-12-29T10:20:30.123Z');
    const big = Number.MAX_SAFE_INTEGER;
    db.run(sql`insert into person (id, autopilot) values ('person-1', 1)`);
    db.run(sql`insert into job (id, person_id, created_at, exit_code, attempt)
      values ('job-1', 'person-1', ${time.getTime()}, -1, ${big})`);
    const jobs = () => db.query.person.findFirst({ with: { jobs: true } });
    const owner = () => db.query.job.findFirst({ with: { person: true } });
    expect(await jobs()).toMatchObject({
      autopilot: true,
      jobs: [{ createdAt: time, startedAt: null, exitCode: -1, attempt: big }],
    });
    expect(await owner()).toMatchObject({ person: { autopilot: true } });

    db.run(sql`update person set autopilot = ${DAMAGED}`);
    const flag = await failureOf(owner);
    expect(flag).toMatchObject({ table: 'person', column: 'autopilot' });
    db.update(person).set({ autopilot: false }).run();
    for (const column of [job.createdAt, job.exitCode]) {
      db.run(sql`update job set ${sql.identifier(column.name)} = ${DAMAGED}`);
      const error = await failureOf(jobs);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ table: 'job', column: column.name });
      db.run(sql`update job set ${sql.identifier(column.name)} = null`);
    }
  });

  it('says that a related record holds bytes, which SQLite cannot put into JSON', async () => {
    const db = openWithoutRules();
    db.run(sql`insert into person (id, display_name) values ('person-1', ${Buffer.from(MARKER)})`);
    db.run(sql`insert into job (id, person_id) values ('job-1', 'person-1')`);
    const error = await failureOf(() => db.query.job.findFirst({ with: { person: true } }));
    expect(printed(error)).not.toContain(MARKER);
    expect(printed(error)).not.toContain(MARKER_BYTES);
    expect(error).toMatchObject({ name: 'SqliteQueryError', code: 'SQLITE_ERROR' });
    expect(String(error)).toContain('JSON cannot hold BLOB values');
    expect(String(error)).toContain('"person"');
  });

  it('checks a lowest or highest value like its column, and leaves raw queries alone', async () => {
    const db = openWithoutRules();
    const { job } = schema;
    const range = () =>
      db.select({ first: min(job.createdAt), last: max(job.createdAt) }).from(job);
    expect(await range()).toEqual([{ first: null, last: null }]);
    db.run(sql`insert into job (created_at) values (0), (1000)`);
    expect(await range()).toEqual([{ first: new Date(0), last: new Date(1000) }]);

    // SQLite sorts text after every number.
    db.run(sql`insert into job (created_at) values (${DAMAGED})`);
    expect(await failureOf(range)).toMatchObject({ table: 'job', column: 'created_at' });
    expect(await db.select({ first: min(job.createdAt) }).from(job)).toEqual([
      { first: new Date(0) },
    ]);
    expect(await db.$count(job)).toBe(3);
    const last = sql`select max(created_at) as last from job`;
    expect(db.all(last)).toEqual([{ last: DAMAGED }]);
    expect(await db.select({ last: sql`max(${job.createdAt})` }).from(job)).toEqual([
      { last: DAMAGED },
    ]);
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

/** The name of a column in the code. */
function keyOf(table: Table, column: SQLiteColumn): string {
  const entry = Object.entries(getTableColumns(table)).find(([, { name }]) => name === column.name);
  if (entry === undefined) throw new Error(`no such column: ${column.name}`);
  return entry[0];
}

function expectCannotWrite(error: unknown, name: string): void {
  const [table, column] = name.split('.');
  expect(printed(error)).not.toContain(MARKER);
  expect(error).toMatchObject({ name: 'SqliteQueryError', table, column });
  expect(error).toMatchObject({ code: 'UNWRITABLE_VALUE', place: name });
  expect(String(error)).toContain(`cannot write ${name}`);
  expect(error).not.toHaveProperty('cause');
}

describe('[logging] a value that cannot be written stays out of SQLite errors', () => {
  it.each(COLUMNS)('names %s, and nothing of the value', async (name, table, column) => {
    const converted = CONVERTED.get(column.dataType);
    if (converted === undefined) throw new Error(`say if it can fail: ${column.dataType}`);
    const db = openWithoutRules();
    for (const [kind, value] of REFUSED) {
      const row = { [keyOf(table, column)]: value() };
      const writes = [
        () => db.insert(table).values(row as never),
        () => db.insert(table).values([{}, row] as never),
        () => db.update(table).set(row),
      ];
      for (const write of writes) {
        const error = await outcomeOf(write);
        expect(printed(error), kind).not.toContain(MARKER);
        if (converted) expectCannotWrite(error, name);
        else if (error !== undefined) expect(error).toMatchObject({ name: 'SqliteQueryError' });
      }
    }
    if (converted) expect(await db.$count(table)).toBe(0);
  });

  it('covers every way to give a value to a query', async () => {
    const db = openWithoutRules();
    const { authProvider } = schema;
    const other = alias(authProvider, 'other');
    for (const [, value] of REFUSED) {
      const config = value() as Record<string, never>;
      const provider = { id: 'provider-1' } as typeof authProvider.$inferInsert;
      const insert = () => db.insert(authProvider).values(provider);
      const placeholder = sql.placeholder('config');
      const writes = [
        () => insert().onConflictDoUpdate({ target: authProvider.id, set: { config } }),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config })
            .returning()
            .all(),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config })
            .toSQL(),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config })
            .prepare(),
        () => db.update(authProvider).set({ config }).where(eq(authProvider.id, 'x')).run(),
        () => db.select().from(authProvider).where(eq(authProvider.config, config)),
        () => db.select().from(other).where(eq(other.config, config)).get(),
        () => db.query.authProvider.findFirst({ where: eq(authProvider.config, config) }),
        () => db.delete(authProvider).where(eq(authProvider.config, config)),
        () => db.$count(authProvider, eq(authProvider.config, config)),
        () => db.run(sql`select ${sql.param(config, authProvider.config)}`),
        () => db.all(sql`select ${sql.param(config, authProvider.config)}`),
        () =>
          db.transaction((tx) =>
            tx
              .insert(authProvider)
              .values({ ...provider, config })
              .run(),
          ),
        () =>
          db.transaction((tx) =>
            tx.transaction((t) => t.update(authProvider).set({ config }).run()),
          ),
        () =>
          db
            .insert(authProvider)
            .values({ ...provider, config: placeholder })
            .prepare()
            .run({ config }),
      ];
      for (const write of writes) {
        expectCannotWrite(await failureOf(write), 'auth_provider.config');
      }
    }
    expect(await db.$count(authProvider)).toBe(0);
  });

  it('covers kinds of columns, defaults and updates that the schema does not use yet', async () => {
    let made: () => unknown = () => ({});
    const kinds = sqliteTable('kinds', {
      id: text('id'),
      bytes: blob('bytes', { mode: 'json' }),
      large: blob('large', { mode: 'bigint' }),
      exact: numeric('exact', { mode: 'bigint' }),
      preset: text('preset', { mode: 'json' }).$defaultFn(() => made()),
      changed: text('changed', { mode: 'json' }).$onUpdateFn(() => made()),
    });
    const db = drizzle(new Database(':memory:'), { schema: { kinds } });
    keepValuesOutOfErrors(db);
    db.run(sql`create table kinds (id text, bytes blob, large blob, exact, preset text, changed)`);
    const textThatFails = { toString: fail, [Symbol.toPrimitive]: fail };
    for (const [key, value] of [
      ['bytes', circular({})],
      ['large', textThatFails],
      ['exact', textThatFails],
    ] as const) {
      const error = await failureOf(() => db.insert(kinds).values({ [key]: value }));
      expectCannotWrite(error, `kinds.${key}`);
    }
    for (const maker of [fail, ...[...REFUSED, ...UNASKABLE].map(([, value]) => value)]) {
      made = maker;
      expectCannotWrite(await failureOf(() => db.insert(kinds).values({})), 'kinds.preset');
      const insert = db.insert(kinds).values({ preset: 1 });
      expectCannotWrite(await failureOf(() => insert), 'kinds.changed');
      const update = () => db.update(kinds).set({ id: 'x' });
      expectCannotWrite(await failureOf(update), 'kinds.changed');
    }
    made = () => ({ made: true });
    db.insert(kinds)
      .values({ bytes: [1], large: 5n, exact: 6n })
      .run();
    expect(db.select().from(kinds).all()).toEqual([
      {
        id: null,
        bytes: [1],
        large: 5n,
        exact: 6n,
        preset: { made: true },
        changed: { made: true },
      },
    ]);
  });

  it('keeps out a value that belongs to no column', async () => {
    const db = openWithoutRules();
    const unreadable = Object.defineProperty({}, 'getSQL', { get: fail });
    const failures = [
      () =>
        db
          .select()
          .from(schema.account)
          .where(sql`1 = ${unreadable}`),
      () => db.run(sql`select ${unreadable}`),
      () => db.all(sql`select ${unreadable}`),
      () => db.get(sql`select ${{ toJSON: fail }}`),
      () => db.all(sql`select ${circular({})}`.inlineParams()),
      () => db.all(sql`select ${Symbol(MARKER)}`.inlineParams()),
    ];
    for (const failure of failures) {
      const error = await failureOf(failure);
      expect(printed(error)).not.toContain(MARKER);
      expect(error).toMatchObject({ name: 'SqliteQueryError' });
    }
  });

  it('trusts only the errors that it made itself', async () => {
    const db = openWithoutRules();
    const throwOurs = (): never => {
      throw new SqliteQueryError(MARKER, { table: MARKER });
    };
    const config = { toJSON: throwOurs };
    const write = () => db.update(schema.authProvider).set({ config });
    expectCannotWrite(await failureOf(write), 'auth_provider.config');
  });

  it('guards a database once, however often it is asked to', () => {
    const db = openWithoutRules();
    const dialect = Reflect.get(db, 'dialect') as { sqlToQuery: unknown };
    const column = schema.authProvider.config;
    const guards = () => [dialect.sqlToQuery, Reflect.get(column, 'mapToDriverValue') as unknown];
    const [ofSql, ofColumn] = guards();
    keepValuesOutOfErrors(db);
    expect(guards()[0]).toBe(ofSql);
    expect(guards()[1]).toBe(ofColumn);
  });

  it('does not save an object without a prototype, and its error does not quote it', async () => {
    const db = openWithoutRules();
    const config = circular(Object.create(null) as object);
    const row = { config } as typeof schema.authProvider.$inferInsert;
    const error = await failureOf(() => db.insert(schema.authProvider).values(row));
    expect(printed(error)).not.toContain(MARKER);
    expect(await db.$count(schema.authProvider)).toBe(0);
  });

  it('writes everything else as before, and keeps the advice of Drizzle', async () => {
    const db = openWithoutRules();
    const { authProvider } = schema;
    const time = new Date('2026-12-29T10:20:30.123Z');
    const values: [unknown, string][] = [
      [{ b: 1, a: [true, null, undefined], none: undefined }, '{"b":1,"a":[true,null,null]}'],
      [{ time, own: { toJSON: () => 'own' } }, '{"time":"2026-12-29T10:20:30.123Z","own":"own"}'],
      [{ inner: Object.assign(Object.create(null) as object, { a: 1 }) }, '{"inner":{"a":1}}'],
      [Object.freeze({ constructor: 'x', getSQL: 1 }), '{"constructor":"x","getSQL":1}'],
      [new Proxy({ a: 1 }, {}), '{"a":1}'],
      [new Map([['a', 1]]), '{}'],
      ['text', '"text"'],
    ];
    for (const [value, stored] of values) {
      const config = value as Record<string, never>;
      db.delete(authProvider).run();
      db.insert(authProvider)
        .values({ id: 'x', config } as unknown as typeof authProvider.$inferInsert)
        .run();
      expect(db.values(sql`select config from auth_provider`)).toEqual([[stored]]);
      db.update(authProvider).set({ config: {} }).run();
      db.update(authProvider).set({ config }).run();
      expect(db.values(sql`select config from auth_provider`)).toEqual([[stored]]);
    }
    db.update(authProvider)
      .set({ id: sql`'y'`, groupRules: authProvider.config })
      .run();
    expect(db.values(sql`select id, group_rules from auth_provider`)).toEqual([['y', '"text"']]);

    const row = (await failureOf(() => db.insert(authProvider).values([]))) as Error;
    expect(row.message).toBe('values() must be called with at least one value');
    const set = (await failureOf(() => db.update(authProvider).set({}))) as Error;
    expect(set.message).toBe('No values to set');
  });
});
