import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { asAccountId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { preparePostgres, type PostgresConnection } from './postgres.js';
import {
  APP,
  addMigration,
  connectPglite,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from './test-support.js';

const emptyPostgres = sharedPostgres();
const alice = asAccountId('account-alice');

interface Setup {
  readonly client: PGlite;
  readonly connection: PostgresConnection;
  readonly migrationsFolder: string;
}

/** A database at the current version with one account, and a later migration waiting. */
async function withPendingMigration(run: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const client = await emptyPostgres();
    const connection = connectPglite(client);
    const database = await preparePostgres(connection, APP);
    await database.db.insert(database.schema.account).values(seedAccounts([alice]));
    const migrationsFolder = join(folder, 'migrations');
    await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
    await addMigration(migrationsFolder, '0001_later', [
      `UPDATE account SET display_name = 'changed'`,
    ]);
    await run({ client, connection, migrationsFolder });
  });
}

async function displayNames(client: PGlite): Promise<unknown[]> {
  return (await client.query('SELECT display_name FROM account')).rows;
}

describe('[migrations] Postgres start-up', () => {
  it('needs no backup for an empty database or one that is up to date', async () => {
    const client = await emptyPostgres();
    const connection = connectPglite(client);
    await preparePostgres(connection, APP);
    await expect(preparePostgres(connection, APP)).resolves.toMatchObject({ dialect: 'postgres' });
  });

  it('refuses to migrate existing data when no backup step is supplied', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      await expect(preparePostgres(connection, { ...APP, migrationsFolder })).rejects.toThrow(
        'must be backed up before it is migrated',
      );
      expect(await displayNames(client)).toEqual([{ display_name: alice }]);
    });
  });

  it('counts tables that are not its own as existing data', async () => {
    const client = await emptyPostgres();
    const connection = connectPglite(client);
    await client.query('CREATE TABLE someone_elses (id integer)');
    await expect(preparePostgres(connection, APP)).rejects.toThrow(
      'must be backed up before it is migrated',
    );

    let backups = 0;
    const backup = (): Promise<void> => {
      backups += 1;
      return Promise.resolve();
    };
    await preparePostgres(connection, { ...APP, backup });
    expect(backups).toBe(1);
  });

  it('can try again after the very first migration fails', async () => {
    await withTempFolder(async (folder) => {
      await cp(migrationsFolderFor('postgres'), folder, { recursive: true });
      await addMigration(folder, '0001_broken', ['DROP TABLE no_such_table']);
      const client = await emptyPostgres();
      const connection = connectPglite(client);
      await expect(
        preparePostgres(connection, { ...APP, migrationsFolder: folder }),
      ).rejects.toThrow();
      await expect(preparePostgres(connection, APP)).resolves.toMatchObject({
        dialect: 'postgres',
      });
    });
  });

  it('checks for pending migrations again once it has the lock', async () => {
    await withPendingMigration(async ({ connection, migrationsFolder }) => {
      let backups = 0;
      const backup = (): Promise<void> => {
        backups += 1;
        return Promise.resolve();
      };
      const start = (): Promise<unknown> =>
        preparePostgres(connection, { ...APP, migrationsFolder, backup });
      await Promise.all([start(), start(), start()]);
      expect(backups).toBe(1);
      await start();
    });
  });

  it('runs the backup step before the migration', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      let namesAtBackup: unknown[] = [];
      const backup = async (): Promise<void> => {
        namesAtBackup = await displayNames(client);
      };
      await preparePostgres(connection, { ...APP, migrationsFolder, backup });
      expect(namesAtBackup).toEqual([{ display_name: alice }]);
      expect(await displayNames(client)).toEqual([{ display_name: 'changed' }]);
    });
  });

  it('does not migrate when the backup step fails', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      const backup = (): Promise<void> => Promise.reject(new Error('disk full'));
      await expect(
        preparePostgres(connection, { ...APP, migrationsFolder, backup }),
      ).rejects.toThrow('disk full');
      expect(await displayNames(client)).toEqual([{ display_name: alice }]);
    });
  });

  it('refuses a database that a newer version has already migrated', async () => {
    await withPendingMigration(async ({ connection, migrationsFolder }) => {
      await preparePostgres(connection, {
        ...APP,
        migrationsFolder,
        backup: () => Promise.resolve(),
      });
      await expect(preparePostgres(connection, APP)).rejects.toThrow(
        'newer or different version of Unlisted',
      );
    });
  });
});

/** Everything a failed or refused start must leave alone. */
async function wholeDatabase(client: PGlite): Promise<unknown[]> {
  const queries = [
    `SELECT attrelid::regclass::text AS relation, attname, format_type(atttypid, atttypmod) AS type
      FROM pg_attribute JOIN pg_class ON pg_class.oid = attrelid
      WHERE relnamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'drizzle'))
      ORDER BY 1, attnum`,
    `SELECT query_to_xml(format('SELECT * FROM %I.%I', schemaname, tablename), true, false, '')::text
      FROM pg_tables WHERE schemaname IN ('public', 'drizzle') ORDER BY schemaname, tablename`,
  ];
  const results: unknown[] = [];
  for (const query of queries) results.push((await client.query(query)).rows);
  return results;
}

const stopInsert = (table: string): string[] => [
  `CREATE FUNCTION stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE 'stopped here'; END $$`,
  `CREATE TRIGGER stop BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION stop()`,
];

describe('[migrations] Postgres migration that fails', () => {
  it.each([
    ['at a statement', ['DELETE FROM account', 'DROP TABLE no_such_table']],
    ['when the history is written', stopInsert('drizzle.__drizzle_migrations')],
    ['when the version is written', stopInsert('database_version')],
    [
      'at the commit, because it breaks references',
      [
        'CREATE TABLE child (id text REFERENCES account(id) DEFERRABLE INITIALLY DEFERRED)',
        `INSERT INTO child VALUES ('nobody')`,
      ],
    ],
  ])('leaves everything as it was %s, and a corrected one succeeds', async (_case, statements) => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      const broken = `${migrationsFolder}-broken`;
      await cp(migrationsFolder, broken, { recursive: true });
      await addMigration(broken, '0002_broken', statements);
      const before = await wholeDatabase(client);
      const backup = (): Promise<void> => Promise.resolve();

      await expect(
        preparePostgres(connection, { ...APP, migrationsFolder: broken, backup }),
      ).rejects.toThrow('Postgres query failed');
      expect(await wholeDatabase(client)).toEqual(before);
      await preparePostgres(connection, { ...APP, migrationsFolder, backup });
      expect(await displayNames(client)).toEqual([{ display_name: 'changed' }]);
    });
  });
});

describe('[database-version] Postgres database that is refused', () => {
  const noBackup = (): Promise<void> => Promise.reject(new Error('the backup step ran'));

  it.each([
    ['an index on a column called version', 'CREATE INDEX database_version ON other (version)'],
    ['an index on another column', 'CREATE INDEX database_version ON other (label)'],
  ])('is unchanged and not backed up when its name belongs to %s', async (_case, create) => {
    const client = await emptyPostgres();
    await client.exec(`CREATE TABLE other (version integer, label text); ${create}`);
    const before = await wholeDatabase(client);
    await expect(
      preparePostgres(connectPglite(client), { ...APP, backup: noBackup }),
    ).rejects.toThrow('The name database_version is already used by something else');
    expect(await wholeDatabase(client)).toEqual(before);
  });

  it.each([
    ['version', 'ALTER version TYPE text'],
    ['version', 'ALTER version TYPE bigint'],
    ['app_version', 'ALTER app_version TYPE integer USING NULL'],
    ['applied_at', 'ALTER applied_at TYPE text'],
    ['applied_at', 'DROP applied_at'],
  ])('is unchanged and not backed up when %s changed: %s', async (column, change) => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      await client.exec(`ALTER TABLE database_version ${change}`);
      const before = await wholeDatabase(client);
      await expect(
        preparePostgres(connection, { ...APP, migrationsFolder, backup: noBackup }),
      ).rejects.toThrow(`The table database_version has been changed (columns: ${column})`);
      expect(await wholeDatabase(client)).toEqual(before);
    });
  });

  it('is not quoted: the message leaves out text found where the version should be', async () => {
    const client = await emptyPostgres();
    await client.exec(
      `CREATE TABLE database_version (version text); INSERT INTO database_version VALUES ('marker-5f1c')`,
    );
    const error: unknown = await preparePostgres(connectPglite(client), {
      ...APP,
      backup: noBackup,
    }).catch((reason: unknown) => reason);
    expect(String(error)).toContain('version number does not match its migration history');
    expect(String(error)).not.toMatch(/marker|NaN/);
  });
});

describe('[testing] the shared in-process Postgres', () => {
  it('does not carry settings or locks from one test to the next', async () => {
    const before = await emptyPostgres();
    await before.exec(`SET TIME ZONE 'Australia/Hobart'; SELECT pg_advisory_lock(1)`);
    const after = await emptyPostgres();
    expect((await after.query('SHOW TIME ZONE')).rows).not.toEqual([
      { TimeZone: 'Australia/Hobart' },
    ]);
    expect((await after.query(`SELECT 1 FROM pg_locks WHERE locktype = 'advisory'`)).rows).toEqual(
      [],
    );
  });
});
