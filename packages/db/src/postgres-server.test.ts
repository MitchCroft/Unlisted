import { cp } from 'node:fs/promises';
import { inspect } from 'node:util';
import { asAccountId } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openDatabase } from './open-database.js';
import { connectPostgres, preparePostgres, type PostgresConnection } from './postgres.js';
import { APP, addMigration, seedAccounts, withTempFolder } from './test-support.js';

/**
 * Opt-in: needs a real Postgres server and a user that may create databases. Each test makes a
 * database of its own and removes it. For example:
 * UNLISTED_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres npx vitest run packages/db
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const alice = asAccountId('account-alice');

async function withServerDatabase(
  run: (connect: () => PostgresConnection, url: string) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const open: PostgresConnection[] = [];
  try {
    const url = new URL(serverUrl ?? '');
    url.pathname = name;
    await run(() => {
      const connection = connectPostgres(url.href, new RecordingLogger());
      open.push(connection);
      return connection;
    }, url.href);
  } finally {
    await Promise.all(open.map((connection) => connection.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

describe.skipIf(serverUrl === undefined)('[migrations] real Postgres server', () => {
  it('creates a new database once when several connections start together', async () => {
    await withServerDatabase(async (connect) => {
      const starts = [connect(), connect(), connect()].map((one) => preparePostgres(one, APP));
      expect(await Promise.all(starts)).toHaveLength(3);
      await preparePostgres(connect(), APP);
    });
  });

  it('applies a slow migration once when several connections start together', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(async (connect) => {
        const { db, schema } = await preparePostgres(connect(), APP);
        await db.insert(schema.account).values(seedAccounts([alice]));
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '0001_slow', [
          'SELECT pg_sleep(0.5)',
          `UPDATE account SET display_name = display_name || '+'`,
        ]);
        let backups = 0;
        const backup = (): Promise<void> => {
          backups += 1;
          return Promise.resolve();
        };
        const connections = [connect(), connect(), connect()];
        await Promise.all(
          connections.map((one) => preparePostgres(one, { ...APP, migrationsFolder, backup })),
        );
        const [account] = await db.select().from(schema.account);
        expect(account?.displayName).toBe(`${alice}+`);
        expect(backups).toBe(1);
      });
    });
  });

  it('records the app version given to openDatabase', async () => {
    await withServerDatabase(async (_connect, url) => {
      const database = await openDatabase({ url, ...APP, logger: new RecordingLogger() });
      try {
        if (database.dialect !== 'postgres') throw new Error('expected Postgres');
        const rows = await database.db.select().from(database.schema.databaseVersion);
        expect(rows.length).toBeGreaterThan(0);
        expect(new Set(rows.map((row) => row.appVersion))).toEqual(new Set([APP.appVersion]));
      } finally {
        await database.close();
      }
    });
  });

  it('is not locked out by a session that was cut off while it held the lock', async () => {
    await withServerDatabase(async (connect) => {
      const holder = connect();
      const cutOff = holder.exclusively(async ({ db }) => {
        await db.execute('SELECT pg_terminate_backend(pg_backend_pid())');
      });
      await expect(cutOff).rejects.toThrow();
      await expect(preparePostgres(connect(), APP)).resolves.toMatchObject({ dialect: 'postgres' });
    });
  });
});

describe.skipIf(serverUrl === undefined)('[logging] real Postgres server', () => {
  const marker = 'marker-5f1c';

  // Migrations run on a session of their own, which the in-process Postgres does not have.
  it('keeps stored values out of the error of a failed migration', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(async (connect) => {
        const { db, schema } = await preparePostgres(connect(), APP);
        await db.insert(schema.account).values(seedAccounts([asAccountId(marker)]));
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_broken', [
          'ALTER TABLE account ALTER display_name TYPE integer USING display_name::integer',
        ]);
        const backup = (): Promise<void> => Promise.resolve();
        const error: unknown = await preparePostgres(connect(), {
          ...APP,
          migrationsFolder,
          backup,
        }).catch((reason: unknown) => reason);
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain(marker);
        expect(error).toMatchObject({ code: '22P02' });
        expect(String(error)).toContain('ALTER TABLE account');
      });
    });
  });

  it('keeps stored values out of errors, in and out of a transaction', async () => {
    await withServerDatabase(async (connect) => {
      const { db } = await preparePostgres(connect(), APP);
      await db.execute('CREATE TABLE late (value text UNIQUE DEFERRABLE INITIALLY DEFERRED)');
      const insertTwice = sql`insert into late values (${marker}), (${marker})`;
      const failures = [
        () => db.execute(insertTwice),
        () => db.transaction((transaction) => transaction.execute(insertTwice)),
        () =>
          db.transaction((transaction) =>
            transaction.execute(sql`select ${marker}::text::integer`),
          ),
      ];
      const codes: unknown[] = [];
      for (const failure of failures) {
        const error: unknown = await failure().catch((reason: unknown) => reason);
        const printed = inspect(error, { depth: null, showHidden: true });
        expect(printed).toContain('Postgres query failed');
        expect(printed).not.toContain(marker);
        codes.push(error instanceof Error && 'code' in error ? error.code : undefined);
      }
      expect(codes).toEqual(['23505', '23505', '22P02']);
    });
  });
});
