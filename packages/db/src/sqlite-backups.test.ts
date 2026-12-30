import type * as fs from 'node:fs';
import {
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import {
  cp,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { constants } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { PROBLEM_CODES, asAccountId } from '@unlisted/core';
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
  keepFirstMigrations,
  ownWords,
  readJournal,
  seedAccounts,
  withTempFolder,
} from './test-support.js';

// The real functions, except that a test can make one fail or see the order of calls. File permissions
// cannot make one fail here, because they do not apply to root, which is who runs the tests in some containers.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return {
    ...actual,
    fsyncSync: vi.fn(actual.fsyncSync),
    openSync: vi.fn(actual.openSync),
    readSync: vi.fn(actual.readSync),
    readdirSync: vi.fn(actual.readdirSync),
    renameSync: vi.fn(actual.renameSync),
    statSync: vi.fn(actual.statSync),
    unlinkSync: vi.fn(actual.unlinkSync),
  };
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
  /** Puts whole copies there, each of the version in its name. */
  readonly putWhole: (...names: readonly string[]) => void;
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
      putWhole: (...names) => {
        for (const name of names) {
          writeCopy(join(backups, name), Number(/\.v(\d+)\./.exec(name)?.[1]));
        }
      },
      left: async () => (await readdir(backups)).sort(),
    });
    // For every test in this file, so that a new warning cannot come without a code.
    for (const { message, fields } of logger.entries.filter(({ level }) => level !== 'info')) {
      expect(Object.keys(PROBLEM_CODES), message).toContain(fields['problemCode']);
    }
  });
}

function change(path: string, statement: string): void {
  const client = new Database(path);
  client.exec(statement);
  client.close();
}

/** A whole database that holds this many migrations, as a real copy of that version does. */
function writeCopy(file: string, version: number): void {
  change(file, 'CREATE TABLE __drizzle_migrations (hash text); CREATE TABLE filler (content text)');
  for (let step = 0; step < version; step += 1) {
    change(file, `INSERT INTO __drizzle_migrations VALUES ('step')`);
  }
}

function setClock(clock: FakeClock, time: Date): void {
  clock.advanceMs(time.getTime() - clock.now().getTime());
}

/** Upgrades by one version with the clock at that time, and returns the name of the copy it made. */
async function upgradeAt({ clock, migrationsFolder, start }: Setup, time: Date): Promise<string> {
  setClock(clock, time);
  const { entries } = await readJournal(migrationsFolder);
  const tag = `later_${String(entries.length)}`;
  await addMigration(migrationsFolder, tag, [`CREATE TABLE ${tag} (id integer)`]);
  const database = await start();
  await database.close();
  return basename(database.backupFile ?? '');
}

const day = (number: number): Date => new Date(START.getTime() + number * DAY_MS);
const IN_1970 = new Date(60_000);

const sorted = (...names: readonly string[]): string[] => [...names].sort();

/** Runs something while opening one of the copies fails, after the first few times. */
async function whileUnreadable(
  name: string,
  opensThatWork: number,
  run: () => Promise<unknown>,
  code = 'EACCES',
): Promise<void> {
  const { openSync: open } = await vi.importActual<typeof fs>('node:fs');
  let opened = 0;
  vi.mocked(openSync).mockImplementation((file, ...rest) => {
    if (basename(String(file)) === name) {
      opened += 1;
      if (opened > opensThatWork) throw systemError(code, String(file));
    }
    return open(file, ...rest);
  });
  try {
    await run();
  } finally {
    vi.mocked(openSync).mockReset();
  }
}

/** The copies that warnings name, one by one or as a list. */
function copiesNamedIn(logger: RecordingLogger): unknown[] {
  return logger.entries
    .filter(({ level }) => level === 'warn')
    .flatMap(({ fields }) => {
      if (Array.isArray(fields['copies'])) return fields['copies'] as unknown[];
      const { version, takenAt, code } = fields;
      return [{ version, takenAt, code }];
    });
}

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
    await withDatabase(async ({ path, logger, restart, putWhole }) => {
      putWhole(copyName(1), copyName(40), copyName(50));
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
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringContaining('is not a real folder') as string,
          fields: { problemCode: 'BACKUP-01' },
        },
      ]);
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
      await expect(restart()).rejects.toMatchObject(ownWords('START-20', 'broken references'));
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
        fields: { problemCode: 'DISK-01', error: 'Error', code: 'EACCES' },
      });
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });

  it('reaches the logger given to openDatabase', async () => {
    await withDatabase(async ({ path, clock, logger, putWhole }) => {
      putWhole(copyName(1), copyName(40));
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

/**
 * An upgrade that fails until `repair` is called. What it leaves is the copy of each try, so the
 * tests below change the data and the clock between tries.
 */
async function breakUpgrades({ migrationsFolder, restart, clock }: Setup): Promise<{
  readonly failAt: (time: Date) => Promise<void>;
  readonly repair: () => Promise<void>;
}> {
  const good = `${migrationsFolder}-good`;
  await cp(migrationsFolder, good, { recursive: true });
  await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
  return {
    failAt: async (time) => {
      setClock(clock, time);
      await expect(restart()).rejects.toThrow('no_such_table');
    },
    repair: async () => {
      await rename(migrationsFolder, `${migrationsFolder}-broken`);
      await rename(good, migrationsFolder);
    },
  };
}

const setStatus = (path: string, status: string): void => {
  change(path, `UPDATE account SET status = '${status}'`);
};

/** The data in a copy, as far as `setStatus` changes it. */
function statusIn(file: string): unknown {
  const copy = new Database(file, { readonly: true });
  try {
    return copy.prepare('SELECT status FROM account').pluck().get();
  } finally {
    copy.close();
  }
}

describe('[backup-retention] An upgrade on the same data as in an earlier copy', () => {
  interface Story {
    readonly tries: (
      setup: Setup,
      failAt: (time: Date) => Promise<void>,
      original: string,
    ) => Promise<void>;
    /** The data when the upgrade works. */
    readonly status: string;
  }
  const stories: [string, Story][] = [
    [
      'a try in 1970 left it, after one with the right clock',
      {
        tries: async ({ path }, failAt) => {
          await failAt(day(1));
          setStatus(path, 'changed');
          await failAt(IN_1970);
        },
        status: 'changed',
      },
    ],
    [
      'the data was changed and changed back',
      {
        tries: async ({ path }, failAt) => {
          await failAt(day(0));
          setStatus(path, 'changed');
          await failAt(day(1));
          setStatus(path, 'active');
        },
        status: 'active',
      },
    ],
    [
      'the original file was put back',
      {
        tries: async ({ path }, failAt, original) => {
          await failAt(day(0));
          setStatus(path, 'changed');
          await failAt(day(1));
          await cp(original, path);
        },
        status: 'active',
      },
    ],
  ];

  it.each(stories)(
    'still has its data in a copy 60 days later, when %s',
    async (_name, { tries, status }) => {
      await withDatabase(async (setup) => {
        const { path, backups, clock, restart, left } = setup;
        const original = `${path}-original`;
        await cp(path, original);
        const { failAt, repair } = await breakUpgrades(setup);
        await tries(setup, failAt, original);
        await repair();
        const used = await upgradeAt(setup, day(2));
        const statuses = async (): Promise<unknown[]> =>
          (await left()).map((name) => statusIn(join(backups, name)));
        expect(await statuses()).toContain(status);
        setClock(clock, day(62));
        await restart();
        expect(await statuses()).toContain(status);
        expect(await left()).toEqual([used]);
      });
    },
  );

  it('makes at most one more copy in five tries that fail', async () => {
    await withDatabase(async (setup) => {
      const { path, left } = setup;
      const { failAt } = await breakUpgrades(setup);
      await failAt(day(0));
      setStatus(path, 'changed');
      await failAt(day(1));
      setStatus(path, 'active');
      for (const time of [2, 3, 4, 5, 6]) await failAt(day(time));
      expect(await left()).toEqual(sorted(copyName(0), copyName(-1), copyName(-2)));
    });
  });

  it('does not push out the copy of the upgrade before, because the same data counts once', async () => {
    await withDatabase(async (setup) => {
      const { path, left } = setup;
      const upgradeBefore = await upgradeAt(setup, day(0));
      const { failAt, repair } = await breakUpgrades(setup);
      await failAt(day(1));
      setStatus(path, 'changed');
      await failAt(day(2));
      setStatus(path, 'active');
      await repair();
      const used = await upgradeAt(setup, day(3));
      const version = current + 1;
      expect(used).toBe(copyName(-3, { version }));
      expect(await left()).toEqual(sorted(upgradeBefore, copyName(-2, { version }), used));
    });
  });

  // The other copy is then dated after the upgrade, which shows that the dates cannot be trusted.
  it('uses the earlier copy again when the other one is dated later than now, and keeps both', async () => {
    await withDatabase(async (setup) => {
      const { path, clock, restart, left } = setup;
      const { failAt, repair } = await breakUpgrades(setup);
      await failAt(day(0));
      setStatus(path, 'changed');
      await failAt(day(19));
      setStatus(path, 'active');
      await repair();
      expect(await upgradeAt(setup, day(10))).toBe(copyName(0));
      setClock(clock, day(60));
      await restart();
      expect(await left()).toEqual(sorted(copyName(0), copyName(-19)));
    });
  });

  // Neither would be the newest of its version, so a later start could remove the one that was used.
  it('refuses to start when the other copy has exactly the time of now, and keeps both', async () => {
    await withDatabase(async (setup) => {
      const { path, restart, left } = setup;
      const { failAt } = await breakUpgrades(setup);
      await failAt(day(0));
      setStatus(path, 'changed');
      await failAt(day(1));
      setStatus(path, 'active');
      await expect(restart()).rejects.toThrow('already exists');
      expect(await left()).toEqual(sorted(copyName(0), copyName(-1)));
    });
  });

  it.each([
    ['cut short', { named: current, holds: current, bytesLost: 10 }],
    ['renamed and holds another version', { named: current, holds: current + 1, bytesLost: 0 }],
    ['of another version', { named: current + 1, holds: current + 1, bytesLost: 0 }],
  ])(
    'uses the earlier copy again when the one in between is %s, and keeps it',
    async (_name, { named, holds, bytesLost }) => {
      await withDatabase(async (setup) => {
        const { backups, clock, restart, left } = setup;
        const { failAt, repair } = await breakUpgrades(setup);
        await failAt(day(0));
        const between = join(backups, copyName(-1, { version: named }));
        writeCopy(between, holds);
        await truncate(between, statSync(between).size - bytesLost);
        await repair();
        expect(await upgradeAt(setup, day(2))).toBe(copyName(0));
        setClock(clock, day(62));
        await restart();
        expect(await left()).toEqual(sorted(copyName(0), basename(between)));
      });
    },
  );

  it('keeps the copy it used for that start, when the one in between could not be read at first', async () => {
    await withDatabase(async (setup) => {
      const { path, left } = setup;
      const { failAt, repair } = await breakUpgrades(setup);
      await failAt(day(0));
      setStatus(path, 'changed');
      await failAt(day(1));
      setStatus(path, 'active');
      await repair();
      const { openSync: open } = await vi.importActual<typeof fs>('node:fs');
      // Once to compare it and once to look inside. After the upgrade it can be read.
      let failures = 2;
      vi.mocked(openSync).mockImplementation((file, ...rest) => {
        if (failures > 0 && basename(String(file)) === copyName(-1)) {
          failures -= 1;
          throw systemError('EIO', String(file));
        }
        return open(file, ...rest);
      });
      try {
        expect(await upgradeAt(setup, day(60))).toBe(copyName(0));
      } finally {
        vi.mocked(openSync).mockReset();
      }
      expect(failures).toBe(0);
      expect(await left()).toEqual(sorted(copyName(0), copyName(-1)));
    });
  });

  it('says which copy it could not read, without a path, and makes another', async () => {
    await withDatabase(async (setup) => {
      const { path, logger, left } = setup;
      const { failAt } = await breakUpgrades(setup);
      await failAt(day(0));
      const { openSync: open } = await vi.importActual<typeof fs>('node:fs');
      vi.mocked(openSync).mockImplementation((file, ...rest) => {
        if (basename(String(file)) === copyName(0)) throw systemError('EIO', String(file));
        return open(file, ...rest);
      });
      try {
        await failAt(day(1));
      } finally {
        vi.mocked(openSync).mockReset();
      }
      expect(await left()).toEqual(sorted(copyName(0), copyName(-1)));
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.any(String) as string,
          fields: {
            problemCode: 'DISK-01',
            count: 1,
            copies: [{ version: current, takenAt: day(0).toISOString(), code: 'EIO' }],
          },
        },
      ]);
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });
});

describe('[backup-retention] Comparing more copies than are kept', () => {
  /** Whole copies of one version from the last days, newest first, of the same size with other data. */
  function putWholeCopies(backups: string, count: number): string[] {
    const names = Array.from({ length: count }, (_, position) => copyName(position + 1));
    for (const [position, name] of names.entries()) {
      writeCopy(join(backups, name), current);
      change(join(backups, name), `INSERT INTO filler VALUES ('${String(position)}')`);
    }
    const sizes = names.map((name) => statSync(join(backups, name)).size);
    expect(new Set(sizes).size).toBe(1);
    return names;
  }

  // The app looks inside each copy before it compares them.
  it.each([
    ['the newest cannot be read', 0, 0],
    ['one in the middle cannot be read', 2, 0],
    ['the newest can be looked into but not compared', 0, 1],
    ['one in the middle can be looked into but not compared', 2, 1],
  ])(
    'removes nothing because of a failure and names the copy once, when %s',
    async (_name, position, opensThatWork) => {
      await withDatabase(async ({ path, backups, logger, restart, left }) => {
        const names = putWholeCopies(backups, 5);
        await whileUnreadable(names[position] ?? '', opensThatWork, restart);
        // What goes is past the 3 newest that can be read.
        expect(await left()).toEqual(sorted(...names.slice(0, opensThatWork === 0 ? 4 : 3)));
        expect(copiesNamedIn(logger)).toEqual([
          { code: 'EACCES', version: current, takenAt: day(-position - 1).toISOString() },
        ]);
        expect(logger.contains(dirname(path))).toBe(false);
      });
    },
  );

  it.each([
    ['the newest', 0],
    ['one in the middle', 2],
  ])(
    'removes nothing because of a failure and names the copy once, when %s opens but its content cannot be read',
    async (_name, position) => {
      await withDatabase(async ({ path, backups, logger, restart, left }) => {
        const names = putWholeCopies(backups, 5);
        const failing = join(backups, names[position] ?? '');
        const { ino } = statSync(failing);
        const { readSync: read } = await vi.importActual<typeof fs>('node:fs');
        vi.mocked(readSync).mockImplementation((handle, buffer, ...rest) => {
          // Looking inside gives a place to read from, and still works.
          if (rest.length === 0 && fstatSync(handle).ino === ino) throw systemError('EIO', failing);
          return read(handle, buffer, ...rest);
        });
        try {
          await restart();
        } finally {
          vi.mocked(readSync).mockReset();
        }
        // What goes is past the 3 newest.
        expect(await left()).toEqual(sorted(...names.slice(0, 3)));
        expect(copiesNamedIn(logger)).toEqual([
          { code: 'EIO', version: current, takenAt: day(-position - 1).toISOString() },
        ]);
        expect(logger.contains(dirname(path))).toBe(false);
      });
    },
  );

  it.each([
    ['from the beginning', 0],
    ['from the first comparison on', 1],
  ])(
    'names a copy that cannot be read %s once in a start that upgrades',
    async (_name, opensThatWork) => {
      await withDatabase(async (setup) => {
        const { path, logger, left } = setup;
        const { failAt, repair } = await breakUpgrades(setup);
        for (const time of [1, 2, 3, 4]) {
          setStatus(path, `state${String(time)}`);
          await failAt(day(time));
        }
        await repair();
        setStatus(path, 'state5');
        // Compared with the database before the upgrade, and with the other copies after it.
        await whileUnreadable(copyName(-3), opensThatWork, () => upgradeAt(setup, day(5)));
        expect(copiesNamedIn(logger)).toEqual([
          { code: 'EACCES', version: current, takenAt: day(3).toISOString() },
        ]);
        expect(await left()).toEqual([-2, -3, -4, -5].map((days) => copyName(days)));
      });
    },
  );

  // Each start would otherwise read a large database several times.
  it('does not compare them when none would go', async () => {
    await withDatabase(async (setup) => {
      const { path, backups, restart, left } = setup;
      await upgradeAt(setup, day(1));
      const { failAt, repair } = await breakUpgrades(setup);
      for (const time of [2, 3, 4]) {
        setStatus(path, `state${String(time)}`);
        await failAt(day(time));
      }
      await repair();
      const names = await left();
      expect(names).toHaveLength(4);
      vi.mocked(openSync).mockClear();
      await restart();
      const opened = vi.mocked(openSync).mock.calls.map(([file]) => String(file));
      // Once each, to look inside.
      expect(opened.filter((file) => dirname(file) === backups).sort()).toEqual(
        names.map((name) => join(backups, name)),
      );
      expect(await left()).toEqual(names);
    });
  });
});

describe('[backup-retention] When the clock was wrong', () => {
  it('keeps the copy of an upgrade in 1970 once the clock is right', async () => {
    await withDatabase(async (setup) => {
      const earlier = await upgradeAt(setup, day(1));
      const latest = await upgradeAt(setup, IN_1970);
      setClock(setup.clock, day(2));
      await setup.restart();
      expect(await setup.left()).toEqual(sorted(earlier, latest));
      setClock(setup.clock, day(60));
      await setup.restart();
      expect(await setup.left()).toEqual(sorted(earlier, latest));
    });
  });

  it('keeps the copy of the latest upgrade when one start is a year ahead', async () => {
    await withDatabase(async (setup) => {
      await upgradeAt(setup, day(1));
      await upgradeAt(setup, day(2));
      const latest = await upgradeAt(setup, day(3));
      setClock(setup.clock, day(368));
      await setup.restart();
      expect(await setup.left()).toEqual([latest]);
      setClock(setup.clock, day(4));
      await setup.restart();
      expect(await setup.left()).toEqual([latest]);
    });
  });

  it('keeps the copy of the latest upgrade when the clock went back between two', async () => {
    await withDatabase(async (setup) => {
      const earlier = await upgradeAt(setup, day(10));
      const latest = await upgradeAt(setup, day(9));
      setClock(setup.clock, day(60));
      await setup.restart();
      expect(await setup.left()).toEqual(sorted(earlier, latest));
    });
  });

  it('removes nothing while the clock is earlier than a recorded upgrade, and says so', async () => {
    await withDatabase(async (setup) => {
      const { path, clock, logger, restart, putWhole, left } = setup;
      const latest = await upgradeAt(setup, day(365));
      const old = [40, 50, 60, 70].map((days) => copyName(days));
      putWhole(...old);
      setClock(clock, day(1));
      await restart();
      expect(await left()).toEqual(sorted(latest, ...old));
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringMatching(/delete .* by hand, in the "backups" folder/) as string,
          fields: { problemCode: 'BACKUP-01', kept: 3, until: day(365).toISOString() },
        },
      ]);
      expect(logger.contains(dirname(path))).toBe(false);
      setClock(clock, day(365));
      await restart();
      expect(await left()).toEqual([latest]);
    });
  });

  it('says nothing about the clock when there is nothing to remove', async () => {
    await withDatabase(async (setup) => {
      const latest = await upgradeAt(setup, day(365));
      setClock(setup.clock, day(1));
      await setup.restart();
      expect(await setup.left()).toEqual([latest]);
      expect(setup.logger.entries).toEqual([]);
    });
  });

  it.each([
    ['text', `'synthetic'`],
    ['a number that is no date', '9e999'],
  ])('removes nothing when the time of an upgrade is %s, and says so', async (_name, value) => {
    await withDatabase(async ({ path, logger, restart, putWhole, left }) => {
      change(path, `UPDATE database_version SET applied_at = ${value} WHERE version = 2`);
      putWhole(copyName(1), copyName(40));
      await restart();
      expect(await left()).toEqual(sorted(copyName(1), copyName(40)));
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringMatching(/delete .* by hand, in the "backups" folder/) as string,
          fields: { problemCode: 'BACKUP-01', kept: 1 },
        },
      ]);
      expect(logger.contains('synthetic')).toBe(false);
    });
  });

  it('still removes old copies when an upgrade has no recorded time', async () => {
    await withDatabase(async ({ path, logger, restart, putWhole, left }) => {
      change(path, 'UPDATE database_version SET applied_at = NULL WHERE version = 1');
      putWhole(copyName(1), copyName(40));
      await restart();
      expect(await left()).toEqual([copyName(1)]);
      expect(logger.entries.map(({ level }) => level)).toEqual(['info']);
    });
  });

  it.each([
    ['in 1970', IN_1970],
    ['two days behind', day(18)],
  ])('keeps the copy of an upgrade that began %s and corrected the clock', async (_name, wrong) => {
    await withDatabase(async (setup) => {
      const { path, backups, clock, migrationsFolder, logger, restart, left } = setup;
      const good = `${migrationsFolder}-good`;
      await cp(migrationsFolder, good, { recursive: true });
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      setClock(clock, day(19));
      await expect(restart()).rejects.toThrow('no_such_table');
      await rename(migrationsFolder, `${migrationsFolder}-broken`);
      await rename(good, migrationsFolder);
      change(path, `UPDATE account SET status = 'changed'`);
      await addMigration(migrationsFolder, 'fixed', ['CREATE TABLE fixed (id integer)']);
      setClock(clock, day(20));
      // Only the first time read in this start is wrong.
      const times = [wrong];
      const corrected = { now: () => times.shift() ?? clock.now() };
      const { appVersion } = APP;
      const database = await openSqlite({
        path,
        clock: corrected,
        appVersion,
        migrationsFolder,
        logger,
      });
      await database.close();
      const used = basename(database.backupFile ?? '');
      setClock(clock, day(60));
      await restart();
      expect(await left()).toEqual(sorted(copyName(-19), used));
      const copy = new Database(join(backups, used), { readonly: true });
      expect(copy.prepare('SELECT status FROM account').pluck().all()).toEqual(['changed']);
      copy.close();
    });
  });

  // The failed try is dated between the two times the clock gives, so reading it twice would lose the copy.
  it('keeps the copy of an upgrade that began with the clock ahead and corrected it', async () => {
    await withDatabase(async (setup) => {
      const { path, backups, clock, migrationsFolder, logger, restart, left } = setup;
      const { failAt, repair } = await breakUpgrades(setup);
      await failAt(day(21));
      await repair();
      setStatus(path, 'changed');
      await addMigration(migrationsFolder, 'fixed', ['CREATE TABLE fixed (id integer)']);
      setClock(clock, day(20));
      const times = [day(22)];
      const corrected = { now: () => times.shift() ?? clock.now() };
      const { appVersion } = APP;
      const database = await openSqlite({
        path,
        clock: corrected,
        appVersion,
        migrationsFolder,
        logger,
      });
      await database.close();
      expect(database.backupFile).toBe(join(backups, copyName(-22)));
      setClock(clock, day(60));
      await restart();
      expect(await left()).toEqual([copyName(-22)]);
      expect(statusIn(join(backups, copyName(-22)))).toBe('changed');
    });
  });

  it('keeps every copy of the version, when a failed try has a later date than the upgrade', async () => {
    await withDatabase(async (setup) => {
      const { path, clock, migrationsFolder, restart, left } = setup;
      const good = `${migrationsFolder}-good`;
      await cp(migrationsFolder, good, { recursive: true });
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      await rename(migrationsFolder, `${migrationsFolder}-broken`);
      await rename(good, migrationsFolder);
      change(path, `UPDATE account SET status = 'changed'`);
      const used = await upgradeAt(setup, IN_1970);
      setClock(clock, day(1));
      await restart();
      expect(await left()).toEqual(sorted(copyName(0), used));
    });
  });

  it('keeps the copy of the latest upgrade after an older copy was restored', async () => {
    await withDatabase(async (setup) => {
      const { path, backups, migrationsFolder, clock, restart, left } = setup;
      const older = `${migrationsFolder}-older`;
      await cp(migrationsFolder, older, { recursive: true });
      const first = await upgradeAt(setup, day(1));
      const second = await upgradeAt(setup, day(2));
      await cp(join(backups, first), path);
      await rename(migrationsFolder, `${migrationsFolder}-newer`);
      await rename(older, migrationsFolder);
      change(path, `UPDATE account SET status = 'changed'`);
      const latest = await upgradeAt(setup, IN_1970);
      setClock(clock, day(60));
      await restart();
      expect(await left()).toEqual(sorted(first, second, latest));
    });
  });

  it('keeps copies with the same time, because their order is unknown', async () => {
    await withDatabase(async ({ clock, restart, put, left }) => {
      const same = [3, 2, 1, 0].map((before) => copyName(1, { version: current - before }));
      await put(...same, copyName(2));
      await restart();
      expect(await left()).toEqual(sorted(...same));
      setClock(clock, day(60));
      await restart();
      expect(await left()).toEqual(sorted(...same));
    });
  });

  it('keeps all that share the third place', async () => {
    await withDatabase(async ({ restart, put, left }) => {
      const kept = [
        copyName(1, { version: 5 }),
        copyName(2, { version: 4 }),
        copyName(3, { version: 3 }),
        copyName(3, { version: 2 }),
      ];
      await put(...kept, copyName(4, { version: 1 }));
      await restart();
      expect(await left()).toEqual(sorted(...kept));
    });
  });

  it('keeps the copy from before the version table existed', async () => {
    await withDatabase(async (setup) => {
      const { path, clock, migrationsFolder, start, restart, put, left } = setup;
      const all = `${migrationsFolder}-all`;
      await cp(migrationsFolder, all, { recursive: true });
      await keepFirstMigrations(migrationsFolder, 1);
      for (const suffix of ['', '-wal', '-shm']) {
        await rename(`${path}${suffix}`, `${path}-first${suffix}`).catch(() => undefined);
      }
      await restart();
      await rename(migrationsFolder, `${migrationsFolder}-first`);
      await rename(all, migrationsFolder);
      setClock(clock, IN_1970);
      const database = await start();
      await database.close();
      const latest = basename(database.backupFile ?? '');
      expect(latest).toContain('.v1.1970-');
      const unnumbered = copyName(50).replace(/\.v\d+/, '');
      await put(copyName(0, { version: 0 }), unnumbered);
      setClock(clock, day(1));
      await restart();
      expect(await left()).toEqual(sorted(copyName(0, { version: 0 }), latest, unnumbered));
    });
  });
});

describe('[backup-retention] A copy that is not what its name says', () => {
  it('does not take the place of a whole one when it is cut short or unreadable', async () => {
    await withDatabase(async ({ backups, restart, put, left }) => {
      const whole = copyName(40, { version: 3 });
      const cut = copyName(1, { version: 4 });
      const half = copyName(2, { version: 4 });
      const empty = copyName(3, { version: 4 });
      for (const name of [whole, cut, half]) writeCopy(join(backups, name), name === whole ? 3 : 4);
      const { length } = await readFile(join(backups, cut));
      await truncate(join(backups, cut), length - 10);
      await truncate(join(backups, half), length / 2);
      await writeFile(join(backups, empty), '');
      await put(copyName(50, { version: 5 }));
      // Neither is needed: a whole one that is older, and an empty one past 30 days.
      writeCopy(join(backups, copyName(41, { version: 2 })), 2);
      await writeFile(join(backups, copyName(70, { version: 4 })), '');
      await restart();
      // The damaged copies stay as long as they would have: they may still be of some use.
      expect(await left()).toEqual(sorted(whole, cut, half, empty, copyName(50, { version: 5 })));
    });
  });

  it('does not take the place of a whole one from before the first migration', async () => {
    await withDatabase(async ({ backups, restart, put, left }) => {
      const whole = copyName(40, { version: 0 });
      change(join(backups, whole), 'CREATE TABLE made_by_another_program (id integer)');
      const damaged = [copyName(1, { version: 1 }), copyName(2, { version: 0 })];
      await put(...damaged);
      await restart();
      expect(await left()).toEqual(sorted(whole, ...damaged));
    });
  });

  it('is never removed and never counted when it holds another version', async () => {
    await withDatabase(async ({ backups, restart, left }) => {
      const real = [copyName(40, { version: 3 }), copyName(50, { version: 2 })];
      const renamed = [copyName(1, { version: 9 }), copyName(60, { version: 1 })];
      writeCopy(join(backups, real[0] ?? ''), 3);
      writeCopy(join(backups, real[1] ?? ''), 2);
      for (const name of renamed) writeCopy(join(backups, name), 4);
      await restart();
      expect(await left()).toEqual(sorted(real[0] ?? '', ...renamed));
    });
  });

  it('gets no files of SQLite beside it when it is looked at', async () => {
    await withDatabase(async ({ backups, restart, left }) => {
      const opened = copyName(1, { version: 3 });
      writeCopy(join(backups, opened), 3);
      change(join(backups, opened), 'PRAGMA journal_mode = WAL');
      writeCopy(join(backups, copyName(40, { version: 2 })), 2);
      writeCopy(join(backups, copyName(50, { version: 1 })), 1);
      await restart();
      expect(await left()).toEqual(sorted(opened, copyName(40, { version: 2 })));
    });
  });
});

describe('[backup-retention] A copy that is damaged or cannot be read', () => {
  /** An entry of the one warning about such copies. */
  const entry = (daysAgo: number, code: string, version = current): unknown => ({
    version,
    takenAt: day(-daysAgo).toISOString(),
    code,
  });

  it('is named in one warning at each start, with the reason and without its content or a path', async () => {
    await withDatabase(async ({ path, backups, logger, restart, put, putWhole, left }) => {
      const cut = copyName(1, { version: current + 1 });
      putWhole(cut, copyName(2));
      change(join(backups, cut), `INSERT INTO filler VALUES ('synthetic')`);
      await truncate(join(backups, cut), statSync(join(backups, cut)).size - 10);
      await put(copyName(3), copyName(-1));
      await writeFile(join(backups, copyName(-2)), '');
      const before = await left();
      const warning = {
        level: 'warn',
        message: expect.stringContaining(
          'are damaged or could not be read at this start',
        ) as string,
        fields: {
          problemCode: 'BACKUP-02',
          count: 4,
          copies: [
            entry(-2, 'NO_TABLES'),
            entry(-1, 'SQLITE_NOTADB'),
            entry(1, 'WRONG_SIZE', current + 1),
            entry(3, 'SQLITE_NOTADB'),
          ],
        },
      };
      await restart();
      expect(logger.entries).toEqual([warning]);
      await restart();
      expect(logger.entries).toEqual([warning, warning]);
      expect(logger.contains(dirname(path))).toBe(false);
      expect(logger.contains('synthetic')).toBe(false);
      expect(await left()).toEqual(before);
    });
  });

  it('is named with the code of the system when the system does not let the app read it', async () => {
    await withDatabase(async ({ path, logger, restart, putWhole }) => {
      putWhole(copyName(1), copyName(2));
      await whileUnreadable(copyName(1), 0, restart);
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.any(String) as string,
          fields: { problemCode: 'DISK-01', count: 1, copies: [entry(1, 'EACCES')] },
        },
      ]);
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });

  // Somebody who took it for damaged could delete the only way back.
  it('is not called useless when another program has locked it, because it can be whole', async () => {
    await withDatabase(async ({ path, backups, logger, restart, putWhole, left }) => {
      putWhole(copyName(1), copyName(2));
      const other = new Database(join(backups, copyName(1)));
      try {
        other.exec('BEGIN EXCLUSIVE');
        await restart();
      } finally {
        other.close();
      }
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringContaining('may still be good') as string,
          fields: { problemCode: 'BACKUP-02', count: 1, copies: [entry(1, 'SQLITE_BUSY')] },
        },
      ]);
      expect(logger.contains('cannot be used')).toBe(false);
      expect(logger.contains(dirname(path))).toBe(false);
      expect(await left()).toEqual(sorted(copyName(1), copyName(2)));
      logger.entries.length = 0;
      await restart();
      expect(logger.entries).toEqual([]);
    });
  });

  // That is when somebody is likely to look for a copy to go back to.
  it('is named once at a start whose upgrade fails, and at one whose upgrade works', async () => {
    await withDatabase(async (setup) => {
      const { logger, put } = setup;
      await put(copyName(1), copyName(2, { version: current - 1 }));
      const damaged = [entry(1, 'SQLITE_NOTADB'), entry(2, 'SQLITE_NOTADB', current - 1)];
      const { failAt, repair } = await breakUpgrades(setup);
      for (const time of [0, 1]) {
        await failAt(day(time));
        expect(logger.entries).toHaveLength(time + 1);
      }
      await repair();
      await upgradeAt(setup, day(2));
      expect(logger.entries).toHaveLength(3);
      expect(copiesNamedIn(logger)).toEqual([...damaged, ...damaged, ...damaged]);
    });
  });

  it('is named also at the start that removes it, and not after that', async () => {
    await withDatabase(async ({ logger, restart, put, putWhole, left }) => {
      putWhole(copyName(1));
      await put(copyName(40), copyName(50));
      await restart();
      expect(await left()).toEqual([copyName(1)]);
      expect(copiesNamedIn(logger)).toEqual([
        entry(40, 'SQLITE_NOTADB'),
        entry(50, 'SQLITE_NOTADB'),
      ]);
      logger.entries.length = 0;
      await restart();
      expect(logger.entries).toEqual([]);
    });
  });

  it('is not named when it is whole, holds another version or was switched to a write-ahead log', async () => {
    await withDatabase(async ({ backups, logger, restart, putWhole }) => {
      putWhole(copyName(1), copyName(2));
      change(join(backups, copyName(2)), 'PRAGMA journal_mode = WAL');
      writeCopy(join(backups, copyName(3)), current + 1);
      await restart();
      expect(logger.entries).toEqual([]);
    });
  });
});

describe('[backup-retention] Looking inside a copy', () => {
  it('changes neither it nor a journal that was left beside it', async () => {
    await withDatabase(async ({ backups, restart, left }) => {
      const copy = copyName(1, { version: 3 });
      writeCopy(join(backups, copy), 3);
      const before = await readFile(join(backups, copy));
      // SQLite would take this for an interrupted change and clear it up, if it could write.
      await writeFile(join(backups, `${copy}-journal`), 'synthetic');
      await restart();
      expect(await left()).toEqual(sorted(copy, `${copy}-journal`));
      expect((await readFile(join(backups, copy))).equals(before)).toBe(true);
    });
  });

  it('closes it again', async () => {
    await withDatabase(async ({ backups, restart }) => {
      const copy = join(backups, copyName(1, { version: 3 }));
      writeCopy(copy, 3);
      const close = vi.spyOn(Database.prototype, 'close');
      try {
        await restart();
        const closed = close.mock.contexts.map((client) => (client as Database.Database).name);
        expect(closed).toContain(copy);
      } finally {
        close.mockRestore();
      }
    });
  });
});

describe('[problem-codes] What the log says about the copies has the code of the cause', () => {
  /** The number that Linux and others have for a full quota, for which Node has no name. */
  const quotaUsedUp = (): Error =>
    Object.assign(new Error('synthetic'), {
      code: `Unknown system error -${String(constants.errno.EDQUOT)}`,
      errno: -constants.errno.EDQUOT,
    });
  const refusals: [string, Error, object][] = [
    ['may not (EACCES)', systemError('EACCES', ''), { code: 'EACCES' }],
    ['may not (EPERM)', systemError('EPERM', ''), { code: 'EPERM' }],
    ['is read-only', systemError('EROFS', ''), { code: 'EROFS' }],
    ['is full', systemError('ENOSPC', ''), { code: 'ENOSPC' }],
    ['has a fault', systemError('EIO', ''), { code: 'EIO' }],
    ['has no room left for this user', quotaUsedUp(), {}],
  ];

  it.each([
    ...refusals.map(([what, error, code]) => [what, error, 'DISK-01', code] as const),
    ['is used by another program', systemError('EBUSY', ''), 'BACKUP-01', { code: 'EBUSY' }],
  ] as const)(
    'when it cannot remove one, because it %s',
    async (_what, error, problemCode, code) => {
      await withDatabase(async ({ logger, restart, putWhole }) => {
        putWhole(copyName(1), copyName(40));
        vi.mocked(unlinkSync).mockImplementationOnce(() => {
          throw error;
        });
        await restart();
        expect(logger.entries).toEqual([
          {
            level: 'warn',
            message: 'Could not remove an old or unfinished copy of the database',
            fields: { problemCode, error: 'Error', ...code },
          },
        ]);
      });
    },
  );

  // Nothing says that the copies are at fault, so that must not be the advice.
  it.each([
    ['too many files are open', systemError('EMFILE', ''), { error: 'Error', code: 'EMFILE' }],
    ['of a mistake in the app', new TypeError('synthetic'), { error: 'TypeError' }],
  ])('when it cannot look for old ones, because %s', async (_what, error, fields) => {
    await withDatabase(async ({ logger, restart, putWhole }) => {
      putWhole(copyName(1));
      const { readdirSync: read } = await vi.importActual<typeof fs>('node:fs');
      // The first time is for unfinished ones.
      vi.mocked(readdirSync)
        .mockImplementationOnce(read)
        .mockImplementationOnce(() => {
          throw error;
        });
      await restart();
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.any(String) as string,
          fields: { problemCode: 'APP-01', ...fields },
        },
      ]);
      expect(logger.contains('synthetic')).toBe(false);
    });
  });

  it('when it cannot read some, and others are damaged', async () => {
    await withDatabase(async ({ logger, restart, put, putWhole }) => {
      putWhole(copyName(1), copyName(3));
      await put(copyName(2), copyName(-1));
      await whileUnreadable(copyName(3), 0, restart);
      const message = expect.stringContaining('may still be good') as string;
      const named = (daysAgo: number, code: string): object => ({
        version: current,
        takenAt: day(-daysAgo).toISOString(),
        code,
      });
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message,
          fields: { problemCode: 'DISK-01', count: 1, copies: [named(3, 'EACCES')] },
        },
        {
          level: 'warn',
          message,
          fields: {
            problemCode: 'BACKUP-02',
            count: 2,
            copies: [named(-1, 'SQLITE_NOTADB'), named(2, 'SQLITE_NOTADB')],
          },
        },
      ]);
    });
  });

  it.each([
    ['SQLITE_IOERR_READ', 'DISK-01'],
    ['SQLITE_CORRUPT', 'BACKUP-02'],
  ])('when SQLite cannot read one, and says %s', async (code, problemCode) => {
    await withDatabase(async ({ backups, logger, restart, putWhole }) => {
      putWhole(copyName(1));
      const failing = join(backups, copyName(1));
      const real = Object.getOwnPropertyDescriptor(Database.prototype, 'pragma')?.value as (
        ...args: unknown[]
      ) => unknown;
      const pragma = vi.spyOn(Database.prototype, 'pragma');
      pragma.mockImplementation(function (this: Database.Database, ...args) {
        if (this.name === failing) throw new Database.SqliteError('synthetic', code);
        return real.apply(this, args);
      });
      try {
        await restart();
      } finally {
        pragma.mockRestore();
      }
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.any(String) as string,
          fields: {
            problemCode,
            count: 1,
            copies: [{ version: current, takenAt: day(-1).toISOString(), code }],
          },
        },
      ]);
    });
  });

  it.each([
    ['EIO', 'DISK-01'],
    ['EMFILE', 'BACKUP-02'],
  ])('when it cannot compare one with another (%s)', async (code, problemCode) => {
    await withDatabase(async (setup) => {
      const { logger } = setup;
      const { failAt } = await breakUpgrades(setup);
      await failAt(day(0));
      await whileUnreadable(copyName(0), 1, () => failAt(day(1)), code);
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: 'Could not read a copy of the database to compare it with another',
          fields: {
            problemCode,
            error: 'Error',
            code,
            version: current,
            takenAt: day(0).toISOString(),
          },
        },
      ]);
    });
  });
});

describe('[backup-retention] The backups folder', () => {
  it('does not stop the start when it cannot be read', async () => {
    await withDatabase(async ({ path, logger, start, put, left }) => {
      await put(copyName(1), copyName(40));
      const refuse = (): never => {
        throw Object.assign(new Error(`EACCES: permission denied, scandir '${path}'`), {
          code: 'EACCES',
        });
      };
      vi.mocked(readdirSync).mockImplementationOnce(refuse).mockImplementationOnce(refuse);
      const database = await start();
      expect(database.db.select().from(database.schema.account).all()).toHaveLength(1);
      await database.close();
      expect(await left()).toHaveLength(2);
      expect(logger.entries).toContainEqual({
        level: 'warn',
        message: expect.any(String) as string,
        fields: { problemCode: 'DISK-01', error: 'Error', code: 'EACCES' },
      });
      expect(logger.contains(dirname(path))).toBe(false);
    });
  });

  it('gets a copy under its final name only after it was flushed to disk', async () => {
    await withDatabase(async (setup) => {
      vi.mocked(fsyncSync).mockClear();
      vi.mocked(renameSync).mockClear();
      await upgradeAt(setup, day(1));
      const [flushed = Infinity] = vi.mocked(fsyncSync).mock.invocationCallOrder;
      const [named = 0] = vi.mocked(renameSync).mock.invocationCallOrder;
      expect(flushed).toBeLessThan(named);
    });
  });
});

/** An error as the system gives it, with a path in its message. */
function systemError(code: string, path: string): Error {
  return Object.assign(new Error(`${code}: synthetic, '${path}'`), { code });
}

/** What the app does, in order, to save a copy and then upgrade. */
async function stepsOf({ path, backups }: Setup, run: () => Promise<unknown>): Promise<string[]> {
  const { fsyncSync: flush, renameSync: move } = await vi.importActual<typeof fs>('node:fs');
  const steps: string[] = [];
  const isOpenAs = (handle: number, folder: string): boolean =>
    fstatSync(handle).ino === statSync(folder).ino;
  vi.mocked(fsyncSync).mockImplementation((handle) => {
    flush(handle);
    if (isOpenAs(handle, backups)) steps.push('backups folder flushed');
    else if (isOpenAs(handle, dirname(path))) steps.push('folder above flushed');
    else steps.push('copy flushed');
  });
  vi.mocked(renameSync).mockImplementation((from, to) => {
    move(from, to);
    steps.push('copy named');
  });
  const transaction = vi.spyOn(Database.prototype, 'transaction').mockImplementationOnce(function (
    this: Database.Database,
    ...work
  ) {
    steps.push('upgrade started');
    return this.transaction(...work);
  });
  try {
    await run();
  } finally {
    transaction.mockRestore();
    vi.mocked(fsyncSync).mockReset();
    vi.mocked(renameSync).mockReset();
  }
  return steps;
}

const FOLDERS_FLUSHED = ['backups folder flushed', 'folder above flushed'];

describe('[migrations] The name of the copy made before an upgrade', () => {
  it.each([
    ['a folder that was there', () => Promise.resolve()],
    ['a folder that this start makes', ({ backups }: Setup) => rm(backups, { recursive: true })],
  ])('is on the disk before the upgrade starts, in %s', async (_case, prepare) => {
    await withDatabase(async (setup) => {
      await prepare(setup);
      const steps = await stepsOf(setup, () => upgradeAt(setup, day(1)));
      expect(steps).toEqual(['copy flushed', 'copy named', ...FOLDERS_FLUSHED, 'upgrade started']);
    });
  });

  // The start that made the copy may have been cut off before it came to this.
  it('is on the disk before the upgrade starts, also when the copy is used again', async () => {
    await withDatabase(async (setup) => {
      const { backups, clock, migrationsFolder, restart, left } = setup;
      await rm(backups, { recursive: true });
      await addMigration(migrationsFolder, 'broken', ['DROP TABLE no_such_table']);
      await expect(restart()).rejects.toThrow('no_such_table');
      clock.advanceMs(60_000);
      const steps = await stepsOf(setup, () => expect(restart()).rejects.toThrow('no_such_table'));
      expect(steps).toEqual([...FOLDERS_FLUSHED, 'upgrade started']);
      expect(await left()).toEqual([copyName(0)]);
    });
  });

  it.each([
    ['is refused, as on some network drives', 'EINVAL', fsyncSync],
    ['is refused, as on Windows', 'EPERM', fsyncSync],
    ['needs a right that the app does not have', 'EACCES', openSync],
  ])('does not stop the start when flushing a folder %s', async (_case, code, refusing) => {
    await withDatabase(async (setup) => {
      const { path, backups, logger, start, migrationsFolder, left } = setup;
      const actual = await vi.importActual<typeof fs>('node:fs');
      let refused = 0;
      const refuse = (folder: string): never => {
        refused += 1;
        throw systemError(code, folder);
      };
      if (refusing === openSync) {
        vi.mocked(openSync).mockImplementation((file, ...rest) =>
          file === backups || file === dirname(path)
            ? refuse(file)
            : actual.openSync(file, ...rest),
        );
      } else {
        vi.mocked(fsyncSync).mockImplementation((handle) => {
          if (fstatSync(handle).isDirectory()) refuse(backups);
          actual.fsyncSync(handle);
        });
      }
      await addMigration(migrationsFolder, 'later', ['CREATE TABLE later (id integer)']);
      try {
        const database = await start();
        expect(database.db.select().from(database.schema.account).all()).toHaveLength(1);
        expect(database.backupFile).toBe(join(backups, copyName(0)));
        await database.close();
      } finally {
        vi.mocked(openSync).mockReset();
        vi.mocked(fsyncSync).mockReset();
      }
      expect(refused).toBe(2);
      expect(await left()).toEqual([copyName(0)]);
      expect(logger.entries).toEqual([]);
    });
  });

  // Node has no name for a full quota, so its error has the number in place of a code.
  const fullQuota = -constants.errno.EDQUOT;
  it.each([
    ['EIO', -constants.errno.EIO],
    ['ENOSPC', -constants.errno.ENOSPC],
    [`Unknown system error ${String(fullQuota)}`, fullQuota],
  ])(
    'stops the start before the upgrade when the disk fails to save it (%s), and the next start uses the same copy',
    async (code, errno) => {
      await withDatabase(async (setup) => {
        const { path, backups, clock, migrationsFolder, start, left } = setup;
        const { fsyncSync: flush } = await vi.importActual<typeof fs>('node:fs');
        await addMigration(migrationsFolder, 'later', ['CREATE TABLE later (id integer)']);
        const before = await readFile(path);
        vi.mocked(fsyncSync).mockImplementation((handle) => {
          if (fstatSync(handle).isDirectory()) {
            throw Object.assign(systemError(code, backups), { errno });
          }
          flush(handle);
        });
        try {
          await expect(start()).rejects.toThrow(code);
        } finally {
          vi.mocked(fsyncSync).mockReset();
        }
        expect((await readFile(path)).equals(before)).toBe(true);
        expect(await left()).toEqual([copyName(0)]);

        clock.advanceMs(60_000);
        const database = await start();
        await database.close();
        expect(database.backupFile).toBe(join(backups, copyName(0)));
        expect(await left()).toEqual([copyName(0)]);
      });
    },
  );
});

interface FirstStart {
  readonly path: string;
  /** The folders above the data folder that the first start has to make, and the one they are in. */
  readonly above: readonly string[];
  readonly restart: () => Promise<void>;
}

/** An installation that has not started yet. */
async function withoutDatabase(run: (setup: FirstStart) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const path = join(folder, 'a', 'b', 'data', 'unlisted.db');
    await run({
      path,
      above: [join(folder, 'a', 'b'), join(folder, 'a'), folder],
      restart: async () => {
        await (await openSqlite({ path, ...APP })).close();
      },
    });
  });
}

/** Which of the folders this is. Folders on different disks can have the same number. */
function openFolder(handle: number, folders: readonly string[]): string | undefined {
  const { dev, ino } = fstatSync(handle);
  return folders.find((folder) => {
    const one = lstatSync(folder);
    return one.dev === dev && one.ino === ino;
  });
}

/** The folders above the data folder that the app flushes, each with the size of the database then. */
async function flushedDuring(
  { path, above }: FirstStart,
  run: () => Promise<unknown>,
): Promise<{ folder: string; databaseSize: number }[]> {
  const { fsyncSync: flush } = await vi.importActual<typeof fs>('node:fs');
  const flushed: { folder: string; databaseSize: number }[] = [];
  vi.mocked(fsyncSync).mockImplementation((handle) => {
    flush(handle);
    const folder = openFolder(handle, above);
    if (folder !== undefined) flushed.push({ folder, databaseSize: statSync(path).size });
  });
  try {
    await run();
  } finally {
    vi.mocked(fsyncSync).mockReset();
  }
  return flushed;
}

describe('[database] The name of a new data folder', () => {
  const beforeAnythingIsSaved = (above: readonly string[]): unknown =>
    above.map((folder) => ({ folder, databaseSize: 0 }));

  it('is on the disk before anything is saved in the database, as are those of new folders above it', async () => {
    await withoutDatabase(async (setup) => {
      const flushed = await flushedDuring(setup, setup.restart);
      expect(flushed).toEqual(beforeAnythingIsSaved(setup.above));
      expect(statSync(setup.path).size).toBeGreaterThan(0);
      // The first start has done it, so later ones need not.
      expect(await flushedDuring(setup, setup.restart)).toEqual([]);
    });
  });

  it('is on the disk also when an earlier start was cut off after making the folder', async () => {
    await withoutDatabase(async (setup) => {
      await mkdir(dirname(setup.path), { recursive: true });
      await writeFile(setup.path, '');
      const flushed = await flushedDuring(setup, setup.restart);
      expect(flushed).toEqual(beforeAnythingIsSaved(setup.above));
    });
  });

  it.each([
    ['is refused, as on some network drives', 'EINVAL', fsyncSync],
    ['is refused, as on Windows', 'EPERM', fsyncSync],
    ['needs a right that the app does not have', 'EACCES', openSync],
  ])('does not stop the start when flushing a folder %s', async (_case, code, refusing) => {
    await withoutDatabase(async ({ path, above, restart }) => {
      const actual = await vi.importActual<typeof fs>('node:fs');
      const refused: unknown[] = [];
      const refuse = (folder: unknown): never => {
        refused.push(folder);
        throw systemError(code, String(folder));
      };
      if (refusing === openSync) {
        vi.mocked(openSync).mockImplementation((file, ...rest) =>
          above.some((folder) => folder === file) ? refuse(file) : actual.openSync(file, ...rest),
        );
      } else {
        vi.mocked(fsyncSync).mockImplementation((handle) => {
          const folder = openFolder(handle, above);
          if (folder !== undefined) refuse(folder);
          actual.fsyncSync(handle);
        });
      }
      try {
        await restart();
      } finally {
        vi.mocked(openSync).mockReset();
        vi.mocked(fsyncSync).mockReset();
      }
      expect(refused).toEqual(above);
      expect(statSync(path).size).toBeGreaterThan(0);
    });
  });

  // A mount point was there before the app started, so nothing above it can be new. What is above it
  // may be on another disk, whose faults must not stop the start.
  it.each([
    ['the data folder', 0],
    ['the folder above it', 1],
    ['a folder further up', 2],
  ])('is flushed no further than the mount point, when that is %s', async (_case, levels) => {
    await withoutDatabase(async (setup) => {
      const { path, above, restart } = setup;
      const actual = await vi.importActual<typeof fs>('node:fs');
      const onAnotherDisk = above.slice(levels);
      vi.mocked(statSync).mockImplementation((file, options) => {
        const stats = actual.statSync(file, options);
        if (stats !== undefined && onAnotherDisk.some((folder) => folder === file)) stats.dev = -1;
        return stats;
      });
      try {
        const flushed = await flushedDuring(setup, restart);
        expect(flushed).toEqual(beforeAnythingIsSaved(above.slice(0, levels)));
      } finally {
        vi.mocked(statSync).mockReset();
      }
      expect(statSync(path).size).toBeGreaterThan(0);
    });
  });

  it.each(['EACCES', 'EIO'])(
    'does not stop the start when a folder above cannot be looked at (%s), and is flushed no further',
    async (code) => {
      await withoutDatabase(async (setup) => {
        const { path, above, restart } = setup;
        const actual = await vi.importActual<typeof fs>('node:fs');
        vi.mocked(statSync).mockImplementation((file, options) => {
          if (file === above[1]) throw systemError(code, file);
          return actual.statSync(file, options);
        });
        try {
          const flushed = await flushedDuring(setup, restart);
          expect(flushed).toEqual(beforeAnythingIsSaved(above.slice(0, 1)));
        } finally {
          vi.mocked(statSync).mockReset();
        }
        expect(statSync(path).size).toBeGreaterThan(0);
      });
    },
  );

  it('stops the start with nothing saved when the disk fails to save it, and the next start tries again', async () => {
    await withoutDatabase(async (setup) => {
      const { path, above, restart } = setup;
      vi.mocked(fsyncSync).mockImplementationOnce(() => {
        throw systemError('EIO', path);
      });
      try {
        await expect(restart()).rejects.toThrow('EIO');
      } finally {
        vi.mocked(fsyncSync).mockReset();
      }
      expect(statSync(path).size).toBe(0);
      expect(await flushedDuring(setup, restart)).toEqual(beforeAnythingIsSaved(above));
    });
  });
});
