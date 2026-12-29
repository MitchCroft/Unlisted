import type * as fs from 'node:fs';
import { unlinkSync } from 'node:fs';
import { cp, mkdir, readdir, rename, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { asAccountId } from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openDatabase } from './open-database.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';
import {
  APP,
  START,
  addMigration,
  readJournal,
  seedAccounts,
  withTempFolder,
} from './test-support.js';

// The real functions, except that a test can make one delete fail. File permissions cannot do that
// here, because they do not apply to root, which is who runs the tests in some containers.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, unlinkSync: vi.fn(actual.unlinkSync) };
});

const DAY_MS = 24 * 60 * 60 * 1000;
const alice = asAccountId('account-alice');
const { entries: shipped } = await readJournal(migrationsFolderFor('sqlite'));
const current = shipped.length;

interface Setup {
  readonly path: string;
  readonly backups: string;
  readonly migrationsFolder: string;
  readonly clock: FakeClock;
  readonly logger: RecordingLogger;
  readonly start: () => Promise<SqliteAppDatabase>;
  /** Starts the app and stops it again. */
  readonly restart: () => Promise<void>;
  /** Puts synthetic files in the backups folder. */
  readonly put: (...names: readonly string[]) => Promise<void>;
  readonly left: () => Promise<string[]>;
}

/** The name of a copy made that long before the clock's first time. */
function copyName(daysAgo: number, { database = 'unlisted.db', version = current } = {}): string {
  const time = new Date(START.getTime() - daysAgo * DAY_MS).toISOString().replace(/[:.]/g, '-');
  return `${database}.v${String(version)}.${time}.before-migration`;
}

/** An existing database with one account, and a private copy of the migrations. */
async function withDatabase(run: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const path = join(folder, 'data', 'unlisted.db');
    const backups = join(folder, 'data', 'backups');
    const migrationsFolder = join(folder, 'migrations');
    await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
    const clock = new FakeClock(START);
    const logger = new RecordingLogger();
    const { appVersion } = APP;
    const start = (): Promise<SqliteAppDatabase> =>
      openSqlite({ path, clock, appVersion, migrationsFolder, logger });
    const first = await start();
    await first.db.insert(first.schema.account).values(seedAccounts([alice]));
    await first.close();
    await mkdir(backups);
    await run({
      path,
      backups,
      migrationsFolder,
      clock,
      logger,
      start,
      restart: async () => {
        await (await start()).close();
      },
      put: async (...names) => {
        for (const name of names) await writeFile(join(backups, name), 'synthetic');
      },
      left: async () => (await readdir(backups)).sort(),
    });
  });
}

function change(path: string, statement: string): void {
  const client = new Database(path);
  client.exec(statement);
  client.close();
}

const sorted = (...names: readonly string[]): string[] => [...names].sort();

describe('[backup-retention] After a successful start', () => {
  it('keeps the newest 3 copies as the clock moves on', async () => {
    await withDatabase(async ({ clock, migrationsFolder, start, left }) => {
      const made: string[] = [];
      for (const step of [1, 2, 3, 4, 5]) {
        clock.advanceMs(DAY_MS);
        await addMigration(migrationsFolder, `later_${String(step)}`, [
          `CREATE TABLE later_${String(step)} (id integer)`,
        ]);
        const database = await start();
        await database.close();
        made.push(basename(database.backupFile ?? ''));
        expect(await left()).toEqual(sorted(...made.slice(-3)));
      }
    });
  });

  it('goes by the time in the name, because v10 sorts before v2', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      const newest = [
        copyName(1, { version: 11 }),
        copyName(2, { version: 10 }),
        copyName(3, { version: 9 }),
      ];
      await put(...newest, copyName(4, { version: 8 }), copyName(5, { version: 2 }));
      await restart();
      expect(await left()).toEqual(sorted(...newest));
    });
  });

  it('removes copies older than 30 days, also when there was nothing to migrate', async () => {
    await withDatabase(async ({ clock, restart, put, left }) => {
      await put(copyName(0), copyName(30), copyName(31));
      await restart();
      expect(await left()).toEqual(sorted(copyName(0), copyName(30)));
      clock.advanceMs(1);
      await restart();
      expect(await left()).toEqual([copyName(0)]);
    });
  });

  it('keeps the newest copy however old it is, so that there is always one', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      await put(copyName(400), copyName(500));
      await restart();
      expect(await left()).toEqual([copyName(400)]);
    });
  });

  it('neither removes nor counts copies dated in the future, whose age is unknown', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      const future = [-1, -2, -3, -4].map((days) => copyName(days));
      await put(...future, copyName(40), copyName(50));
      await restart();
      expect(await left()).toEqual(sorted(...future, copyName(40)));
    });
  });

  it('says how many it removed, without paths', async () => {
    await withDatabase(async ({ path, logger, restart, put }) => {
      await put(copyName(1), copyName(40), copyName(50));
      await restart();
      expect(logger.entries).toEqual([
        { level: 'info', message: expect.any(String) as string, fields: { removed: 2 } },
      ]);
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });
});

describe('[backup-retention] What is never removed', () => {
  it('files whose whole name is not that of a copy of this database', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      const old = copyName(50);
      const others = [
        copyName(50, { database: 'unlisted.db.old' }),
        copyName(50, { database: 'unlisted.db.v2' }),
        copyName(50, { database: 'my-unlisted.db' }),
        copyName(50, { database: 'unlistedxdb' }),
        `${old}.keep`,
        `${old}\n`,
        `${old}-wal`,
        old.replace('.v', '.v0'),
        old.replace(/\.v\d+/, ''),
        'unlisted.db.v2.2026-02-31T00-00-00-000Z.before-migration',
        'unlisted.db',
        'notes.txt',
      ];
      await put(copyName(1), ...others);
      await restart();
      expect(await left()).toEqual(sorted(copyName(1), ...others));
    });
  });

  it('unfinished copies of a neighbour whose name starts the same', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      const neighbour = `${copyName(1, { database: 'unlisted.db.old' })}.partial`;
      const mine = `${copyName(1)}.partial`;
      await put(neighbour, `${neighbour}-journal`, mine, `${mine}-journal`);
      await restart();
      expect(await left()).toEqual(sorted(neighbour, `${neighbour}-journal`));
    });
  });

  it('links and folders, or anything they lead to', async () => {
    await withDatabase(async ({ path, backups, restart, put, left }) => {
      const elsewhere = join(dirname(path), 'elsewhere');
      await mkdir(elsewhere);
      await writeFile(join(elsewhere, 'target'), 'synthetic');
      await put(copyName(1));
      await symlink(join(elsewhere, 'target'), join(backups, copyName(40)));
      await symlink(elsewhere, join(backups, copyName(41)));
      await mkdir(join(backups, copyName(42)));
      await symlink(join(elsewhere, 'target'), join(backups, `${copyName(43)}.partial`));
      const before = await left();
      await restart();
      expect(await left()).toEqual(before);
      expect(await readdir(elsewhere)).toEqual(['target']);
    });
  });

  it('copies in a folder that `backups` only links to', async () => {
    await withDatabase(async ({ path, backups, logger, restart, put, left }) => {
      await put(copyName(1), copyName(40), `${copyName(41)}.partial`);
      const before = await left();
      const elsewhere = join(dirname(path), 'elsewhere');
      await rename(backups, elsewhere);
      await symlink(elsewhere, backups);
      await restart();
      expect(await left()).toEqual(before);
      expect(logger.entries.map(({ level }) => level)).toContain('warn');
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });

  it('any copy, when the migration or the start fails', async () => {
    await withDatabase(async ({ path, migrationsFolder, restart, put, left }) => {
      const existing = [1, 2, 3, 4, 40].map((days) => copyName(days));
      await put(...existing);

      change(
        path,
        `PRAGMA foreign_keys = OFF; INSERT INTO person_access VALUES ('p', 'a', 'view')`,
      );
      await expect(restart()).rejects.toThrow('broken references');
      expect(await left()).toEqual(sorted(...existing));
      change(path, 'DELETE FROM person_access');

      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      expect(await left()).toEqual(sorted(...existing, copyName(0)));
    });
  });
});

describe('[backup-retention] When a copy cannot be removed', () => {
  it('starts anyway, removes the others and logs it without a path', async () => {
    await withDatabase(async ({ path, logger, start, put, left }) => {
      await put(copyName(1), copyName(40), copyName(50));
      vi.mocked(unlinkSync).mockImplementationOnce((file) => {
        throw Object.assign(new Error(`EACCES: permission denied, unlink '${String(file)}'`), {
          code: 'EACCES',
        });
      });
      const database = await start();
      expect(database.db.select().from(database.schema.account).all()).toHaveLength(1);
      await database.close();
      expect(await left()).toHaveLength(2);
      expect(logger.entries).toContainEqual({
        level: 'warn',
        message: expect.any(String) as string,
        fields: { code: 'EACCES' },
      });
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });

  it('reaches the logger given to openDatabase', async () => {
    await withDatabase(async ({ path, clock, logger, put }) => {
      await put(copyName(1), copyName(40));
      const { appVersion } = APP;
      await (await openDatabase({ url: `sqlite:${path}`, clock, appVersion, logger })).close();
      expect(logger.entries).toHaveLength(1);
    });
  });
});

describe('[backup-retention] While a migration keeps failing', () => {
  it('makes one copy in five starts, and it can be restored', async () => {
    await withDatabase(async ({ path, backups, clock, migrationsFolder, restart, left }) => {
      const good = `${migrationsFolder}-good`;
      await cp(migrationsFolder, good, { recursive: true });
      await addMigration(migrationsFolder, 'broken', [
        `UPDATE account SET display_name = 'changed'`,
        'DROP TABLE no_such_table',
      ]);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await expect(restart()).rejects.toThrow('no_such_table');
        clock.advanceMs(60_000);
      }
      expect(await left()).toEqual([copyName(0)]);

      await rename(join(backups, copyName(0)), path);
      const database = await openSqlite({ path, ...APP, migrationsFolder: good });
      const accounts = database.db.select().from(database.schema.account).all();
      expect(accounts.map(({ displayName }) => displayName)).toEqual([alice]);
      await database.close();
    });
  });

  it('makes another copy when the data has changed, and keeps the first', async () => {
    await withDatabase(async ({ path, clock, migrationsFolder, restart, left }) => {
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      // The same length, so only the content tells the two apart.
      change(path, `UPDATE account SET status = 'ACTIVE'`);
      clock.advanceMs(DAY_MS);
      await expect(restart()).rejects.toThrow('no_such_table');
      expect(await left()).toEqual(sorted(copyName(0), copyName(-1)));
    });
  });

  it('leaves nothing unfinished behind when `backups` is a link', async () => {
    await withDatabase(async ({ path, backups, clock, migrationsFolder, restart, left }) => {
      const elsewhere = join(dirname(path), 'elsewhere');
      await rename(backups, elsewhere);
      await symlink(elsewhere, backups);
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        await expect(restart()).rejects.toThrow('no_such_table');
        clock.advanceMs(60_000);
      }
      expect(await left()).toEqual([copyName(0)]);
    });
  });

  it('does not take a damaged copy for a good one', async () => {
    await withDatabase(async ({ migrationsFolder, restart, put, left }) => {
      await put(copyName(1));
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      expect(await left()).toEqual(sorted(copyName(1), copyName(0)));
    });
  });

  it('keeps both the copy it used and the newest when the migration works at last, however old', async () => {
    await withDatabase(async ({ clock, migrationsFolder, start, restart, put, left }) => {
      const fixed = `${migrationsFolder}-fixed`;
      await cp(migrationsFolder, fixed, { recursive: true });
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      const newer = [-1, -2, -3].map((days) => copyName(days));
      await put(...newer);
      clock.advanceMs(40 * DAY_MS);
      await rename(migrationsFolder, `${migrationsFolder}-broken`);
      await rename(fixed, migrationsFolder);
      await addMigration(migrationsFolder, 'fixed', ['CREATE TABLE fixed (id integer)']);
      const database = await start();
      await database.close();
      expect(basename(database.backupFile ?? '')).toBe(copyName(0));
      expect(await left()).toEqual(sorted(copyName(0), copyName(-3)));
    });
  });
});
