import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import Database from 'better-sqlite3';
import { eq, relations, sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { alias } from 'drizzle-orm/sqlite-core';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import * as schema from './schema/sqlite.js';
import { keepValuesOutOfErrors } from './sqlite-errors.js';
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

/** What a console prints, including the stack, the cause and every property. */
const printed = (error: unknown): string =>
  inspect(error, { depth: null, showHidden: true, getters: true });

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
        table: 'auth_provider',
        column: 'config',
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
            fields: [schema.identity.providerId],
            references: [schema.authProvider.id],
          }),
        })),
      },
    });
    keepValuesOutOfErrors(db);
    client.exec(
      `CREATE TABLE identity (id, account_id, provider_id, issuer, subject, email_at_login, email_verified);
       CREATE TABLE auth_provider (id, kind, config, encrypted_secret, enabled, auto_provision,
         allowed_email_domains, group_rules, default_role);
       INSERT INTO identity (id, provider_id) VALUES ('identity-1', 'provider-1')`,
    );
    db.run(DAMAGED_PROVIDER);
    const error = await failureOf(() => db.query.identity.findMany({ with: { provider: true } }));
    expect(printed(error)).not.toContain(MARKER);
    expect(error).toMatchObject({ table: 'auth_provider', column: 'config' });
  });

  it('says which constraint a statement broke, without the values it carried', async () => {
    const { db } = await openTestSqlite();
    db.insert(schema.account).values(markedAccount).run();
    db.run(sql`insert into auth_provider
      (id, kind, config, enabled, allowed_email_domains, group_rules)
      values ('provider-1', 'local', '{}', 1, '[]', '{}')`);
    const identity = {
      id: 'identity-1',
      accountId: markedAccount.id,
      providerId: 'provider-1',
      issuer: MARKER,
      subject: MARKER,
      emailAtLogin: markedAccount.email,
      emailVerified: true,
    };
    db.insert(schema.identity).values(identity).run();
    const account = (id: string | null, name: string | null, role: string): SQL =>
      sql`insert into account values (${id}, ${name}, ${MARKER}, ${role}, 'active', 0, 0)`;

    const cases: [() => unknown, { code: string; [name: string]: string | undefined }][] = [
      [
        () => db.insert(schema.account).values(markedAccount),
        { code: 'SQLITE_CONSTRAINT_PRIMARYKEY', table: 'account', column: 'id' },
      ],
      [
        () => db.insert(schema.identity).values({ ...identity, id: 'identity-2' }),
        { code: 'SQLITE_CONSTRAINT_UNIQUE', table: 'identity', column: 'issuer, subject' },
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
      expect(error).toMatchObject({ name: 'SqliteQueryError', ...expected });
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
    ).toEqual([markedAccount]);
  });
});
