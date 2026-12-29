import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { asAccountId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { preparePostgres, type PostgresConnection } from './postgres.js';
import { addMigration, connectPglite, seedAccounts, withTempFolder } from './test-support.js';

const alice = asAccountId('account-alice');

interface Setup {
  readonly client: PGlite;
  readonly connection: PostgresConnection;
  readonly migrationsFolder: string;
}

/** A database at the current version with one account, and a later migration waiting. */
async function withPendingMigration(run: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const client = new PGlite();
    try {
      const connection = connectPglite(client);
      const database = await preparePostgres(connection);
      await database.db.insert(database.schema.account).values(seedAccounts([alice]));
      const migrationsFolder = join(folder, 'migrations');
      await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
      await addMigration(migrationsFolder, '0001_later', [
        `UPDATE account SET display_name = 'changed'`,
      ]);
      await run({ client, connection, migrationsFolder });
    } finally {
      await client.close();
    }
  });
}

async function displayNames(client: PGlite): Promise<unknown[]> {
  return (await client.query('SELECT display_name FROM account')).rows;
}

describe('[migrations] Postgres start-up', () => {
  it('needs no backup for an empty database or one that is up to date', async () => {
    const client = new PGlite();
    const connection = connectPglite(client);
    await preparePostgres(connection);
    await expect(preparePostgres(connection)).resolves.toMatchObject({ dialect: 'postgres' });
    await client.close();
  });

  it('refuses to migrate existing data when no backup step is supplied', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      await expect(preparePostgres(connection, { migrationsFolder })).rejects.toThrow(
        'must be backed up before it is migrated',
      );
      expect(await displayNames(client)).toEqual([{ display_name: alice }]);
    });
  });

  it('runs the backup step before the migration', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      let namesAtBackup: unknown[] = [];
      const backup = async (): Promise<void> => {
        namesAtBackup = await displayNames(client);
      };
      await preparePostgres(connection, { migrationsFolder, backup });
      expect(namesAtBackup).toEqual([{ display_name: alice }]);
      expect(await displayNames(client)).toEqual([{ display_name: 'changed' }]);
    });
  });

  it('does not migrate when the backup step fails', async () => {
    await withPendingMigration(async ({ client, connection, migrationsFolder }) => {
      const backup = (): Promise<void> => Promise.reject(new Error('disk full'));
      await expect(preparePostgres(connection, { migrationsFolder, backup })).rejects.toThrow(
        'disk full',
      );
      expect(await displayNames(client)).toEqual([{ display_name: alice }]);
    });
  });

  it('refuses a database that a newer version has already migrated', async () => {
    await withPendingMigration(async ({ connection, migrationsFolder }) => {
      await preparePostgres(connection, { migrationsFolder, backup: () => Promise.resolve() });
      await expect(preparePostgres(connection)).rejects.toThrow(
        'newer or different version of Unlisted',
      );
    });
  });
});
