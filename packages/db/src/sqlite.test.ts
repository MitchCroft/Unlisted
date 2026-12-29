import { cp, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { asAccountId, asPersonId } from '@unlisted/core';
import { FakeClock } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';
import {
  START,
  addMigration,
  openTestSqlite,
  seedAccounts,
  seedPerson,
  withTempFolder,
} from './test-support.js';

const alice = asAccountId('account-alice');
const bob = asAccountId('account-bob');
const person = asPersonId('person-1');

interface Setup {
  readonly path: string;
  readonly migrationsFolder: string;
  readonly open: () => Promise<SqliteAppDatabase>;
}

/** A database file and a private copy of the migrations, so a test can add "future" ones. */
async function withDatabaseFile(run: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const path = join(folder, 'data', 'unlisted.db');
    const migrationsFolder = join(folder, 'migrations');
    await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
    const clock = new FakeClock(START);
    await run({
      path,
      migrationsFolder,
      open: () => openSqlite({ path, clock, migrationsFolder }),
    });
  });
}

async function createWithData({ open }: Setup): Promise<void> {
  const database = await open();
  await database.db.insert(database.schema.account).values(seedAccounts([alice, bob]));
  await database.db.insert(database.schema.person).values(seedPerson(person, alice));
  await database.db
    .insert(database.schema.personAccess)
    .values({ personId: person, accountId: bob, rights: 'view' });
  await database.close();
}

/** Reads a database file directly, without migrating it. */
function query(path: string, statement: string): unknown[] {
  const client = new Database(path, { readonly: true });
  try {
    return client.prepare(statement).all();
  } finally {
    client.close();
  }
}

const mode = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;

describe('[migrations] SQLite start-up', () => {
  it('creates a new database, readable only by its owner, with nothing to back up', async () => {
    await withDatabaseFile(async ({ path, open }) => {
      const database = await open();
      expect(await database.accessRepository.findOwner(person)).toBeUndefined();
      expect(database.backupFile).toBeUndefined();
      expect(await mode(path)).toBe(0o600);
      expect(await mode(join(path, '..'))).toBe(0o700);
      await database.close();
    });
  });

  it('keeps data and takes no backup when nothing has to be migrated', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const database = await setup.open();
      expect(await database.accessRepository.findOwner(person)).toBe(alice);
      expect(database.backupFile).toBeUndefined();
      await database.close();
    });
  });

  it('copies the database before applying a pending migration', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_later', [
        'ALTER TABLE account ADD nickname text',
        `UPDATE account SET display_name = 'changed'`,
      ]);

      const database = await setup.open();
      const [account] = await database.db
        .select()
        .from(database.schema.account)
        .where(eq(database.schema.account.id, alice));
      expect(account?.displayName).toBe('changed');
      await database.close();

      const backup = database.backupFile ?? '';
      expect(backup).toBe(
        join(setup.path, '..', 'backups', 'unlisted.db.2026-12-29T00-00-00-000Z.before-migration'),
      );
      expect(query(backup, 'SELECT display_name FROM account ORDER BY id')).toEqual([
        { display_name: alice },
        { display_name: bob },
      ]);
      expect(await mode(backup)).toBe(0o600);
      expect(await mode(join(backup, '..'))).toBe(0o700);
      expect(await readdir(join(backup, '..'))).toHaveLength(1);
    });
  });

  it('does not migrate when the backup cannot be written', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_later', ['DELETE FROM person']);
      await writeFile(join(setup.path, '..', 'backups'), 'not a folder');

      await expect(setup.open()).rejects.toThrow(/EEXIST|ENOTDIR/);
      expect(query(setup.path, 'SELECT id FROM person')).toEqual([{ id: person }]);
    });
  });

  it('never replaces an existing backup', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_broken', ['DROP TABLE no_such_table']);
      await expect(setup.open()).rejects.toThrow('no_such_table');
      // The clock has not moved, so the second attempt picks the same name.
      await expect(setup.open()).rejects.toThrow('EEXIST');
      expect(await readdir(join(setup.path, '..', 'backups'))).toHaveLength(1);
    });
  });

  it('leaves the database as it was when a migration fails', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_broken', [
        'DELETE FROM person',
        'ALTER TABLE no_such_table ADD nickname text',
      ]);

      await expect(setup.open()).rejects.toThrow('no_such_table');
      expect(query(setup.path, 'SELECT id FROM person')).toEqual([{ id: person }]);
      expect(await readdir(join(setup.path, '..', 'backups'))).toHaveLength(1);
    });
  });

  it('keeps child rows when a migration rebuilds their parent table', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_rebuild', [
        'CREATE TABLE new_person AS SELECT * FROM person',
        'DROP TABLE person',
        `CREATE TABLE person (id text PRIMARY KEY NOT NULL, owner_account_id text NOT NULL REFERENCES account(id),
          display_name text NOT NULL, jurisdiction text, review_mode text NOT NULL, autopilot integer NOT NULL, status text NOT NULL)`,
        'INSERT INTO person SELECT * FROM new_person',
        'DROP TABLE new_person',
      ]);

      const database = await setup.open();
      expect(await database.accessRepository.findGrant(person, bob)).toBe('view');
      await database.close();
    });
  });

  it('refuses to start on every attempt when a migration leaves broken references', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_orphans', ['DELETE FROM person']);

      await expect(setup.open()).rejects.toThrow('broken references in: person_access');
      await expect(setup.open()).rejects.toThrow('broken references in: person_access');
    });
  });

  it('refuses a database that a newer version has already migrated', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const newer = `${setup.migrationsFolder}-newer`;
      await cp(setup.migrationsFolder, newer, { recursive: true });
      await addMigration(newer, '0001_later', ['ALTER TABLE account ADD nickname text']);
      const clock = new FakeClock(START);
      await (await openSqlite({ path: setup.path, clock, migrationsFolder: newer })).close();

      await expect(setup.open()).rejects.toThrow('newer or different version of Unlisted');
    });
  });
});

describe('[isolation-rule-3] SQLite foreign keys', () => {
  it('are enforced on every connection', async () => {
    const { db, schema, close } = await openTestSqlite();
    await expect(
      (async () => {
        await db.insert(schema.person).values(seedPerson(person, alice));
      })(),
    ).rejects.toThrow();
    await close();
  });
});
