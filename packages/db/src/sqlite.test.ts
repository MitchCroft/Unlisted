import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { chmod, cp, mkdir, readdir, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asAccountId, asPersonId } from '@unlisted/core';
import { FakeClock } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { eq, sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';
import {
  APP,
  START,
  addMigration,
  openTestSqlite,
  ownWords,
  readJournal,
  seedAccounts,
  seedPerson,
  withTempFolder,
} from './test-support.js';

const BROKEN = ownWords('START-20', 'broken references in: person_access');
const STILL_STARTING = {
  ...ownWords('START-17', 'Another process is still starting'),
  origin: { error: 'SqliteError', code: 'SQLITE_BUSY' },
};

const alice = asAccountId('account-alice');
const bob = asAccountId('account-bob');
const person = asPersonId('person-1');
const { appVersion } = APP;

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
      open: () => openSqlite({ path, clock, appVersion, migrationsFolder }),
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
        join(
          setup.path,
          '..',
          'backups',
          'unlisted.db.v19.2026-12-29T00-00-00-000Z.before-migration',
        ),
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
      // The data has changed, so it needs a new copy. The clock has not moved, so that copy would get
      // the same name.
      const client = new Database(setup.path);
      client.exec(`UPDATE account SET status = 'invited'`);
      client.close();
      await expect(setup.open()).rejects.toThrow('already exists');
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
        `INSERT INTO person SELECT id, owner_account_id, display_name, jurisdiction, review_mode, autopilot, status
          FROM new_person`,
        'DROP TABLE new_person',
      ]);

      const database = await setup.open();
      expect(await database.accessRepository.findGrant(person, bob)).toEqual({
        right: 'view',
        permissions: [],
      });
      await database.close();
    });
  });

  it('refuses to start on every attempt when a migration leaves broken references', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_orphans', ['DELETE FROM person']);

      await expect(setup.open()).rejects.toMatchObject(BROKEN);
      await expect(setup.open()).rejects.toMatchObject(BROKEN);
    });
  });

  it('refuses a database that a newer version has already migrated', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const newer = `${setup.migrationsFolder}-newer`;
      await cp(setup.migrationsFolder, newer, { recursive: true });
      await addMigration(newer, '0001_later', ['ALTER TABLE account ADD nickname text']);
      const clock = new FakeClock(START);
      await (
        await openSqlite({ path: setup.path, clock, appVersion, migrationsFolder: newer })
      ).close();

      await expect(setup.open()).rejects.toMatchObject(
        ownWords('START-16', 'newer or different version of Unlisted'),
      );
    });
  });
});

/** SQLite's number for "full": every commit waits until the disk has it. */
const FULL = 2;

describe('[database] SQLite synchronous setting', () => {
  it('is full at the first start and at every later one, also after restoring a copy', async () => {
    await withDatabaseFile(async ({ path, open }) => {
      const settingAtStart = async (): Promise<unknown> => {
        const { db, close } = await open();
        const setting = db.get(sql`PRAGMA synchronous`);
        await close();
        return setting;
      };
      expect(await settingAtStart()).toEqual({ synchronous: FULL });
      expect(await settingAtStart()).toEqual({ synchronous: FULL });
      expect(await settingAtStart()).toEqual({ synchronous: FULL });
      // A copy made before a migration has no write-ahead log.
      const client = new Database(path);
      client.pragma('journal_mode = DELETE');
      client.close();
      expect(await settingAtStart()).toEqual({ synchronous: FULL });
      expect(await settingAtStart()).toEqual({ synchronous: FULL });
    });
  });

  it('is already full while a later start migrates', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_later', [
        'CREATE TABLE seen AS SELECT synchronous FROM pragma_synchronous',
      ]);
      const { db, close } = await setup.open();
      const seen = db.all(sql`SELECT synchronous FROM seen`);
      await close();
      expect(seen).toEqual([{ synchronous: FULL }]);
    });
  });
});

describe('[migrations] SQLite files left by an earlier run', () => {
  it('makes existing files and the backups folder readable only by their owner', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const backups = join(setup.path, '..', 'backups');
      await mkdir(backups);
      // A second connection keeps the -wal and -shm files in place.
      const other = new Database(setup.path);
      other.exec(`UPDATE account SET status = 'invited'`);
      const files = [setup.path, `${setup.path}-wal`, `${setup.path}-shm`];
      for (const file of files) await chmod(file, 0o644);
      await chmod(backups, 0o755);

      const database = await setup.open();
      for (const file of files) expect(await mode(file)).toBe(0o600);
      expect(await mode(backups)).toBe(0o700);
      await database.close();
      other.close();
    });
  });

  it('treats a link to the database as the file itself', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_later', ['DELETE FROM person_access']);
      const link = join(setup.path, '..', '..', 'link.db');
      await symlink(setup.path, link);
      const { migrationsFolder } = setup;
      const clock = new FakeClock(START);
      const database = await openSqlite({ path: link, clock, appVersion, migrationsFolder });
      expect(database.backupFile).toContain(join(setup.path, '..', 'backups'));
      await database.close();
    });
  });

  it('removes unfinished backups of this database and nothing else', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const backups = join(setup.path, '..', 'backups');
      await mkdir(backups);
      const finished = 'unlisted.db.2026-01-01T00-00-00-000Z.before-migration';
      const kept = [finished, `other.db.2026-01-01T00-00-00-000Z.before-migration.partial`];
      for (const name of [...kept, `${finished}.partial`, `${finished}.partial-journal`]) {
        await writeFile(join(backups, name), 'synthetic');
      }
      await (await setup.open()).close();
      expect((await readdir(backups)).sort()).toEqual([...kept].sort());
    });
  });
});

const children: ChildProcess[] = [];

afterEach(() => {
  for (const child of children.splice(0)) child.kill('SIGKILL');
});

/** Starts the app's database code in a process of its own, which then waits to be told to open. */
async function startProcess(path: string, migrationsFolder: string): Promise<ChildProcess> {
  const child = fork(
    fileURLToPath(new URL('./open-in-own-process.ts', import.meta.url)),
    [path, migrationsFolder],
    { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
  );
  children.push(child);
  await once(child, 'message');
  return child;
}

async function openIn(child: ChildProcess): Promise<unknown> {
  const answer = once(child, 'message');
  child.send('open');
  const [message] = (await answer) as unknown[];
  await once(child, 'exit');
  return message;
}

/** Long enough for the other processes to arrive while it runs. */
const SLOW = `CREATE TABLE slow AS WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000000) SELECT count(*) AS total FROM n`;

describe('[migrations] SQLite with several processes starting at once', () => {
  it('applies a migration once and makes one backup', { timeout: 60_000 }, async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      await addMigration(setup.migrationsFolder, '0001_slow', [
        SLOW,
        `UPDATE account SET display_name = display_name || '+'`,
      ]);
      const started = await Promise.all(
        [1, 2, 3].map(() => startProcess(setup.path, setup.migrationsFolder)),
      );
      expect(await Promise.all(started.map(openIn))).toEqual(['opened', 'opened', 'opened']);

      expect(query(setup.path, `SELECT display_name FROM account WHERE id = '${alice}'`)).toEqual([
        { display_name: `${alice}+` },
      ]);
      expect(await readdir(join(setup.path, '..', 'backups'))).toHaveLength(1);
      await (await setup.open()).close();
    });
  });

  it('creates a new database once', { timeout: 60_000 }, async () => {
    await withDatabaseFile(async (setup) => {
      const started = await Promise.all(
        [1, 2, 3].map(() => startProcess(setup.path, setup.migrationsFolder)),
      );
      expect(await Promise.all(started.map(openIn))).toEqual(['opened', 'opened', 'opened']);
      const { entries } = await readJournal(setup.migrationsFolder);
      expect(query(setup.path, 'SELECT count(*) AS n FROM __drizzle_migrations')).toEqual([
        { n: entries.length },
      ]);
    });
  });

  it('waits for the process that is migrating, then gives up clearly', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithData(setup);
      const holder = new Database(`${setup.path}.start-lock`);
      holder.exec('BEGIN EXCLUSIVE');
      const { path, migrationsFolder } = setup;
      const clock = new FakeClock(START);
      await expect(
        openSqlite({ path, migrationsFolder, clock, appVersion, lockTimeoutMs: 50 }),
      ).rejects.toMatchObject(STILL_STARTING);
      holder.close();
      await (await setup.open()).close();
    });
  });

  it(
    'is not locked out by a process that was killed while migrating',
    { timeout: 60_000 },
    async () => {
      await withDatabaseFile(async (setup) => {
        await createWithData(setup);
        const endless = `${setup.migrationsFolder}-endless`;
        await cp(setup.migrationsFolder, endless, { recursive: true });
        await addMigration(endless, '0001_endless', [
          'DELETE FROM person_access',
          SLOW.replace('2000000', '1000000000000'),
        ]);
        const child = await startProcess(setup.path, endless);
        child.send('open');
        const backups = join(setup.path, '..', 'backups');
        await vi.waitFor(
          async () => {
            expect(
              (await readdir(backups)).filter((name) => !name.includes('partial')),
            ).toHaveLength(1);
          },
          { timeout: 20_000 },
        );
        await expect(
          openSqlite({ path: setup.path, ...APP, lockTimeoutMs: 50 }),
        ).rejects.toMatchObject(STILL_STARTING);
        const exit = once(child, 'exit');
        child.kill('SIGKILL');
        await exit;

        const database = await setup.open();
        expect(await database.accessRepository.findGrant(person, bob)).toEqual({
          right: 'view',
          permissions: [],
        });
        await database.close();
      });
    },
  );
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
