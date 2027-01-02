import { cp, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { FakeClock } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { drizzle as drizzleSqlite } from 'drizzle-orm/better-sqlite3';
import { migrate as migrateSqlite } from 'drizzle-orm/better-sqlite3/migrator';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from './migrations.js';
import { preparePostgres } from './postgres.js';
import { openSqlite } from './sqlite.js';
import {
  APP,
  OWN_DATABASE_ADVICE,
  SEVERAL_DATABASES,
  START,
  addMigration,
  connectPglite,
  keepFirstMigrations,
  ownWords,
  readJournal,
  sharedPostgres,
  withTempFolder,
} from './test-support.js';

const emptyPostgres = sharedPostgres();

interface TestDatabase {
  /** Starts the app's database code on the database, one minute after the start before. */
  readonly start: (migrationsFolder: string, appVersion: string) => Promise<void>;
  /** Migrates with Drizzle alone, which is how databases were made before they had a counter. */
  readonly migrateWithoutCounter: (migrationsFolder: string) => Promise<void>;
  readonly query: (statement: string) => Promise<unknown[]>;
  readonly run: (statement: string) => Promise<void>;
  readonly backups: () => Promise<number>;
}

interface Setup {
  readonly database: TestDatabase;
  /** A private copy of the shipped migrations. */
  readonly migrations: string;
  /** Another copy that holds only the first ones, as an older version of the app would. */
  readonly older: (version: number) => Promise<string>;
}

function sqliteDatabase(path: string): TestDatabase {
  const clock = new FakeClock(START);
  // Inside a promise, so that an error is a rejection as it is on Postgres.
  const direct = <T>(work: (client: Database.Database) => T): Promise<T> =>
    new Promise((resolve) => {
      const client = new Database(path);
      try {
        resolve(work(client));
      } finally {
        client.close();
      }
    });
  return {
    start: async (migrationsFolder, appVersion) => {
      clock.advanceMs(60_000);
      await (await openSqlite({ path, migrationsFolder, clock, appVersion })).close();
    },
    migrateWithoutCounter: (migrationsFolder) =>
      direct((client) => {
        migrateSqlite(drizzleSqlite(client), { migrationsFolder });
      }),
    query: (statement) => direct((client) => client.prepare(statement).all()),
    run: (statement) =>
      direct((client) => {
        client.exec(statement);
      }),
    backups: async () => (await readdir(join(path, '..', 'backups')).catch(() => [])).length,
  };
}

async function postgresDatabase(): Promise<TestDatabase> {
  const client = await emptyPostgres();
  const connection = connectPglite(client);
  const clock = new FakeClock(START);
  let backups = 0;
  return {
    start: async (migrationsFolder, appVersion) => {
      clock.advanceMs(60_000);
      const backup = (): Promise<void> => {
        backups += 1;
        return Promise.resolve();
      };
      await preparePostgres(connection, { ...APP, migrationsFolder, clock, appVersion, backup });
    },
    migrateWithoutCounter: (migrationsFolder) =>
      migratePglite(drizzlePglite(client), { migrationsFolder }),
    query: async (statement) => (await client.query(statement)).rows,
    run: async (statement) => {
      await client.exec(statement);
    },
    backups: () => Promise.resolve(backups),
  };
}

const VERSIONS = 'SELECT version, app_version, applied_at FROM database_version ORDER BY version';
const minute = (count: number): number => START.getTime() + count * 60_000;

/** What a later version has dropped on purpose, and why nobody loses anything by it. */
const DROPPED: Readonly<Record<string, readonly string[]>> = {
  // Which stored sign-in service somebody uses. None was ever stored: the one is set in the environment.
  identity: ['provider_id'],
};

/** The columns of `account` that version 1 had, for the row below. */
const ACCOUNT = 'id, display_name, email, role, status, created_at, updated_at';

/** Every table with one synthetic row, using only what database version 1 has. */
const syntheticRows = (time: string): Record<string, string> => ({
  account: `'account-1', 'Synthetic Name', 'one@example.org', 'admin', 'active', ${time}, ${time}`,
  auth_provider: `'provider-1', 'local', '{}', 'sealed', true, false, '["example.org"]', '{}', 'user'`,
  identity: `'identity-1', 'account-1', 'provider-1', 'https://id.example.org', 'subject-1', 'one@example.org', true`,
  person: `'person-1', 'account-1', 'Synthetic Person', 'AU', 'every_batch', false, 'active'`,
  person_access: `'person-1', 'account-1', 'view'`,
  mail_connection: `'mail-1', 'person-1', 'smtp', NULL, '{}', 'sealed', ${time}, 'ok'`,
  notification_channel: `'channel-1', 'account-1', 'ntfy', '{}', NULL, true, '["batch_sent"]'`,
  job: `'job-1', 'person-1', 'prepare', 'done', 'account-1', ${time}, ${time}, ${time}, 0, NULL, 1`,
  event: `'event-1', 'person-1', 'batch_sent', 'info', '{"count":2}', ${time}`,
  notification: `'account-1', 'event-1', NULL`,
  request_view: `'person-1', 'request-1', 'Synthetic Broker', 'sent', ${time}, NULL, NULL`,
  reply: `'reply-1', 'person-1', 'request-1', ${time}, 'done', 'broker@example.org', 'Synthetic', 'Synthetic reply'`,
  audit_event: `'audit-1', 'person-1', 'account-1', 'person_created', '{"confirmed":true}', ${time}`,
});

const { entries: shipped } = await readJournal(migrationsFolderFor('sqlite'));
const current = shipped.length;

describe.each(['sqlite', 'postgres'] as const)('[database-version] on %s', (dialect: Dialect) => {
  const time = dialect === 'sqlite' ? String(START.getTime()) : `'${START.toISOString()}'`;
  /** What `VERSIONS` returns for a step; the two databases store times differently. */
  const step = (version: number, appVersion: string | null, appliedAt: number | null): object => ({
    version,
    app_version: appVersion,
    applied_at: appliedAt === null || dialect === 'sqlite' ? appliedAt : new Date(appliedAt),
  });

  async function withDatabase(run: (setup: Setup) => Promise<void>): Promise<void> {
    await withTempFolder(async (folder) => {
      const migrations = join(folder, 'migrations');
      await cp(migrationsFolderFor(dialect), migrations, { recursive: true });
      const data = join(folder, 'unlisted.db');
      const database = dialect === 'sqlite' ? sqliteDatabase(data) : await postgresDatabase();
      const older = async (version: number): Promise<string> => {
        const target = join(folder, `migrations-${String(version)}`);
        await cp(migrationsFolderFor(dialect), target, { recursive: true });
        await keepFirstMigrations(target, version);
        return target;
      };
      await run({ database, migrations, older });
    });
  }

  it('is the same number as the other database has', async () => {
    const { entries } = await readJournal(migrationsFolderFor(dialect));
    expect(entries).toHaveLength(current);
  });

  it('is recorded for each step of a new database, and goes up by one with a migration', async () => {
    await withDatabase(async ({ database, migrations }) => {
      await database.start(migrations, '0.1.0');
      const first = Array.from({ length: current }, (_, i) => step(i + 1, '0.1.0', minute(1)));
      expect(await database.query(VERSIONS)).toEqual(first);

      await database.start(migrations, '0.2.0');
      expect(await database.query(VERSIONS)).toEqual(first);

      await addMigration(migrations, 'later', [`UPDATE account SET status = 'active'`]);
      await database.start(migrations, '0.3.0');
      expect(await database.query(VERSIONS)).toEqual([
        ...first,
        step(current + 1, '0.3.0', minute(3)),
      ]);
    });
  });

  it('stays as it was, with the data, when any waiting migration fails', async () => {
    await withDatabase(async ({ database, migrations }) => {
      await database.start(migrations, '0.1.0');
      await database.run(
        `INSERT INTO account (${ACCOUNT}) VALUES (${syntheticRows(time)['account'] ?? ''})`,
      );
      const versions = await database.query(VERSIONS);
      const accounts = await database.query('SELECT * FROM account');
      await addMigration(migrations, 'works', [`UPDATE account SET display_name = 'changed'`]);
      await addMigration(migrations, 'broken', ['DELETE FROM account', 'DROP TABLE no_such_table']);

      await expect(database.start(migrations, '0.2.0')).rejects.toThrow();
      expect(await database.query(VERSIONS)).toEqual(versions);
      expect(await database.query('SELECT * FROM account')).toEqual(accounts);
    });
  });

  it('is named, with the highest supported one, when a newer database is refused', async () => {
    await withDatabase(async ({ database, migrations, older }) => {
      await addMigration(migrations, 'later', ['CREATE TABLE later (id integer)']);
      await addMigration(migrations, 'latest', ['CREATE TABLE latest (id integer)']);
      await database.start(migrations, '0.2.0');
      const versions = await database.query(VERSIONS);

      await expect(database.start(await older(current), '0.1.0')).rejects.toMatchObject(
        ownWords(
          'START-16',
          `This database is version ${String(current + 2)}; this app supports up to version ${String(current)}.`,
        ),
      );
      expect(await database.query(VERSIONS)).toEqual(versions);
      expect(await database.query('SELECT * FROM latest')).toEqual([]);
      expect(await database.backups()).toBe(0);
    });
  });

  it('is named as newer also when the newer version changed the table that holds it', async () => {
    await withDatabase(async ({ database, migrations, older }) => {
      await addMigration(migrations, 'later', [
        'ALTER TABLE database_version RENAME COLUMN app_version TO release',
        'ALTER TABLE database_version ADD app_version integer',
      ]);
      const first = await older(current);
      await database.start(first, '0.1.0');
      // The app of this test cannot write to the changed table, so Drizzle takes the step.
      await database.migrateWithoutCounter(migrations);
      await database.run(`INSERT INTO database_version (version) VALUES (${String(current + 1)})`);
      await expect(database.start(first, '0.1.0')).rejects.toMatchObject(
        ownWords(
          'START-16',
          `This database is version ${String(current + 1)}; this app supports up to version ${String(current)}.`,
        ),
      );
    });
  });

  it('is refused when the same number was reached by different steps', async () => {
    await withDatabase(async ({ database, migrations, older }) => {
      const other = await older(current);
      await addMigration(migrations, 'later', ['CREATE TABLE one (id integer)']);
      await addMigration(other, 'later', ['CREATE TABLE another (id integer)']);
      await database.start(migrations, '0.2.0');
      await expect(database.start(other, '0.2.0')).rejects.toMatchObject(
        ownWords(
          'START-16',
          `This database is version ${String(current + 1)}, reached by different steps`,
        ),
      );
    });
  });

  const history = dialect === 'sqlite' ? '__drizzle_migrations' : 'drizzle.__drizzle_migrations';
  it.each([
    ['is ahead', `INSERT INTO database_version (version) VALUES (${String(current + 1)})`],
    ['is behind', `DELETE FROM database_version WHERE version = ${String(current)}`],
    ['misses a step', 'DELETE FROM database_version WHERE version = 1'],
    [
      'skips a number',
      `UPDATE database_version SET version = ${String(current + 1)} WHERE version = ${String(current)}`,
    ],
    ['is gone', 'DROP TABLE database_version'],
    ['has no history beside it', `DELETE FROM ${history}`],
  ])('is refused when the counter %s', async (_case, damage) => {
    await withDatabase(async ({ database, migrations }) => {
      await database.start(migrations, '0.1.0');
      await database.run(damage);
      const before = await database.query(`SELECT hash FROM ${history}`);
      // With a migration waiting, a start that missed the problem would go on to change the data.
      await addMigration(migrations, 'later', ['CREATE TABLE later (id integer)']);
      const error: unknown = await database
        .start(migrations, '0.2.0')
        .catch((reason: unknown) => reason);
      expect(error).toMatchObject(
        ownWords('START-10', 'version number does not match its migration history'),
      );
      // A restore in place would also undo the changes of a program that shares the database.
      expect(String(error)).toContain('Restore a backup, into a database of its own');
      expect(await database.query(`SELECT hash FROM ${history}`)).toEqual(before);
      expect(await database.backups()).toBe(0);
    });
  });

  it.each([
    [
      'cannot be read',
      'CREATE TABLE database_version (label text)',
      `The table database_version has no version column, so the version of this database cannot be ` +
        `read (migrations recorded: 0; this app supports up to version ${String(current)}).`,
    ],
    [
      'is an empty table that something else made',
      'CREATE TABLE database_version (version integer)',
      'version number does not match its migration history',
    ],
  ])('is refused, before a backup or any change, when it %s', async (_case, create, message) => {
    await withDatabase(async ({ database, migrations }) => {
      await database.run(create);
      await expect(database.start(migrations, '0.1.0')).rejects.toMatchObject(
        ownWords('START-10', message),
      );
      expect(await database.query('SELECT * FROM database_version')).toEqual([]);
      await expect(database.query('SELECT * FROM account')).rejects.toThrow();
      expect(await database.backups()).toBe(0);
    });
  });

  it('is refused clearly when the column it was in has gone', async () => {
    await withDatabase(async ({ database, migrations }) => {
      await database.start(migrations, '0.1.0');
      await database.run('ALTER TABLE database_version RENAME COLUMN version TO number');
      await expect(database.start(migrations, '0.1.0')).rejects.toMatchObject(
        ownWords(
          'START-10',
          `(migrations recorded: ${String(current)}; this app supports up to version ${String(current)})`,
        ),
      );
    });
  });

  it.each([
    ['a table', 'CREATE TABLE later (label text)', 'later'],
    ['a view', 'CREATE VIEW later AS SELECT 1 AS label', 'later'],
    ['an index', 'CREATE INDEX later_idx ON account (status)', 'later_idx'],
    [
      'two of them',
      'CREATE TABLE later (label text); CREATE INDEX later_idx ON later (label)',
      'later, later_idx',
    ],
  ])(
    'stays as it was, without a copy, when %s has a name that the upgrade needs',
    async (_case, create, names) => {
      await withDatabase(async ({ database, migrations }) => {
        await database.start(migrations, '0.1.0');
        await database.run(create);
        const versions = await database.query(VERSIONS);
        await addMigration(migrations, 'later', [
          'CREATE TABLE "later" (id integer)',
          'CREATE UNIQUE INDEX "later_idx" ON "later" ("id")',
        ]);
        const error: unknown = await database
          .start(migrations, '0.2.0')
          .catch((reason: unknown) => reason);
        expect(error).toMatchObject(
          ownWords('START-10', `names are already used in this database: ${names}.`),
        );
        expect(String(error)).toContain(OWN_DATABASE_ADVICE);
        expect(await database.query(VERSIONS)).toEqual(versions);
        expect(await database.backups()).toBe(0);
      });
    },
  );

  it.each([
    [
      'the table is made anew',
      [
        'CREATE TABLE "new_reply" (id integer)',
        'DROP TABLE "reply"',
        'ALTER TABLE "new_reply" RENAME TO "reply"',
      ],
    ],
    [
      'the name is used again',
      ['ALTER TABLE "reply" RENAME TO "older"', 'CREATE TABLE "reply" (id integer)'],
    ],
  ])('refuses a first start without a copy, also when later %s', async (_case, later) => {
    await withDatabase(async ({ database, migrations }) => {
      await database.run('CREATE TABLE reply (label text)');
      await addMigration(migrations, 'later', later);
      await expect(database.start(migrations, '0.1.0')).rejects.toMatchObject(
        ownWords('START-10', 'names are already used in this database: reply.'),
      );
      expect(await database.backups()).toBe(0);
    });
  });

  it.each([
    [
      'takes a name of the app again after a rename',
      ['ALTER TABLE event RENAME TO older', 'CREATE TABLE "event" (id integer)'],
    ],
    [
      'takes an earlier name of the app again',
      ['ALTER TABLE renamed RENAME TO older', 'CREATE TABLE "renamed" (id integer)'],
    ],
    [
      'makes the index of a table again that it made anew',
      [
        'CREATE TABLE "new_reply" (id integer, received_at integer)',
        'DROP TABLE reply',
        'ALTER TABLE new_reply RENAME TO reply',
        'CREATE INDEX "reply_received_idx" ON "reply" ("received_at")',
      ],
    ],
    [
      'removes what has the name first',
      ['DROP TABLE IF EXISTS "extra"', 'CREATE TABLE "extra" (id integer)'],
    ],
    [
      'removes the index that has the name first',
      ['DROP INDEX IF EXISTS "extra_idx"', 'CREATE INDEX "extra_idx" ON "event" ("person_id")'],
    ],
    [
      'makes a table anew that had an index made by hand',
      [
        'CREATE TABLE "new_reply" (id integer, received_at integer)',
        'DROP TABLE "reply"',
        'ALTER TABLE "new_reply" RENAME TO "reply"',
        'CREATE INDEX "by_hand_idx" ON "reply" ("received_at")',
      ],
    ],
    ['takes what is there', ['CREATE TABLE IF NOT EXISTS "extra" (id integer)']],
  ])('goes up when an upgrade %s', async (_case, statements) => {
    await withDatabase(async ({ database, migrations }) => {
      await addMigration(migrations, 'earlier', [
        'CREATE TABLE "first_name" (id integer)',
        'ALTER TABLE "first_name" RENAME TO "renamed"',
      ]);
      await database.start(migrations, '0.1.0');
      await database.run(`CREATE TABLE extra (label text); CREATE INDEX extra_idx ON extra (label);
        CREATE INDEX by_hand_idx ON reply (received_at)`);
      await addMigration(migrations, 'later', statements);
      await database.start(migrations, '0.2.0');
      expect(await database.query(VERSIONS)).toHaveLength(current + 2);
    });
  });

  it.each(shipped.map((_, index) => index + 1))(
    'goes from %i to the newest with the data intact, running steps that rewrite data in order',
    SEVERAL_DATABASES,
    async (from) => {
      await withDatabase(async ({ database, migrations, older }) => {
        await database.migrateWithoutCounter(await older(1));
        const rows = syntheticRows(time);
        for (const [table, values] of Object.entries(rows)) {
          await database.run(`INSERT INTO ${table} VALUES (${values})`);
        }
        const before = new Map<string, unknown[]>();
        for (const table of Object.keys(rows)) {
          before.set(table, await database.query(`SELECT * FROM ${table}`));
        }
        await database.start(await older(from), '0.1.0');
        // Each step needs the one before it: the column first, then the old name, then the new one.
        await addMigration(migrations, 'add', ['ALTER TABLE account ADD former_name text']);
        await addMigration(migrations, 'copy', ['UPDATE account SET former_name = display_name']);
        await addMigration(migrations, 'rewrite', [
          `UPDATE account SET display_name = upper(former_name) || ' (' || email || ')'`,
        ]);
        await database.start(migrations, '0.2.0');

        for (const [table, [row]] of before) {
          const expected =
            table === 'account'
              ? {
                  ...(row as object),
                  display_name: 'SYNTHETIC NAME (one@example.org)',
                  former_name: 'Synthetic Name',
                }
              : Object.fromEntries(
                  Object.entries(row as object).filter(
                    ([column]) => DROPPED[table]?.includes(column) !== true,
                  ),
                );
          // Later versions may add columns, but what was there must still be there.
          expect(await database.query(`SELECT * FROM ${table}`)).toMatchObject([expected]);
        }
        const versions = (await database.query(VERSIONS)) as { version: number }[];
        expect(versions.map(({ version }) => version)).toEqual(
          Array.from({ length: current + 3 }, (_, i) => i + 1),
        );
        // Version 1 was reached before the app recorded who took each step, and it says so.
        expect(versions[0]).toEqual(step(1, null, null));
        expect(versions.at(-1)).toEqual(step(current + 3, '0.2.0', minute(2)));
      });
    },
  );
});

describe('[database-version] SQLite backups', () => {
  it('name the version they hold, and complete the upgrade when restored', async () => {
    await withTempFolder(async (folder) => {
      const migrations = join(folder, 'migrations');
      await cp(migrationsFolderFor('sqlite'), migrations, { recursive: true });
      const path = join(folder, 'unlisted.db');
      const clock = new FakeClock(START);
      const open = (migrationsFolder: string): ReturnType<typeof openSqlite> =>
        openSqlite({ path, clock, migrationsFolder, appVersion: '0.2.0' });
      await (await open(migrations)).close();
      const database = sqliteDatabase(path);
      await database.run(
        `INSERT INTO account (${ACCOUNT}) VALUES (${syntheticRows(String(START.getTime()))['account'] ?? ''})`,
      );

      const broken = join(folder, 'broken');
      await cp(migrations, broken, { recursive: true });
      await addMigration(broken, 'broken', ['DROP TABLE no_such_table']);
      await expect(open(broken)).rejects.toThrow('no_such_table');
      const name = `unlisted.db.v${String(current)}.2026-12-29T00-00-00-000Z.before-migration`;
      expect(await readdir(join(folder, 'backups'))).toEqual([name]);
      const backup = join(folder, 'backups', name);
      expect(
        await sqliteDatabase(backup).query('SELECT max(version) AS version FROM database_version'),
      ).toEqual([{ version: current }]);

      await rename(backup, path);
      await addMigration(migrations, 'later', [`UPDATE account SET display_name = 'changed'`]);
      await (await open(migrations)).close();
      expect(await database.query('SELECT display_name FROM account')).toEqual([
        { display_name: 'changed' },
      ]);
      expect(await database.query('SELECT max(version) AS version FROM database_version')).toEqual([
        { version: current + 1 },
      ]);
    });
  });
});
