import { cp, readFile, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { ProblemCode } from '@unlisted/core';
import { FakeClock } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openSqlite } from './sqlite.js';
import {
  OWN_DATABASE_ADVICE,
  START,
  TABLE_NAMES_IN_USE,
  addMigration,
  ownWords,
  readJournal,
  withTempFolder,
} from './test-support.js';

interface Setup {
  readonly path: string;
  readonly folder: string;
  readonly run: (statement: string) => void;
  /** Starts the app's database code, one minute after the start before. */
  readonly start: (migrationsFolder: string) => Promise<void>;
  /** A copy of the shipped migrations with later ones added, each a list of statements. */
  readonly withLater: (...later: (readonly string[])[]) => Promise<string>;
  readonly backups: () => Promise<string[]>;
}

async function withDatabaseFile(work: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const path = join(folder, 'unlisted.db');
    const clock = new FakeClock(START);
    let copies = 0;
    await work({
      path,
      folder,
      run: (statement) => {
        const client = new Database(path);
        try {
          client.pragma('foreign_keys = OFF');
          client.exec(statement);
        } finally {
          client.close();
        }
      },
      start: async (migrationsFolder) => {
        clock.advanceMs(60_000);
        await (await openSqlite({ path, clock, appVersion: '0.0.0', migrationsFolder })).close();
      },
      withLater: async (...later) => {
        copies += 1;
        const target = join(folder, `migrations-${String(copies)}`);
        await cp(migrationsFolderFor('sqlite'), target, { recursive: true });
        for (const [index, statements] of later.entries()) {
          await addMigration(target, `later_${String(index)}`, statements);
        }
        return target;
      },
      backups: () => readdir(join(folder, 'backups')).catch(() => []),
    });
  });
}

const DATA = `
  INSERT INTO account
    (id, display_name, email, role, status, created_at, updated_at)
    VALUES ('account-1', 'Synthetic', 'one@example.org', 'admin', 'active', 1, 1);
  INSERT INTO person (id, owner_account_id, display_name, jurisdiction, review_mode, autopilot, status)
    VALUES ('person-1', 'account-1', 'Synthetic', 'AU', 'every_batch', 0, 'active');
  INSERT INTO person_access VALUES ('person-1', 'account-1', 'view');
`;

/** What a copy holds, whichever way the file is laid out. */
function contents(path: string): unknown[] {
  const client = new Database(path, { readonly: true });
  try {
    return [
      'SELECT type, name, sql FROM sqlite_master ORDER BY type, name',
      'SELECT * FROM person',
      'SELECT * FROM person_access',
      'SELECT * FROM __drizzle_migrations',
      'SELECT * FROM database_version',
    ].map((statement) => client.prepare(statement).all());
  } finally {
    client.close();
  }
}

const { entries: shipped } = await readJournal(migrationsFolderFor('sqlite'));
const current = shipped.length;
const WORKS = [`UPDATE person SET display_name = 'changed'`];
const stopInsert = (table: string): string =>
  `CREATE TRIGGER stop BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'stopped here'); END`;

describe('[migrations] SQLite migration that fails', () => {
  it.each([
    ['at its first statement', [['DROP TABLE no_such_table']], 'no_such_table'],
    ['after a change', [['DELETE FROM person', 'DROP TABLE no_such_table']], 'no_such_table'],
    ['after one that worked', [WORKS, ['DROP TABLE no_such_table']], 'no_such_table'],
    ['when the history is written', [[stopInsert('__drizzle_migrations')]], 'stopped here'],
    ['when the version is written', [WORKS, [stopInsert('database_version')]], 'stopped here'],
    [
      'because it breaks references',
      [WORKS, ['DELETE FROM person']],
      'The upgrade would leave broken references in: person_access',
    ],
    [
      'because it breaks references in several tables',
      [['DELETE FROM account']],
      'The upgrade would leave broken references in: person, person_access',
    ],
    [
      'because the references cannot be checked',
      [
        [
          'CREATE TABLE child (id text REFERENCES person(status))',
          `INSERT INTO child VALUES ('a')`,
        ],
      ],
      'foreign key mismatch',
    ],
  ])(
    'leaves the file as it was %s, and the next start needs no restore',
    async (_case, later, message) => {
      await withDatabaseFile(async ({ path, folder, run, start, withLater, backups }) => {
        await start(await withLater());
        run(DATA);
        const bytes = await readFile(path);
        const before = contents(path);
        const broken = await withLater(...later);

        await expect(start(broken)).rejects.toThrow(message);
        await expect(start(broken)).rejects.toThrow(message);
        expect((await readFile(path)).equals(bytes)).toBe(true);
        const [backup = '', ...others] = await backups();
        expect(others).toEqual([]);
        expect(contents(join(folder, 'backups', backup))).toEqual(before);

        await start(await withLater(WORKS));
        const [, people, access, , versions] = contents(path);
        expect(people).toMatchObject([{ id: 'person-1', display_name: 'changed' }]);
        expect(access).toHaveLength(1);
        expect(versions).toHaveLength(current + 1);
        expect(await backups()).toEqual([backup]);
      });
    },
  );

  it('leaves the file as it was when the commit fails, and keeps the copy', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater, backups }) => {
      await start(await withLater());
      // Outside the write-ahead log, a program that is reading keeps another from committing.
      run(`${DATA} PRAGMA journal_mode = DELETE`);
      const bytes = await readFile(path);
      const reader = new Database(path);
      try {
        reader.exec('BEGIN');
        reader.prepare('SELECT * FROM account').all();
        // The setting makes the commit fail at once instead of waiting for the reader.
        const later = await withLater([...WORKS, 'PRAGMA busy_timeout = 0']);
        await expect(start(later)).rejects.toThrow('database is locked');
        expect((await readFile(path)).equals(bytes)).toBe(true);
        expect(await backups()).toHaveLength(1);
      } finally {
        reader.close();
      }
      await start(await withLater(WORKS));
      expect(contents(path)[1]).toMatchObject([{ display_name: 'changed' }]);
      expect(await backups()).toHaveLength(1);
    });
  });

  it('says that another backup is needed when the references were broken before it', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater, backups }) => {
      await start(await withLater());
      run(`${DATA} DELETE FROM person`);
      const bytes = await readFile(path);
      for (const later of [WORKS, ['DELETE FROM account']]) {
        const error: unknown = await start(await withLater(later)).catch((why: unknown) => why);
        expect(error).toMatchObject(
          ownWords(
            'START-20',
            'The database already had broken references in: person_access. The upgrade was undone, so',
          ),
        );
        expect(String(error)).toContain('Restore a backup from before the references broke');
        // That version checks them at every start, so it would refuse this database as well.
        expect(String(error)).not.toContain('Run the version of Unlisted that you used before');
      }
      expect((await readFile(path)).equals(bytes)).toBe(true);
      expect(await backups()).toHaveLength(1);
      await expect(start(await withLater())).rejects.toMatchObject(
        ownWords('START-20', 'broken references in: person_access'),
      );
    });
  });

  it('may still repair references that were broken before it', async () => {
    await withDatabaseFile(async ({ run, start, withLater }) => {
      await start(await withLater());
      run(`${DATA} DELETE FROM person`);
      await start(await withLater(['DELETE FROM person_access']));
    });
  });
});

const VERSION_TABLE =
  'CREATE TABLE database_version (version integer PRIMARY KEY, app_version text, applied_at integer)';
const NAME_TAKEN = 'The name database_version is already used by something else';
const MISMATCH = 'version number does not match its migration history';
const CHANGED = 'The table database_version has been changed';
const HISTORY_TABLE =
  'CREATE TABLE __drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at numeric)';
const HISTORY_TAKEN = 'The name __drizzle_migrations is already used by something else';
const UNUSABLE_HISTORY =
  'The table __drizzle_migrations, which holds the migration history, cannot be used';
/** Replaces the app's table by one with the same rows and other columns. */
const rebuild = (columns: string): string => `
  ALTER TABLE database_version RENAME TO old_version;
  CREATE TABLE database_version (${columns});
  INSERT INTO database_version SELECT * FROM old_version;
  DROP TABLE old_version;
`;

describe('[database-version] SQLite database that is refused', () => {
  /**
   * Runs with the file in either journal mode, because changing the mode would change the file. The
   * program before closed it properly; the exception to "unchanged" when it did not has its own test.
   */
  async function expectRefused(
    { path, run, start, backups }: Setup,
    migrationsFolder: string,
    message: string,
    problemCode: ProblemCode = 'START-10',
  ): Promise<string> {
    let shown = '';
    for (const mode of ['WAL', 'DELETE']) {
      run(`PRAGMA journal_mode = ${mode}`);
      const bytes = await readFile(path);
      const error: unknown = await start(migrationsFolder).catch((reason: unknown) => reason);
      expect(error).toMatchObject(ownWords(problemCode, message));
      shown = String(error);
      expect((await readFile(path)).equals(bytes)).toBe(true);
      expect(await backups()).toEqual([]);
    }
    return shown;
  }

  it.each([
    ['a view has the name', 'CREATE VIEW database_version AS SELECT 1 AS version', NAME_TAKEN],
    [
      'an index has the name',
      'CREATE TABLE other (version integer); CREATE INDEX database_version ON other (version)',
      NAME_TAKEN,
    ],
    [
      'an index has the name in capitals',
      'CREATE TABLE other (version integer); CREATE INDEX DATABASE_VERSION ON other (version)',
      NAME_TAKEN,
    ],
    [
      'a table has the name in capitals',
      VERSION_TABLE.replace('database_version', 'Database_Version'),
      NAME_TAKEN,
    ],
    [
      'the version is the word "absent"',
      `CREATE TABLE database_version (version text); INSERT INTO database_version VALUES ('absent')`,
      MISMATCH,
    ],
    [
      'the version table has no version',
      'CREATE TABLE database_version (label text)',
      'no version',
    ],
    [
      'a view has the name of the history',
      `CREATE VIEW __drizzle_migrations AS SELECT 'a' AS hash, 1 AS created_at`,
      HISTORY_TAKEN,
    ],
    [
      'a view whose table is gone has the name of the history',
      `CREATE TABLE marker (hash text, created_at numeric);
        CREATE VIEW __drizzle_migrations AS SELECT * FROM marker; DROP TABLE marker`,
      HISTORY_TAKEN,
    ],
    [
      'a view whose table is gone has the name of the version table',
      `CREATE TABLE marker (version integer);
        CREATE VIEW database_version AS SELECT * FROM marker; DROP TABLE marker`,
      NAME_TAKEN,
    ],
    [
      'an index has the name of the history',
      'CREATE TABLE other (hash text); CREATE INDEX __drizzle_migrations ON other (hash)',
      HISTORY_TAKEN,
    ],
    [
      'an index has the name of the history in capitals',
      'CREATE TABLE other (hash text); CREATE INDEX __DRIZZLE_migrations ON other (hash)',
      HISTORY_TAKEN,
    ],
    [
      'a table has the name of the history in capitals',
      HISTORY_TABLE.replace('__drizzle', '__DRIZZLE'),
      HISTORY_TAKEN,
    ],
    [
      'the history has no hash',
      'CREATE TABLE __drizzle_migrations (id integer, created_at numeric)',
      `${UNUSABLE_HISTORY} (hash is missing)`,
    ],
    [
      'the history has other columns',
      'CREATE TABLE __drizzle_migrations (label text)',
      `${UNUSABLE_HISTORY} (hash is missing, created_at is missing)`,
    ],
    [
      'the history is of another program that uses Drizzle',
      `${HISTORY_TABLE}; INSERT INTO __drizzle_migrations VALUES (1, 'marker-5f1c', 1), (2, 'marker-6a2d', 2)`,
      'The migration history in this database does not begin with the first step of Unlisted',
    ],
  ])('is unchanged and not copied when %s', async (_case, create, message) => {
    await withDatabaseFile(async (setup) => {
      setup.run(create);
      const shown = await expectRefused(setup, await setup.withLater(), message);
      expect(shown).toContain(OWN_DATABASE_ADVICE);
      expect(shown).not.toContain('marker');
    });
  });

  it.each([
    ...TABLE_NAMES_IN_USE,
    ['a table in capitals', 'CREATE TABLE Account (label text)', 'account'] as const,
  ])(
    'is unchanged and not copied when %s has the name of another of its tables or indexes',
    async (_case, create, names) => {
      await withDatabaseFile(async (setup) => {
        setup.run(create);
        const shown = await expectRefused(
          setup,
          await setup.withLater(),
          `already used in this database: ${names}.`,
        );
        expect(shown).not.toContain('marker');
      });
    },
  );

  it('is unchanged and not copied when all of its history is gone', async () => {
    await withDatabaseFile(async (setup) => {
      await setup.start(await setup.withLater());
      setup.run(`${DATA} DROP TABLE __drizzle_migrations; DROP TABLE database_version`);
      await expectRefused(
        setup,
        await setup.withLater(),
        'If they are the tables of Unlisted, its migration history is gone. Restore a backup',
      );
    });
  });

  it('is not one with a trigger called account, because triggers have names of their own', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater }) => {
      run(`CREATE TABLE other (label text);
        CREATE TRIGGER account AFTER INSERT ON other BEGIN SELECT 1; END`);
      await start(await withLater());
      expect(contents(path)[4]).toHaveLength(current);
    });
  });

  it.each([
    ['version', 'version text, app_version text, applied_at integer', MISMATCH],
    ['app_version', 'version integer PRIMARY KEY, app_version blob, applied_at integer', CHANGED],
    ['applied_at', 'version integer PRIMARY KEY, app_version text, applied_at text', CHANGED],
  ])('is unchanged and not copied when the type of %s changed', async (_name, columns, message) => {
    await withDatabaseFile(async (setup) => {
      await setup.start(await setup.withLater());
      setup.run(DATA + rebuild(columns));
      await expectRefused(setup, await setup.withLater(WORKS), message);
      await expectRefused(setup, await setup.withLater(), message);
    });
  });

  it.each([
    ['hash is missing', 'ALTER TABLE __drizzle_migrations RENAME hash TO checksum'],
    ['created_at is missing', 'ALTER TABLE __drizzle_migrations DROP COLUMN created_at'],
    [
      'created_at has another type',
      `ALTER TABLE __drizzle_migrations DROP COLUMN created_at;
        ALTER TABLE __drizzle_migrations ADD created_at text`,
    ],
  ])('is unchanged and not copied when, in the history, %s', async (problem, change) => {
    await withDatabaseFile(async (setup) => {
      await setup.start(await setup.withLater());
      setup.run(`${DATA} ${change}`);
      await expectRefused(setup, await setup.withLater(WORKS), `${UNUSABLE_HISTORY} (${problem})`);
      await expectRefused(setup, await setup.withLater(), `${UNUSABLE_HISTORY} (${problem})`);
    });
  });

  it('is not one with a trigger that has a name of the app, because triggers have their own', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater }) => {
      const triggers = ['database_version', '__drizzle_migrations'].map(
        (name) => `CREATE TRIGGER ${name} AFTER INSERT ON other BEGIN SELECT 1; END;`,
      );
      run(`CREATE TABLE other (label text); ${triggers.join(' ')}`);
      await start(await withLater());
      await start(await withLater(WORKS));
      expect(contents(path)[4]).toHaveLength(current + 1);
    });
  });

  it('is unchanged and not copied when a column has gone', async () => {
    await withDatabaseFile(async (setup) => {
      await setup.start(await setup.withLater());
      setup.run('ALTER TABLE database_version DROP COLUMN app_version');
      const shown = await expectRefused(setup, await setup.withLater(WORKS), CHANGED);
      expect(shown).toContain('app_version');
    });
  });

  it('is unchanged when references are broken and nothing has to be migrated', async () => {
    await withDatabaseFile(async (setup) => {
      await setup.start(await setup.withLater());
      setup.run(`${DATA} DELETE FROM person`);
      await expectRefused(
        setup,
        await setup.withLater(),
        'The database has broken references in: person_access. Restore the backup',
        'START-20',
      );
    });
  });

  it('is not quoted: the message leaves out text found where the version should be', async () => {
    await withDatabaseFile(async (setup) => {
      setup.run(`
        CREATE TABLE database_version (version);
        INSERT INTO database_version VALUES (7), ('marker-5f1c'), (x'6d61726b6572'), (NULL), (1.5);
      `);
      const shown = await expectRefused(setup, await setup.withLater(), MISMATCH);
      expect(shown).toContain('7');
      expect(shown).not.toMatch(/marker|1\.5|null/);
    });
  });

  it('is not a database whose version table has an extra column', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater }) => {
      await start(await withLater());
      run(`${DATA} ALTER TABLE database_version ADD note text`);
      await start(await withLater(WORKS));
      expect(contents(path)[4]).toHaveLength(current + 1);
    });
  });
});

/**
 * The exception to "unchanged" and "as it was" above. Such a file is mostly left by an earlier run of
 * the app that was cut off, and it can come from another program.
 */
describe('[database-version] SQLite database with committed changes in a -wal file left beside it', () => {
  it.each([
    ['is refused', `ALTER TABLE database_version DROP COLUMN app_version`, WORKS, CHANGED],
    ['fails to upgrade', 'SELECT 1', ['DROP TABLE no_such_table'], 'no_such_table'],
  ])('gets those changes in the file itself when it %s, and no others', async (...given) => {
    const [, change, later, message] = given;
    await withDatabaseFile(async ({ path, folder, run, start, withLater }) => {
      await start(await withLater());
      run(change);
      // Copied while it is open, as if whoever has it open had been cut off.
      const other = new Database(path);
      try {
        other.exec(DATA);
        for (const suffix of ['', '-wal']) await cp(path + suffix, `${folder}/cut-off${suffix}`);
      } finally {
        other.close();
      }
      for (const suffix of ['', '-wal']) await rename(`${folder}/cut-off${suffix}`, path + suffix);
      const bytes = await readFile(path);

      await expect(start(await withLater(later))).rejects.toThrow(message);
      expect((await readFile(path)).equals(bytes)).toBe(false);
      expect(await readdir(folder)).not.toContain('unlisted.db-wal');
      const client = new Database(path, { readonly: true });
      try {
        expect(client.prepare('SELECT id FROM account').all()).toEqual([{ id: 'account-1' }]);
        expect(client.pragma('journal_mode', { simple: true })).toBe('wal');
        expect(client.prepare('SELECT * FROM __drizzle_migrations').all()).toHaveLength(current);
      } finally {
        client.close();
      }
    });
  });
});

describe('[migrations] SQLite journal', () => {
  it('is a write-ahead log once the database is open, also after restoring a copy', async () => {
    await withDatabaseFile(async ({ path, run, start, withLater }) => {
      const mode = (): unknown => {
        const client = new Database(path, { readonly: true });
        try {
          return client.pragma('journal_mode', { simple: true });
        } finally {
          client.close();
        }
      };
      await start(await withLater());
      expect(mode()).toBe('wal');
      run('PRAGMA journal_mode = DELETE');
      await start(await withLater());
      expect(mode()).toBe('wal');
    });
  });
});
