import { cp } from 'node:fs/promises';
import { connect as connectSocket, createServer, type AddressInfo, type Socket } from 'node:net';
import { inspect } from 'node:util';
import { ProblemError, asAccountId, asJobId, type ProblemCode } from '@unlisted/core';
import { FakeTimers, RecordingLogger } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { createJobRepository } from './jobs/index.js';
import { ann, claimAs, seedPeople, waitingJob } from './jobs/test-support.js';
import { migrationsFolderFor } from './migrations.js';
import { openDatabase } from './open-database.js';
import { withPoolers, withServerSessions, type PoolerOptions } from './pooler-test-support.js';
import { PostgresQueryError } from './postgres-errors.js';
import {
  connectPostgres,
  preparePostgres,
  type PostgresAppDatabase,
  type PostgresConnection,
  type PostgresPrepareOptions,
} from './postgres.js';
import { account } from './schema/postgres.js';
import {
  APP,
  POSTGRES_NAMES_IN_USE,
  START,
  addMigration,
  keepFirstMigrations,
  ownWords,
  readJournal,
  seedAccounts,
  wholeDatabase,
  withTempFolder,
} from './test-support.js';

/**
 * Opt-in: needs a real Postgres server and a user that may create databases. Each test makes a
 * database of its own and removes it. For example:
 * UNLISTED_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres npx vitest run packages/db
 *
 * The server needs `fsync` and `full_page_writes` on, as they are by default. With `-c fsync=off`, which
 * is common for tests, the app warns at every start, and the tests that expect no warning fail.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];
const alice = asAccountId('account-alice');

// A new database with every migration takes seconds on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

/** How many databases these tests have made. Each has a name of its own, also after one was left behind. */
let made = 0;
const databaseName = () => `unlisted_test_${String(process.pid)}_${String(made)}`;

async function withServerDatabase(
  run: (connect: () => PostgresConnection, url: string) => Promise<void>,
  connectionLimitMs?: number,
  queryLimitMs?: number,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  made += 1;
  const name = databaseName();
  await admin.query(`CREATE DATABASE ${name}`);
  const open: PostgresConnection[] = [];
  try {
    const url = new URL(serverUrl ?? '');
    url.pathname = name;
    await run(() => {
      const logger = new RecordingLogger();
      const connection = connectPostgres(url.href, logger, connectionLimitMs, queryLimitMs);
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

  it('is not asked for TLS with a word that is wrong, whether it has TLS or not', async () => {
    await withServerDatabase(async (_connect, url) => {
      const start = async (option: string, value: string): Promise<void> => {
        const address = new URL(url);
        address.searchParams.set(option, value);
        const logger = new RecordingLogger();
        await (await openDatabase({ url: address.href, ...APP, logger })).close();
      };
      for (const word of ['require', 'prefer', 'false']) {
        await expect(start('ssl', word)).rejects.toMatchObject(
          ownWords('START-15', 'Write sslmode=disable instead'),
        );
      }
      await start('sslmode', 'disable');
    });
  });

  it('leaves everything as it was when a migration fails at the commit', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(async (connect) => {
        const { db, schema } = await preparePostgres(connect(), APP);
        await db.insert(schema.account).values(seedAccounts([alice]));
        const versions = await db.select().from(schema.databaseVersion);
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_broken', [
          `UPDATE account SET display_name = 'changed'`,
          'CREATE TABLE child (id text REFERENCES account(id) DEFERRABLE INITIALLY DEFERRED)',
          `INSERT INTO child VALUES ('nobody')`,
        ]);
        const backup = (): Promise<void> => Promise.resolve();
        await expect(
          preparePostgres(connect(), { ...APP, migrationsFolder, backup }),
        ).rejects.toMatchObject({ code: '23503' });
        expect(await db.select().from(schema.databaseVersion)).toEqual(versions);
        expect(await db.select().from(schema.account)).toMatchObject([{ displayName: alice }]);
        await preparePostgres(connect(), APP);
      });
    });
  });

  it('refuses an index named like the version table before the backup step', async () => {
    await withServerDatabase(async (connect) => {
      const connection = connect();
      await connection.db.execute('CREATE TABLE other (version integer)');
      await connection.db.execute('CREATE INDEX database_version ON other (version)');
      const backup = (): Promise<void> => Promise.reject(new Error('the backup step ran'));
      await expect(preparePostgres(connection, { ...APP, backup })).rejects.toMatchObject(
        ownWords('START-10', 'The name database_version is already used by something else'),
      );
    });
  });

  it('refuses a version table whose column types changed before the backup step', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(async (connect) => {
        const { db } = await preparePostgres(connect(), APP);
        await db.execute('ALTER TABLE database_version ALTER applied_at TYPE text');
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_later', ['CREATE TABLE later (id integer)']);
        const backup = (): Promise<void> => Promise.reject(new Error('the backup step ran'));
        await expect(
          preparePostgres(connect(), { ...APP, migrationsFolder, backup }),
        ).rejects.toMatchObject(
          ownWords('START-10', 'The table database_version has been changed (columns: applied_at)'),
        );
      });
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

interface SharedDatabase {
  /** The user that owns the server. */
  readonly admin: pg.Client;
  /** Connects as an ordinary user, whose name is also `user`. */
  readonly connectAsUser: (searchPath?: string, limitMs?: number) => PostgresConnection;
  readonly user: string;
}

/** A database that the app's user, who is not the owner, shares with other programs. */
async function withOrdinaryUser(run: (shared: SharedDatabase) => Promise<void>): Promise<void> {
  const user = `unlisted_test_user_${String(process.pid)}`;
  await withServerDatabase(async (_connect, url) => {
    const admin = new pg.Client({ connectionString: url });
    await admin.connect();
    const open: PostgresConnection[] = [];
    try {
      await admin.query(`CREATE ROLE ${user} LOGIN PASSWORD 'synthetic'`);
      await admin.query(`GRANT CREATE ON DATABASE ${new URL(url).pathname.slice(1)} TO ${user}`);
      const connectAsUser = (searchPath?: string, limitMs?: number): PostgresConnection => {
        const own = new URL(url);
        own.username = user;
        own.password = 'synthetic';
        if (searchPath !== undefined) {
          own.searchParams.set('options', `-c search_path=${searchPath}`);
        }
        const connection = connectPostgres(own.href, new RecordingLogger(), limitMs);
        open.push(connection);
        return connection;
      };
      await run({ admin, connectAsUser, user });
    } finally {
      await Promise.all(open.map((connection) => connection.close()));
      await admin.query(`DROP OWNED BY ${user} CASCADE`);
      await admin.query(`DROP ROLE ${user}`);
      await admin.end();
    }
  });
}

describe.skipIf(serverUrl === undefined)('[database-version] real Postgres server', () => {
  const noBackup = (): Promise<void> => Promise.reject(new Error('the backup step ran'));
  const backup = (): Promise<void> => Promise.resolve();

  /**
   * The error of a start that changed nothing, which has to be one that the log shows. Without a backup
   * step in `options`, none may run.
   */
  async function refused(
    problemCode: ProblemCode,
    admin: pg.Client,
    connection: PostgresConnection,
    options: Partial<PostgresPrepareOptions> = {},
  ): Promise<unknown> {
    const before = await wholeDatabase(admin);
    const error: unknown = await preparePostgres(connection, {
      ...APP,
      backup: noBackup,
      ...options,
    }).catch((reason: unknown) => reason);
    expect(await wholeDatabase(admin)).toEqual(before);
    expect(error).toBeInstanceOf(ProblemError);
    expect(error).toMatchObject({ problemCode });
    return error;
  }

  const refusal = async (...start: Parameters<typeof refused>): Promise<string> =>
    String(await refused(...start));

  it.each(POSTGRES_NAMES_IN_USE)(
    'refuses a database before the backup step: %s',
    async (_case, create, message) => {
      await withServerDatabase(async (connect, url) => {
        const admin = new pg.Client({ connectionString: url });
        await admin.connect();
        try {
          await admin.query(create);
          const shown = await refusal('START-10', admin, connect());
          expect(shown).toContain(message);
          expect(shown).not.toMatch(/marker|61400000000/);
        } finally {
          await admin.end();
        }
      });
    },
  );

  it.each([
    [
      'the schema of the history',
      'CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (hash text, created_at bigint)',
    ],
    [
      'the history itself',
      `CREATE SCHEMA drizzle; CREATE TABLE drizzle.__drizzle_migrations (hash text, created_at bigint);
        GRANT USAGE ON SCHEMA drizzle TO PUBLIC`,
    ],
    [
      'the version table',
      `CREATE TABLE database_version (version integer, app_version text, applied_at timestamptz(3))`,
    ],
  ])('says what is in the way when its user may not read %s', async (_case, create) => {
    await withOrdinaryUser(async ({ admin, connectAsUser }) => {
      await admin.query(`GRANT CREATE ON SCHEMA public TO PUBLIC; ${create}`);
      const error = await refused('START-18', admin, connectAsUser());
      expect(error).toHaveProperty('origin', { error: 'PostgresQueryError', code: '42501' });
      const shown = String(error);
      expect(shown).toContain('The Postgres user that Unlisted connects as may not read');
      expect(shown).toContain('use a database of its own for Unlisted');
      expect(shown).not.toContain('query failed');
    });
  });

  it.each([
    ['its schema is not in the search path', 'SELECT 1', 'other'],
    ['its user may not use the schema', 'REVOKE USAGE ON SCHEMA public FROM PUBLIC', undefined],
  ])('says where to look when %s', async (_case, hide, searchPath) => {
    await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
      await admin.query(
        `GRANT CREATE ON SCHEMA public TO ${user}; CREATE SCHEMA other AUTHORIZATION ${user}`,
      );
      await preparePostgres(connectAsUser(), APP);
      await admin.query(`REVOKE CREATE ON SCHEMA public FROM ${user}; ${hide}`);
      const shown = await refusal('START-18', admin, connectAsUser(searchPath));
      expect(shown).toContain('cannot see its table database_version');
      expect(shown).toContain('Correct the search path or the rights of the user');
    });
  });

  it.each([0, 1, 2])(
    'upgrades version %i also when a later schema of the search path has a table of the same name',
    async (version) => {
      await withTempFolder(async (older) => {
        await cp(migrationsFolderFor('postgres'), older, { recursive: true });
        await keepFirstMigrations(older, version);
        await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
          await admin.query(`GRANT CREATE ON SCHEMA public TO ${user}`);
          const connect = (): PostgresConnection => connectAsUser('public,other');
          if (version > 0) {
            await preparePostgres(connect(), { ...APP, migrationsFolder: older });
          }
          // The user may look in the schema, but not read the table.
          await admin.query(`
            CREATE SCHEMA other;
            GRANT USAGE ON SCHEMA other TO ${user};
            CREATE TABLE other.database_version (label text);
          `);
          const { db, schema } = await preparePostgres(connect(), { ...APP, backup });
          const { entries } = await readJournal(migrationsFolderFor('postgres'));
          expect(await db.$count(schema.databaseVersion)).toBe(entries.length);
          await preparePostgres(connect(), { ...APP, backup: noBackup });
        });
      });
    },
  );

  it.each([
    ['its upgrade from version 1 put it there', 1, 'SELECT 1'],
    ['it was moved', 2, 'ALTER TABLE public.database_version SET SCHEMA own'],
    ['another program has a table called account', 2, 'CREATE TABLE own.account (label text)'],
  ])(
    'upgrades with its version table and its other tables in two schemas or behind one: %s',
    async (_case, version, change) => {
      await withTempFolder(async (folder) => {
        const [older, later] = [`${folder}/older`, `${folder}/later`] as const;
        await cp(migrationsFolderFor('postgres'), older, { recursive: true });
        await keepFirstMigrations(older, version);
        await cp(migrationsFolderFor('postgres'), later, { recursive: true });
        await addMigration(later, '9999_later', ['CREATE TABLE later (id integer)']);
        for (const searchPath of ['own,public', 'public,own']) {
          await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
            await admin.query(
              `GRANT CREATE ON SCHEMA public TO ${user}; CREATE SCHEMA own AUTHORIZATION ${user}`,
            );
            await preparePostgres(connectAsUser('public'), { ...APP, migrationsFolder: older });
            await preparePostgres(connectAsUser('own,public'), { ...APP, backup });
            await admin.query(change);
            await preparePostgres(connectAsUser(searchPath), { ...APP, backup: noBackup });
            const upgrade = { ...APP, migrationsFolder: later };
            await preparePostgres(connectAsUser(searchPath), { ...upgrade, backup });
            await preparePostgres(connectAsUser(searchPath), { ...upgrade, backup: noBackup });
          });
        }
      });
    },
  );

  it('refuses a first start clearly when public has the name and another schema comes first', async () => {
    await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
      await admin.query(`
        CREATE SCHEMA own AUTHORIZATION ${user};
        CREATE TABLE public.database_version (label text);
      `);
      expect(await refusal('START-10', admin, connectAsUser('own,public'))).toContain(
        'The table database_version has no version column',
      );
    });
  });

  /** Makes the app's database in `public` as the ordinary user, at an earlier version if given. */
  async function withAppDatabase(
    version: number | undefined,
    run: (shared: SharedDatabase) => Promise<void>,
  ): Promise<void> {
    await withTempFolder(async (older) => {
      await cp(migrationsFolderFor('postgres'), older, { recursive: true });
      if (version !== undefined) await keepFirstMigrations(older, version);
      await withOrdinaryUser(async (shared) => {
        const { admin, connectAsUser, user } = shared;
        await admin.query(`
          GRANT CREATE ON SCHEMA public TO ${user};
          CREATE SCHEMA own AUTHORIZATION ${user};
          CREATE SCHEMA other AUTHORIZATION ${user};
        `);
        await preparePostgres(connectAsUser('public'), { ...APP, migrationsFolder: older });
        await run(shared);
      });
    });
  }

  it.each([undefined, 'own,public', 'own', 'none'])(
    'refuses a first start that would not make its tables in public: search path %s',
    async (searchPath) => {
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(`
          GRANT CREATE ON SCHEMA public TO ${user};
          CREATE SCHEMA own AUTHORIZATION ${user};
          CREATE SCHEMA AUTHORIZATION ${user};
        `);
        const shown = await refusal('START-18', admin, connectAsUser(searchPath));
        expect(shown).toContain('Its tables have to be in the schema public');
        expect(shown).toContain('Put public first in the search path');
        expect(shown).not.toContain(user);
        await preparePostgres(connectAsUser('public,own'), APP);
      });
    },
  );

  it.each([
    ['own,other,public', 'CREATE TABLE other.database_version (label text)'],
    ['own', 'SELECT 1'],
    ['own,public', 'DROP TABLE public.database_version'],
  ])(
    'does not give an empty app beside the old data when the history is gone: search path %s',
    async (searchPath, change) => {
      await withAppDatabase(undefined, async ({ admin, connectAsUser }) => {
        await admin.query(`DROP SCHEMA drizzle CASCADE; ${change}`);
        const shown = await refusal('START-18', admin, connectAsUser(searchPath));
        expect(shown).toContain('If Unlisted has used this database before');
        expect(shown).toContain('Restore a backup');
      });
    },
  );

  it.each(['public,other', 'public,own,other'])(
    'does not give an empty app when the tables were moved as well: search path %s',
    async (searchPath) => {
      await withAppDatabase(undefined, async ({ admin, connectAsUser }) => {
        await admin.query(`
          DROP SCHEMA drizzle CASCADE;
          DO $$ DECLARE name text; BEGIN
            FOR name IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' LOOP
              EXECUTE format('ALTER TABLE public.%I SET SCHEMA other', name);
            END LOOP;
          END $$;
        `);
        const shown = await refusal('START-10', admin, connectAsUser(searchPath));
        expect(shown).toContain('version number does not match its migration history');
        expect(shown).toContain('Restore a backup');
      });
    },
  );

  it.each([
    [
      'an account and a database_version',
      `CREATE TABLE other.account (label text);
        CREATE TABLE other.database_version (version integer, label text)`,
    ],
    [
      'a database_version with the same columns',
      `CREATE TABLE other.database_version
        (version integer, app_version text, applied_at timestamptz(3))`,
    ],
  ])('starts beside another program that has %s later in the path', async (_case, create) => {
    await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
      await admin.query(`
        GRANT CREATE ON SCHEMA public TO ${user};
        CREATE SCHEMA other;
        GRANT USAGE ON SCHEMA other TO ${user};
        ${create};
      `);
      await preparePostgres(connectAsUser('public,other'), { ...APP, backup });
      await preparePostgres(connectAsUser('public,other'), { ...APP, backup: noBackup });
    });
  });

  it.each([
    ['version 1', 1, 'SELECT 1'],
    [
      'version 1, beside a table called account of another program',
      1,
      'CREATE TABLE own.account (label text)',
    ],
    ['version 1, beside a type called job', 1, `CREATE TYPE own.job AS ENUM ('one')`],
    [
      'version 2, whose version table is in sight',
      2,
      'ALTER TABLE public.database_version SET SCHEMA own',
    ],
  ])('says so when an upgrade does not find the tables: %s', async (_case, version, change) => {
    await withAppDatabase(version, async ({ admin, connectAsUser }) => {
      await admin.query(change);
      const shown = await refusal('START-18', admin, connectAsUser('own'));
      const isOtherInSight = change.includes('own.account');
      expect(shown).toContain(
        'does not find the tables that this upgrade changes: ' +
          `${isOtherInSight ? '' : 'account, '}audit_event, event, identity, job`,
      );
      expect(shown).toContain('Correct the search path');
      if (isOtherInSight) {
        // The upgrade changes `account`, and must not change the one of the other program.
        expect(await refusal('START-18', admin, connectAsUser('own,public'))).toContain(
          'It lacks: ownership of the table account.',
        );
      }
      const path = isOtherInSight ? 'public,own' : 'own,public';
      await preparePostgres(connectAsUser(path), { ...APP, backup });
    });
  });

  const INSERT_RIGHTS = 'INSERT on drizzle.__drizzle_migrations, INSERT on database_version';
  const OWNERSHIP = ['account', 'audit_event', 'event', 'identity', 'job']
    .map((table) => `ownership of the table ${table}`)
    .join(', ');
  it.each([
    ['may not create schemas', 0, 'REVOKE CREATE ON DATABASE', 'CREATE on the database'],
    ['may not create tables', 0, 'REVOKE CREATE ON SCHEMA public', 'CREATE on the schema public'],
    [
      'may not create the version table',
      1,
      'REVOKE CREATE ON SCHEMA public',
      'CREATE on the schema public',
    ],
    ['may only read', 2, 'read', `CREATE on the schema drizzle, ${INSERT_RIGHTS}, ${OWNERSHIP}`],
    ['may do everything but does not own the tables', 2, 'all', OWNERSHIP],
  ])('names the missing rights when its user %s', async (_case, version, rights, missing) => {
    await withAppDatabase(version, async ({ admin, connectAsUser, user }) => {
      const { rows } = await admin.query<{ name: string }>('SELECT current_database() AS name');
      const kind = { read: 'SELECT', all: 'ALL' }[rights];
      await admin.query(
        kind === undefined
          ? `${rights.replace('DATABASE', `DATABASE ${rows[0]?.name ?? ''}`)} FROM ${user}`
          : `REASSIGN OWNED BY ${user} TO CURRENT_USER;
              GRANT ${kind === 'ALL' ? 'ALL' : 'USAGE'} ON SCHEMA public, drizzle TO ${user};
              GRANT ${kind} ON ALL TABLES IN SCHEMA public, drizzle TO ${user};
              GRANT ${kind} ON ALL SEQUENCES IN SCHEMA drizzle TO ${user}`,
      );
      const shown = await refusal('START-18', admin, connectAsUser());
      // Later migrations may alter more tables, which come after these.
      expect(shown).toContain(`may not do what this upgrade needs. It lacks: ${missing}`);
      expect(shown).not.toContain('query failed');
      // Or the user could be given the table of another program, which the upgrade would then change.
      expect(shown).toContain(
        'If its search path finds a table of another program before one of Unlisted, correct the ' +
          'search path instead.',
      );
    });
  });

  it('names the right to make tables for every upgrade that makes one', async () => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', ['CREATE TABLE "later" (id integer)']);
      await withAppDatabase(undefined, async ({ admin, connectAsUser, user }) => {
        await admin.query(`
          REVOKE CREATE ON SCHEMA public FROM ${user};
          ALTER SCHEMA own OWNER TO CURRENT_USER;
          GRANT USAGE ON SCHEMA own TO ${user};
        `);
        const upgrade = { migrationsFolder: later };
        expect(await refusal('START-18', admin, connectAsUser('public'), upgrade)).toContain(
          'It lacks: CREATE on the schema public.',
        );
        // The name of another schema can say something about another program.
        expect(await refusal('START-18', admin, connectAsUser('own,public'), upgrade)).toContain(
          'It lacks: CREATE on the first schema of its search path.',
        );
        await admin.query(`GRANT CREATE ON SCHEMA public TO ${user}`);
        await preparePostgres(connectAsUser('public'), { ...APP, ...upgrade, backup });
      });
    });
  });

  it('upgrades for a user who may add only the columns that the app writes', async () => {
    await withAppDatabase(2, async ({ admin, connectAsUser, user }) => {
      await admin.query(`
        ALTER SCHEMA drizzle OWNER TO CURRENT_USER;
        GRANT USAGE, CREATE ON SCHEMA drizzle TO ${user};
        ALTER TABLE drizzle.__drizzle_migrations OWNER TO CURRENT_USER;
        GRANT SELECT, INSERT (hash, created_at) ON drizzle.__drizzle_migrations TO ${user};
        GRANT USAGE ON ALL SEQUENCES IN SCHEMA drizzle TO ${user};
        ALTER TABLE database_version OWNER TO CURRENT_USER;
        GRANT SELECT, INSERT (version, app_version, applied_at) ON database_version TO ${user};
      `);
      await preparePostgres(connectAsUser(), { ...APP, backup });
    });
  });

  it('does not take a table of another program for one that the upgrade makes itself', async () => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', [
        'CREATE TABLE "later" (id integer)',
        'ALTER TABLE "later" ADD label text',
      ]);
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(`
          GRANT CREATE ON SCHEMA public TO ${user};
          CREATE SCHEMA other;
          GRANT USAGE ON SCHEMA other TO ${user};
          CREATE TABLE other.job (label text);
          CREATE TABLE other.later (label text);
        `);
        await preparePostgres(connectAsUser('public,other'), { ...APP, backup });
        const upgrade = { ...APP, migrationsFolder: later, backup };
        await preparePostgres(connectAsUser('public,other'), upgrade);
      });
    });
  });

  it('starts for a user who may only read when nothing has to be upgraded', async () => {
    await withAppDatabase(undefined, async ({ admin, connectAsUser, user }) => {
      await admin.query(`
        REASSIGN OWNED BY ${user} TO CURRENT_USER;
        REVOKE CREATE ON SCHEMA public FROM ${user};
        GRANT USAGE ON SCHEMA drizzle TO ${user};
        GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO ${user};
      `);
      await preparePostgres(connectAsUser(), { ...APP, backup: noBackup });
    });
  });

  it.each([
    ['CREATE INDEX "job_later"\n  ON "job" ("id")', 'CREATE INDEX job_later'],
    ['CREATE INDEX "job_later" ON "job" ("id");', 'CREATE INDEX job_later ON job (id)'],
  ])(
    'says plainly that a right was missing when only the upgrade itself could show it: %j',
    async (statement, step) => {
      await withTempFolder(async (later) => {
        await cp(migrationsFolderFor('postgres'), later, { recursive: true });
        await addMigration(later, '9999_later', [statement]);
        await withAppDatabase(undefined, async ({ admin, connectAsUser, user }) => {
          // The user owns the tables, but a new index also needs this right.
          await admin.query(`REVOKE CREATE ON SCHEMA public FROM ${user}`);
          const upgrade = { migrationsFolder: later, backup };
          const error = await refused('START-18', admin, connectAsUser(), upgrade);
          expect(String(error)).toContain(
            `may not do what this upgrade needs. It was refused at: ${step}. The upgrade was undone`,
          );
          expect(error).toHaveProperty('origin', { error: 'PostgresQueryError', code: '42501' });
        });
      });
    },
  );

  it('upgrades for a user who owns the tables only through another role', async () => {
    await withAppDatabase(2, async ({ admin, connectAsUser, user }) => {
      const owner = `${user}_owner`;
      await admin.query(`CREATE ROLE ${owner}; GRANT ${owner} TO ${user}`);
      try {
        await admin.query(`
          ALTER SCHEMA drizzle OWNER TO ${owner};
          ALTER TABLE drizzle.__drizzle_migrations OWNER TO ${owner};
          ALTER TABLE database_version OWNER TO ${owner};
          ALTER TABLE job OWNER TO ${owner};
        `);
        await preparePostgres(connectAsUser(), { ...APP, backup });
      } finally {
        await admin.query(`REASSIGN OWNED BY ${owner} TO CURRENT_USER; DROP ROLE ${owner}`);
      }
    });
  });

  it('names the ownership that its user has only after a change of role', async () => {
    await withAppDatabase(2, async ({ admin, connectAsUser, user }) => {
      const owner = `${user}_owner`;
      await admin.query(`CREATE ROLE ${owner}; GRANT ${owner} TO ${user} WITH INHERIT FALSE`);
      try {
        await admin.query(`ALTER TABLE job OWNER TO ${owner}`);
        expect(await refusal('START-18', admin, connectAsUser())).toContain(
          'It lacks: ownership of the table job',
        );
      } finally {
        await admin.query(`REASSIGN OWNED BY ${owner} TO CURRENT_USER; DROP ROLE ${owner}`);
      }
    });
  });

  it('upgrades version 1 beside another program with the same tables later in the path', async () => {
    await withAppDatabase(1, async ({ admin, connectAsUser }) => {
      await admin.query(`
        CREATE TABLE other.account (label text);
        CREATE TABLE other.database_version
          (version integer, app_version text, applied_at timestamptz(3));
      `);
      await preparePostgres(connectAsUser('public,other'), { ...APP, backup });
    });
  });

  it('upgrades beside things with the names that it needs where they are not in the way', async () => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', [
        'CREATE TABLE "later" (id integer)',
        'CREATE INDEX "later_idx" ON "later" ("id")',
        'CREATE INDEX "job_later" ON "job" ("id")',
        'CREATE INDEX "job_type" ON "job" ("id")',
      ]);
      await withAppDatabase(undefined, async ({ admin, connectAsUser }) => {
        await admin.query(`
          CREATE TABLE other.later (label text);
          CREATE INDEX later_idx ON other.later (label);
          CREATE TABLE own.program (label text);
          CREATE INDEX job_later ON own.program (label);
          CREATE TYPE public.job_type AS ENUM ('one');
        `);
        const upgrade = { ...APP, migrationsFolder: later, backup };
        // The new table goes into the first schema, and an index into the schema of its table.
        await preparePostgres(connectAsUser('own,public,other'), upgrade);
      });
    });
  });

  it.each([
    ['CREATE TABLE own.job (label text)', '42703'],
    ['CREATE VIEW own.job AS SELECT 1 AS label', '42809'],
  ])('says plainly that another program may be in the way of a step: %s', async (create, code) => {
    await withAppDatabase(2, async ({ admin, connectAsUser, user }) => {
      await admin.query(`SET ROLE ${user}; ${create}; RESET ROLE`);
      const error = await refused('START-10', admin, connectAsUser('own,public'), { backup });
      expect(String(error)).toMatch(
        new RegExp(`stopped at a step that does not fit this database \\(${code}\\): \\w+ .*job`),
      );
      expect(String(error)).toContain('The upgrade was undone');
      expect(String(error)).toContain('correct the search path');
      expect(String(error)).not.toContain('query failed');
      expect(error).toHaveProperty('origin', { error: 'PostgresQueryError', code });
      await preparePostgres(connectAsUser('public,own'), { ...APP, backup });
    });
  });

  it.each([
    {
      what: 'a table that was moved out of public',
      change: 'ALTER TABLE person SET SCHEMA own',
      back: 'ALTER TABLE own.person SET SCHEMA public',
      searchPath: 'public,own',
      code: '42P01',
      advice: 'moved out of the schema public: then move it back',
    },
    {
      what: 'the schema public, which was renamed',
      change: 'ALTER SCHEMA public RENAME TO renamed',
      back: 'ALTER SCHEMA renamed RENAME TO public',
      searchPath: 'renamed',
      code: '3F000',
      advice: 'the schema public was renamed: then give it its name back',
    },
  ])('says plainly that a step needs $what', async (one) => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', [
        'ALTER TABLE "job" ADD CONSTRAINT "job_later_fk" FOREIGN KEY ("person_id") REFERENCES "public"."person"("id")',
      ]);
      await withAppDatabase(undefined, async ({ admin, connectAsUser }) => {
        await admin.query(one.change);
        const upgrade = { migrationsFolder: later, backup };
        const error = await refused('START-10', admin, connectAsUser(one.searchPath), upgrade);
        expect(String(error)).toContain(
          `a step that does not fit this database (${one.code}): ALTER TABLE job`,
        );
        expect(String(error)).toContain('The upgrade was undone');
        expect(String(error)).toContain(one.advice);
        expect(error).toHaveProperty('origin', { error: 'PostgresQueryError', code: one.code });
        await admin.query(one.back);
        await preparePostgres(connectAsUser('public'), { ...APP, ...upgrade });
      });
    });
  });

  it('gives no such advice for a step that needs nothing in public', async () => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', ['ALTER TABLE own."missing" ADD COLUMN "one" text']);
      await withAppDatabase(undefined, async ({ connectAsUser }) => {
        const upgrade = preparePostgres(connectAsUser('public'), {
          ...APP,
          migrationsFolder: later,
          backup,
        });
        await expect(upgrade).rejects.toMatchObject({ name: 'PostgresQueryError', code: '42P01' });
      });
    });
  });

  it('says plainly that the name of a constraint is in use', async () => {
    await withTempFolder(async (later) => {
      await cp(migrationsFolderFor('postgres'), later, { recursive: true });
      await addMigration(later, '9999_later', [
        'CREATE TABLE "later" (id integer, CONSTRAINT "later_pk" PRIMARY KEY ("id"))',
      ]);
      await withAppDatabase(undefined, async ({ admin, connectAsUser }) => {
        await admin.query('CREATE TABLE later_pk (label text)');
        const upgrade = { migrationsFolder: later, backup };
        expect(await refusal('START-10', admin, connectAsUser(), upgrade)).toContain(
          'a step that does not fit this database (42P07): CREATE TABLE later (',
        );
      });
    });
  });

  it('upgrades version 1 beside a type called database_version in public', async () => {
    await withTempFolder(async (older) => {
      await cp(migrationsFolderFor('postgres'), older, { recursive: true });
      await keepFirstMigrations(older, 1);
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(
          `GRANT CREATE ON SCHEMA public TO ${user}; CREATE SCHEMA own AUTHORIZATION ${user}`,
        );
        await preparePostgres(connectAsUser('public'), { ...APP, migrationsFolder: older });
        await admin.query(`CREATE TYPE public.database_version AS ENUM ('one')`);
        // The app makes its table in the first schema, where the type is not in the way.
        await preparePostgres(connectAsUser('own,public'), { ...APP, backup });
        await preparePostgres(connectAsUser('own,public'), { ...APP, backup: noBackup });
        expect(await refusal('START-18', admin, connectAsUser('public'))).toContain(
          'cannot see its table',
        );
      });
    });
  });

  it('still finds its tables in public after a schema is put in front of it', async () => {
    await withTempFolder(async (older) => {
      await cp(migrationsFolderFor('postgres'), older, { recursive: true });
      await keepFirstMigrations(older, 1);
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query('GRANT CREATE ON SCHEMA public TO PUBLIC');
        await preparePostgres(connectAsUser(), { ...APP, migrationsFolder: older });
        await preparePostgres(connectAsUser(), { ...APP, backup });
        await admin.query(`CREATE SCHEMA AUTHORIZATION ${user}`);
        await preparePostgres(connectAsUser(), { ...APP, backup: noBackup });
        // Losing the history must not look like a new database and give an empty app.
        await admin.query('DROP SCHEMA drizzle CASCADE');
        expect(await refusal('START-10', admin, connectAsUser())).toContain(
          'version number does not match its migration history',
        );
      });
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

describe.skipIf(serverUrl === undefined)('[unsaved-transaction] real Postgres server', () => {
  const [marked] = seedAccounts([asAccountId('marker-5f1c')]);
  if (marked === undefined) throw new Error('expected an account');

  /** Postgres then refuses everything until the end, and answers the commit with a rollback. */
  const saveAndHideAFailure = async (
    transaction: Pick<PostgresAppDatabase['db'], 'insert' | 'execute'>,
  ): Promise<void> => {
    await transaction.insert(account).values(marked);
    await transaction.execute('select 1/0').catch(() => undefined);
  };

  it('fails a transaction that saved nothing because the app hid a failed query', async () => {
    await withServerDatabase(async (connect) => {
      const connection = connect();
      const { db } = await preparePostgres(connection, APP);
      for (const work of [
        () => db.transaction(saveAndHideAFailure),
        // Migrations run on a session like this one.
        () => connection.exclusively((session) => session.db.transaction(saveAndHideAFailure)),
      ]) {
        const error: unknown = await work().catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(PostgresQueryError);
        expect(error).toMatchObject({ query: 'commit', outcomeUnknown: false });
        expect(String(error)).toContain('nothing was saved');
        expect(inspect(error, { depth: null, showHidden: true })).not.toContain(marked.id);
        expect(await db.$count(account)).toBe(0);
      }
    });
  });

  it('saves a transaction in which the app handled the failure of a nested one', async () => {
    await withServerDatabase(async (connect) => {
      const { db } = await preparePostgres(connect(), APP);
      const [kept] = seedAccounts([alice]);
      if (kept === undefined) throw new Error('expected an account');
      const result = await db.transaction(async (outer) => {
        await outer.insert(account).values(kept);
        // The nested one fails by itself, even though the app hid its failed query.
        await expect(outer.transaction(saveAndHideAFailure)).rejects.toThrow(PostgresQueryError);
        return 'done';
      });
      expect(result).toBe('done');
      expect(await db.select().from(account)).toEqual([{ ...kept, addressKnownBy: 'nobody' }]);
    });
  });
});

/** Stands between the app and the server, so that a test can lose the connection at a chosen moment. */
class BreakableNetwork {
  /** Loses the connection when this SQL is sent: before the server gets it, or once it has answered. */
  loseAt: { readonly sql: string; readonly when: 'before' | 'after' } | undefined;
  /** What holds this SQL is not passed on, and the connection stays open. */
  withoutAnswer: string | undefined;
  /** What holds this SQL is only passed on after `until`, and the connection stays open. */
  late: { readonly sql: string; readonly until: Promise<void> } | undefined;
  /** New connections are accepted, but nothing on them is passed on. */
  silent = false;
  /** The question for the isolation level is only passed on after this. */
  levelAfter: Promise<void> | undefined;
  private wasLate = false;
  /** How often `loseAt` has happened. */
  losses = 0;
  private readonly sockets = new Set<Socket>();
  private readonly target = new URL(serverUrl ?? '');
  private readonly server = createServer((app) => {
    this.join(app);
  });

  /** How many connections are open, counted at both ends. */
  get open(): number {
    return this.sockets.size;
  }

  /** Waits until something was held back by `late`. */
  async held(): Promise<void> {
    await expect.poll(() => this.wasLate).toBe(true);
  }

  async start(port = 0): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
    return (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    const stopped = new Promise((resolve) => this.server.close(resolve));
    this.cut();
    await stopped;
  }

  cut(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  private join(app: Socket): void {
    if (this.silent) {
      this.sockets.add(app);
      app.on('error', () => undefined);
      app.on('close', () => this.sockets.delete(app));
      return;
    }
    const server = connectSocket(Number(this.target.port || 5432), this.target.hostname);
    const lose = (): void => {
      this.losses += 1;
      app.destroy();
    };
    let loseTheAnswer = false;
    app.on('data', (data) => {
      // What the app asks on each new connection is passed on. It holds the word `commit` too.
      if (data.includes('default_transaction_isolation')) {
        void (this.levelAfter ?? Promise.resolve()).then(() => server.write(data));
        return;
      }
      if (this.late !== undefined && data.includes(this.late.sql)) {
        this.wasLate = true;
        void this.late.until.then(() => server.write(data));
        return;
      }
      if (this.withoutAnswer !== undefined && data.includes(this.withoutAnswer)) return;
      if (this.loseAt === undefined || !data.includes(this.loseAt.sql)) server.write(data);
      else if (this.loseAt.when === 'before') lose();
      else {
        loseTheAnswer = true;
        server.write(data);
      }
    });
    server.on('data', (data) => {
      if (loseTheAnswer) lose();
      else app.write(data);
    });
    for (const [socket, other] of [
      [app, server],
      [server, app],
    ] as const) {
      this.sockets.add(socket);
      socket.on('error', () => undefined);
      socket.on('close', () => {
        this.sockets.delete(socket);
        other.destroy();
      });
    }
  }
}

describe.skipIf(serverUrl === undefined)('[lost-connection] real Postgres server', () => {
  const marker = 'marker-5f1c';
  const marked = seedAccounts([asAccountId(marker)]);
  const loseOwnConnection = sql`select pg_terminate_backend(pg_backend_pid()), ${marker}::text`;

  interface Setup {
    readonly network: BreakableNetwork;
    readonly port: number;
    readonly logger: RecordingLogger;
    readonly connection: PostgresConnection;
    readonly database: PostgresAppDatabase;
  }

  /** Also checks that nothing was thrown outside a promise, which would stop the app. */
  async function withBreakableNetwork(
    run: (setup: Setup) => Promise<void>,
    connectionLimitMs?: number,
  ): Promise<void> {
    const crashes: unknown[] = [];
    const recordCrash = (error: unknown): void => {
      crashes.push(error);
    };
    process.on('uncaughtExceptionMonitor', recordCrash);
    try {
      await withServerDatabase(async (_connect, serverDatabase) => {
        const network = new BreakableNetwork();
        const port = await network.start();
        const url = new URL(serverDatabase);
        url.host = `127.0.0.1:${String(port)}`;
        const logger = new RecordingLogger();
        const connection = connectPostgres(url.href, logger, connectionLimitMs);
        try {
          const database = await preparePostgres(connection, APP);
          await run({ network, port, logger, connection, database });
        } finally {
          await connection.close();
          await network.stop();
        }
      });
    } finally {
      process.off('uncaughtExceptionMonitor', recordCrash);
    }
    expect(crashes).toEqual([]);
  }

  async function cleanFailureOf(work: PromiseLike<unknown>): Promise<PostgresQueryError> {
    const error: unknown = await Promise.resolve(work).then(
      () => undefined,
      (reason: unknown) => reason,
    );
    const printed = inspect(error, { depth: null, showHidden: true });
    expect(printed).not.toContain(marker);
    expect(printed).not.toContain('127.0.0.1');
    if (!(error instanceof PostgresQueryError)) throw new Error(`not a clean error: ${printed}`);
    return error;
  }

  it('uses a new connection after one is lost between queries, and logs the loss once', async () => {
    await withBreakableNetwork(async ({ network, logger, database: { db, schema } }) => {
      await db.$count(schema.account);
      network.cut();
      await expect.poll(() => logger.entries.length).toBeGreaterThan(0);
      expect(await db.$count(schema.account)).toBe(0);
      expect(logger.entries).toEqual([
        { level: 'warn', message: 'Lost a Postgres connection', fields: { error: 'Error' } },
      ]);
    });
  });

  it('logs the code when somebody ends the connections between queries', async () => {
    await withBreakableNetwork(async ({ logger, database: { db, schema } }) => {
      await db.$count(schema.account);
      const admin = new pg.Client({ connectionString: serverUrl });
      await admin.connect();
      try {
        await admin.query(
          'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1',
          [databaseName()],
        );
      } finally {
        await admin.end();
      }
      await expect.poll(() => logger.entries.length).toBeGreaterThan(0);
      expect(await db.$count(schema.account)).toBe(0);
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: 'Lost a Postgres connection',
          fields: { error: 'DatabaseError', code: '57P01' },
        },
      ]);
    });
  });

  it('fails only the query that was running when the server ended the connection', async () => {
    await withBreakableNetwork(async ({ database: { db, schema } }) => {
      const error = await cleanFailureOf(db.execute(loseOwnConnection));
      expect(error).toMatchObject({ code: '57P01', outcomeUnknown: true });
      expect(await db.$count(schema.account)).toBe(0);
    });
  });

  it('saves nothing when the server ends the connection during a transaction', async () => {
    await withBreakableNetwork(async ({ logger, database: { db, schema } }) => {
      const error = await cleanFailureOf(
        db.transaction(async (transaction) => {
          await transaction.insert(schema.account).values(marked);
          await transaction.execute(loseOwnConnection);
        }),
      );
      // The query that failed, not the attempt to roll back afterwards.
      expect(error).toMatchObject({ code: '57P01', outcomeUnknown: false });
      expect(error.message).toContain('pg_terminate_backend');
      expect(await db.$count(schema.account)).toBe(0);
      expect(logger.entries).toHaveLength(1);
    });
  });

  it('saves nothing when the connection is lost between the queries of a transaction', async () => {
    await withBreakableNetwork(async ({ network, logger, database: { db, schema } }) => {
      const error = await cleanFailureOf(
        db.transaction((outer) =>
          outer.transaction(async (inner) => {
            await inner.insert(schema.account).values(marked);
            network.cut();
            await expect.poll(() => logger.entries.length).toBeGreaterThan(0);
            await inner.select().from(schema.account);
          }),
        ),
      );
      expect(error.message).toContain('from "account"');
      expect(error.outcomeUnknown).toBe(false);
      expect(await db.$count(schema.account)).toBe(0);
    });
  });

  it("passes on the app's own error when the connection is lost as well", async () => {
    await withBreakableNetwork(async ({ network, database: { db, schema } }) => {
      const own = new Error('the app changed its mind');
      const work = db.transaction(async (transaction) => {
        await transaction.insert(schema.account).values(marked);
        network.cut();
        throw own;
      });
      await expect(work).rejects.toBe(own);
      expect(await db.$count(schema.account)).toBe(0);
    });
  });

  it.each([
    ['before the server gets it', 'before', 0],
    ['after the server has done it', 'after', 1],
  ] as const)(
    'does not say what happened to a commit that is lost %s, and does not repeat it',
    async (_case, when, saved) => {
      await withBreakableNetwork(async ({ network, database: { db, schema } }) => {
        network.loseAt = { sql: 'commit', when };
        const error = await cleanFailureOf(
          db.transaction((transaction) => transaction.insert(schema.account).values(marked)),
        );
        expect(error.message).toContain('may or may not have been saved');
        expect(error.message).not.toContain('failed');
        expect(error.outcomeUnknown).toBe(true);
        expect(network.losses).toBe(1);
        expect(await db.$count(schema.account)).toBe(saved);
      });
    },
  );

  it.each([
    ['before the server gets it', 'before', 0],
    ['after the server has done it', 'after', 1],
  ] as const)(
    'does not say what happened to a single change that is lost %s, and does not repeat it',
    async (_case, when, saved) => {
      await withBreakableNetwork(async ({ network, database: { db, schema } }) => {
        network.loseAt = { sql: 'insert into', when };
        const error = await cleanFailureOf(db.insert(schema.account).values(marked));
        expect(error.message).toContain('may or may not have been saved');
        expect(error.message).toContain('insert into "account"');
        expect(error.message).not.toContain('failed');
        expect(error.outcomeUnknown).toBe(true);
        expect(network.losses).toBe(1);
        expect(await db.$count(schema.account)).toBe(saved);
      });
    },
  );

  it('does not say what happened to a commit during which the server ended the connection', async () => {
    await withBreakableNetwork(async ({ database: { db } }) => {
      await db.execute('CREATE TABLE late (value integer)');
      await db.execute(`CREATE FUNCTION leave() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN PERFORM pg_terminate_backend(pg_backend_pid()); PERFORM pg_sleep(1); RETURN NULL; END $$`);
      await db.execute(`CREATE CONSTRAINT TRIGGER leave AFTER INSERT ON late
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION leave()`);
      const error = await cleanFailureOf(
        db.transaction((transaction) => transaction.execute('INSERT INTO late VALUES (1)')),
      );
      expect(error).toMatchObject({ code: '57P01', query: 'commit', outcomeUnknown: true });
    });
  });

  it('passes the settings of a transaction on', async () => {
    await withBreakableNetwork(async ({ database: { db } }) => {
      const settings = await db.transaction(
        (transaction) =>
          transaction
            .select({
              isolation: sql`current_setting('transaction_isolation')`,
              readOnly: sql`current_setting('transaction_read_only')`,
            })
            .from(sql`(select 1) as one`),
        { isolationLevel: 'serializable', accessMode: 'read only' },
      );
      expect(settings).toEqual([{ isolation: 'serializable', readOnly: 'on' }]);
    });
  });

  it('keeps a connection after a transaction that worked, and closes it after one that failed', async () => {
    await withBreakableNetwork(async ({ database: { db } }) => {
      const session = { id: sql<number>`pg_backend_pid()` };
      const one = sql`(select 1) as one`;
      const inTransaction = await db.transaction((transaction) =>
        transaction.select(session).from(one),
      );
      expect(await db.select(session).from(one)).toEqual(inTransaction);
      const own = new Error('the app changed its mind');
      await expect(db.transaction(() => Promise.reject(own))).rejects.toBe(own);
      expect(await db.select(session).from(one)).not.toEqual(inTransaction);
    });
  });

  it('logs a loss once when the server ends a transaction that is between queries', async () => {
    await withBreakableNetwork(async ({ logger, database: { db } }) => {
      await cleanFailureOf(
        db.transaction(async (transaction) => {
          const [session] = await transaction
            .select({ id: sql<number>`pg_backend_pid()` })
            .from(sql`(select 1) as one`);
          await db.execute(sql`select pg_terminate_backend(${session?.id})`);
          await expect.poll(() => logger.entries.length).toBeGreaterThan(0);
          // Time for the end of the connection to follow the server's last message.
          await new Promise((resolve) => setTimeout(resolve, 100));
          await transaction.execute('select 1');
        }),
      );
      expect(logger.entries).toHaveLength(1);
    });
  });

  it('does not run out of connections when they are lost as transactions begin', async () => {
    await withBreakableNetwork(async ({ network, database: { db, schema } }) => {
      network.loseAt = { sql: 'begin', when: 'before' };
      // One more than the pool holds.
      for (let attempt = 0; attempt < 11; attempt += 1) {
        const error = await cleanFailureOf(db.transaction(() => Promise.resolve()));
        expect(error.message).toContain('begin');
        expect(error.outcomeUnknown).toBe(false);
      }
      network.loseAt = undefined;
      await db.transaction((transaction) => transaction.insert(schema.account).values(marked));
      expect(await db.$count(schema.account)).toBe(1);
    });
  });

  it('says that nothing was saved when a migration could not begin', async () => {
    await withBreakableNetwork(async ({ network, connection }) => {
      network.loseAt = { sql: 'begin', when: 'before' };
      const work = connection.exclusively(({ db }) => db.transaction(() => Promise.resolve()));
      expect(await cleanFailureOf(work)).toMatchObject({ query: 'begin', outcomeUnknown: false });
    });
  });

  it('leaves everything as it was when the connection is lost during a migration', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withBreakableNetwork(async ({ connection, database: { db, schema } }) => {
        await db.insert(schema.account).values(marked);
        const versions = await db.select().from(schema.databaseVersion);
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_lost', [
          `UPDATE account SET display_name = 'changed'`,
          'SELECT pg_terminate_backend(pg_backend_pid())',
        ]);
        const backup = (): Promise<void> => Promise.resolve();
        const start = preparePostgres(connection, { ...APP, migrationsFolder, backup });
        expect(await cleanFailureOf(start)).toMatchObject({ code: '57P01', outcomeUnknown: false });
        expect(await db.select().from(schema.databaseVersion)).toEqual(versions);
        expect(await db.select().from(schema.account)).toEqual(
          marked.map((each) => ({ ...each, addressKnownBy: 'nobody' })),
        );
        await preparePostgres(connection, APP);
      });
    });
  });

  it('starts normally after the answer to the commit of a migration was lost', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withBreakableNetwork(async ({ network, connection, database: { db, schema } }) => {
        await db.insert(schema.account).values(marked);
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_once', [
          `UPDATE account SET display_name = display_name || '+'`,
        ]);
        const backup = (): Promise<void> => Promise.resolve();
        const start = (): Promise<unknown> =>
          preparePostgres(connection, { ...APP, migrationsFolder, backup });
        network.loseAt = { sql: 'commit', when: 'after' };
        const error = await cleanFailureOf(start());
        expect(error.message).toContain('may or may not have been saved');
        network.loseAt = undefined;
        await start();
        expect(await db.select().from(schema.account)).toMatchObject([
          { displayName: `${marker}+` },
        ]);
      });
    });
  });

  it('gives a clean error when the connection is lost while a start waits for its turn', async () => {
    await withBreakableNetwork(async ({ network, connection }) => {
      network.loseAt = { sql: 'pg_advisory_lock', when: 'before' };
      const error = await cleanFailureOf(preparePostgres(connection, APP));
      expect(error.message).toContain('pg_advisory_lock');
      network.loseAt = undefined;
      await preparePostgres(connection, APP);
    });
  });

  it('works again when the server comes back after going away', async () => {
    await withBreakableNetwork(async ({ network, port, database: { db, schema } }) => {
      const insert = (): Promise<unknown> =>
        db.transaction((transaction) => transaction.insert(schema.account).values(marked));
      await cleanFailureOf(
        db.transaction(async (transaction) => {
          await transaction.insert(schema.account).values(marked);
          await network.stop();
          await transaction.select().from(schema.account);
        }),
      );
      const whileAway = [db.select().from(schema.account), insert(), insert()];
      for (const error of await Promise.all(whileAway.map(cleanFailureOf))) {
        expect(error).toMatchObject({ code: 'ECONNREFUSED', outcomeUnknown: false });
      }
      await network.start(port);
      expect(await db.$count(schema.account)).toBe(0);
      await insert();
      expect(await db.$count(schema.account)).toBe(1);
    });
  });

  it('fails a query that the server does not answer while connecting, and works again later', async () => {
    await withBreakableNetwork(async ({ network, logger, database: { db, schema } }) => {
      await db.$count(schema.account);
      network.silent = true;
      network.cut();
      await expect.poll(() => logger.entries.length).toBeGreaterThan(0);
      const insert = (): Promise<unknown> =>
        db.transaction((transaction) => transaction.insert(schema.account).values(marked));
      const attempts = [db.insert(schema.account).values(marked), insert()];
      for (const error of await Promise.all(attempts.map(cleanFailureOf))) {
        expect(error.message).toContain('failed (no connection to Postgres within 0.5 seconds)');
        expect(error.outcomeUnknown).toBe(false);
      }
      network.silent = false;
      expect(await db.$count(schema.account)).toBe(0);
      await insert();
      expect(await db.$count(schema.account)).toBe(1);
    }, 500);
  });

  it('fails a query that waits too long for a free connection, and nothing else', async () => {
    await withBreakableNetwork(async ({ database: { db, schema } }) => {
      let finish = (): void => undefined;
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let busy = 0;
      // As many as the pool holds.
      const holders = Array.from({ length: 10 }, () =>
        db.transaction(async (transaction) => {
          await transaction.execute('select 1');
          busy += 1;
          await finished;
          await transaction.execute('select 1');
        }),
      );
      try {
        await expect.poll(() => busy).toBe(10);
        const waiting = [
          db.insert(schema.account).values(marked),
          db.transaction((transaction) => transaction.insert(schema.account).values(marked)),
        ];
        for (const error of await Promise.all(waiting.map(cleanFailureOf))) {
          expect(error.message).toContain(
            'failed (no free connection to Postgres within 0.5 seconds)',
          );
          expect(error.outcomeUnknown).toBe(false);
        }
      } finally {
        finish();
      }
      await Promise.all(holders);
      expect(await db.$count(schema.account)).toBe(0);
    }, 500);
  });

  it(
    'saves nothing of work that stopped waiting while its connection was being made',
    { timeout: 30_000 },
    async () => {
      await withBreakableNetwork(async ({ network, database: { db, schema } }) => {
        const works = [
          () => db.insert(schema.account).values(marked),
          () => db.transaction((transaction) => transaction.insert(schema.account).values(marked)),
        ];
        // More often than there are connections, so that one that does not come back is missed.
        for (let round = 0; round < 6; round += 1) {
          let busy = 0;
          let finish = (): void => undefined;
          const finished = new Promise<void>((resolve) => {
            finish = resolve;
          });
          // As many as the pool holds.
          const holders = Array.from({ length: 10 }, (_, index) =>
            db.transaction(async (transaction) => {
              await transaction.execute('select 1');
              busy += 1;
              if (index >= works.length) await finished;
              else {
                // Then the pool closes this connection, and makes one for the work that waits.
                await new Promise((resolve) => setTimeout(resolve, 300));
                throw new Error('made-up failure');
              }
            }),
          );
          const ends = Promise.allSettled(holders);
          await expect.poll(() => busy).toBe(10);
          let answer = (): void => undefined;
          network.levelAfter = new Promise((resolve) => {
            answer = resolve;
          });
          for (const error of await Promise.all(works.map((work) => cleanFailureOf(work())))) {
            expect(error.message).toContain('failed (no free connection to Postgres within');
            expect(error.outcomeUnknown).toBe(false);
          }
          network.levelAfter = undefined;
          answer();
          finish();
          await ends;
        }
        expect(await db.$count(schema.account)).toBe(0);
      }, 500);
    },
  );

  it('does not cut off a query that takes longer than the limit for connecting', async () => {
    await withBreakableNetwork(async ({ database: { db } }) => {
      const sleep = 'select pg_sleep(1.2)';
      // The first one can use the connection that is open. The others need new ones.
      await Promise.all([
        db.execute(sleep),
        db.execute(sleep),
        db.transaction((transaction) => transaction.execute(sleep)),
      ]);
    }, 500);
  });

  it('does not cut off a migration, or a start that waits for it, after the limit for connecting', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(async (connect) => {
        const { db, schema } = await preparePostgres(connect(), APP);
        const before = await db.$count(schema.databaseVersion);
        await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
        await addMigration(migrationsFolder, '9999_long', ['SELECT pg_sleep(1.2)']);
        const backup = (): Promise<void> => Promise.resolve();
        const start = (): Promise<unknown> =>
          preparePostgres(connect(), { ...APP, migrationsFolder, backup });
        await Promise.all([start(), start()]);
        expect(await db.$count(schema.databaseVersion)).toBe(before + 1);
      }, 500);
    });
  });
});

/** Lost answers and the log are tested without a real server: see `postgres-query-limit.test.ts`. */
describe.skipIf(serverUrl === undefined)('[query-limit] real Postgres server', () => {
  it('ends a change that waits for a lock, so that it is not saved later and holds no connection', async () => {
    await withServerDatabase(
      async (connect, url) => {
        const { db, schema } = await preparePostgres(connect(), APP);
        const other = new pg.Client({ connectionString: url });
        await other.connect();
        try {
          // Without the limit, because saving can take longer than that on a busy machine.
          await drizzle({ client: other })
            .insert(schema.account)
            .values(seedAccounts([alice]));
          await other.query('BEGIN');
          await other.query('SELECT 1 FROM account FOR UPDATE');
          const rename = db.update(schema.account).set({ displayName: 'Changed' });
          await expect(rename).rejects.toMatchObject({ outcomeUnknown: true });
          const inTransaction = db.transaction((own) => own.delete(schema.account));
          await expect(inTransaction).rejects.toMatchObject({ outcomeUnknown: false });
          // While the lock is still held, so without help they would both go on waiting.
          await expect
            .poll(async () => {
              const { rows } = await other.query<{ query: string }>(
                `SELECT query FROM pg_stat_activity
                 WHERE datname = current_database() AND wait_event_type = 'Lock'`,
              );
              return rows;
            })
            .toEqual([]);
          await other.query('COMMIT');
        } finally {
          await other.end();
        }
        expect(await db.select().from(schema.account)).toEqual(
          seedAccounts([alice]).map((each) => ({ ...each, addressKnownBy: 'nobody' })),
        );
      },
      undefined,
      300,
    );
  });

  it('does not cut off a migration, the backup before it, or a start that waits for both', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await withServerDatabase(
        async (connect) => {
          const { db, schema } = await preparePostgres(connect(), APP);
          const before = await db.$count(schema.databaseVersion);
          await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
          await addMigration(migrationsFolder, '9999_long', ['SELECT pg_sleep(1)']);
          const backup = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1000));
          const start = (): Promise<PostgresAppDatabase> =>
            preparePostgres(connect(), { ...APP, migrationsFolder, backup });
          const [one] = await Promise.all([start(), start()]);
          expect(await db.$count(schema.databaseVersion)).toBe(before + 1);
          await expect(one.db.execute('SELECT pg_sleep(1)')).rejects.toThrow('no answer within');
        },
        undefined,
        300,
      );
    });
  });
});

describe.skipIf(serverUrl === undefined)('[postgres-durability] real Postgres server', () => {
  const setting = (value: string): string => `-c synchronous_commit=${value}`;

  it('warns when the setting is off for the database or the connection, whichever counts', async () => {
    await withServerDatabase(async (connect, url) => {
      const warnings = async (options?: string): Promise<string[]> => {
        const address = new URL(url);
        if (options !== undefined) address.searchParams.set('options', options);
        const logger = new RecordingLogger();
        await (await openDatabase({ url: address.href, ...APP, logger })).close();
        expect(logger.contains(address.pathname.slice(1))).toBe(false);
        return logger.entries.map(({ level, message }) => `${level}: ${message}`);
      };
      expect(await warnings()).toEqual([]);
      expect(await warnings(setting('off'))).toEqual([
        expect.stringMatching(/^warn: .*for the connection, in the options of DATABASE_URL/),
      ]);

      await connect().db.execute(
        `ALTER DATABASE ${new URL(url).pathname.slice(1)} SET synchronous_commit = off`,
      );
      expect(await warnings()).toEqual([expect.stringMatching(/^warn: .*for the database\./)]);
      expect(await warnings(setting('on'))).toEqual([]);
    });
  });

  it('starts when Postgres does not answer, and leaves no connection behind', async () => {
    await withServerDatabase(async (_connect, url) => {
      const network = new BreakableNetwork();
      network.withoutAnswer = 'synchronous_commit';
      const address = new URL(url);
      address.host = `127.0.0.1:${String(await network.start())}`;
      const logger = new RecordingLogger();
      const connection = connectPostgres(address.href, logger);
      try {
        const { db } = await preparePostgres(connection, { ...APP, logger, settingLimitMs: 200 });
        await expect.poll(() => network.open).toBe(0);
        await db.execute('SELECT 1');
      } finally {
        await connection.close();
        await network.stop();
      }
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringContaining('could not be read') as string,
          fields: { problemCode: 'DATABASE-03', error: 'no answer in time', limitMs: 200 },
        },
      ]);
    });
  });

  it.each([
    ['', 'the database user'],
    ['IN DATABASE', 'the database user in this database'],
  ])('warns when the setting is off for its user %s', async (scope, place) => {
    await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
      const { rows } = await admin.query<{ name: string }>('SELECT current_database() AS name');
      const database = scope === '' ? '' : (rows[0]?.name ?? '');
      await admin.query(`GRANT CREATE ON SCHEMA public TO ${user};
        ALTER ROLE ${user} ${scope} ${database} SET synchronous_commit = off`);
      const logger = new RecordingLogger();
      await preparePostgres(connectAsUser(), { ...APP, logger });
      expect(logger.entries.map(({ message }) => message)).toEqual([
        expect.stringContaining(`for ${place}.`),
      ]);
      expect(logger.contains(user)).toBe(false);
    });
  });
});

/** What the entry says at each step is tested without a real server: see `start-wait.test.ts`. */
describe.skipIf(serverUrl === undefined)('[logging] [error-codes] a start that has to wait', () => {
  const LONG = 24 * 3_600_000;

  it.each([
    ['the first question', 'pg_backend_pid', 'an answer of Postgres'],
    ['the lock', 'pg_advisory_lock', 'its turn'],
    ['the history', 'to_regclass', 'an answer of Postgres'],
  ])(
    'says so once when the server lets it in and then does not answer %s, and goes on later',
    async (_what, sql, waitsFor) => {
      await withServerDatabase(async (_connect, url) => {
        let answer = (): void => undefined;
        const network = new BreakableNetwork();
        network.late = { sql, until: new Promise<void>((resolve) => (answer = resolve)) };
        const address = new URL(url);
        address.host = `127.0.0.1:${String(await network.start())}`;
        const logger = new RecordingLogger();
        const timers = new FakeTimers();
        const starting = openDatabase({ url: address.href, ...APP, timers, logger });
        try {
          await expect.poll(() => timers.count).toBe(1);
          await network.held();
          await timers.advance(29_999);
          expect(logger.entries).toEqual([]);
          await timers.advance(LONG);
          const entry = {
            level: 'warn',
            message: expect.stringContaining(`It waits for ${waitsFor}`) as string,
            fields: { problemCode: 'START-24' },
          };
          expect(logger.entries).toEqual([entry]);
          answer();
          const database = await starting;
          await database.close();
          expect(logger.entries).toEqual([entry]);
          expect(timers.count).toBe(0);
          for (const secret of [address.pathname.slice(1), address.port, '127.0.0.1']) {
            expect(logger.contains(secret)).toBe(false);
          }
        } finally {
          answer();
          await starting.catch(() => undefined);
          await network.stop();
        }
      });
    },
  );

  it(
    'says that another start is not finished, and goes on when it is',
    { timeout: 30_000 },
    async () => {
      await withServerDatabase(async (connect, url) => {
        let finish = (): void => undefined;
        let other: Promise<void> = Promise.resolve();
        // The other one has its turn before this start begins.
        await new Promise<void>((resolve, reject) => {
          other = connect().exclusively(() => {
            resolve();
            return new Promise<void>((done) => (finish = done));
          });
          other.catch(reject);
        });
        const logger = new RecordingLogger();
        const timers = new FakeTimers();
        const starting = openDatabase({ url, ...APP, timers, logger });
        const { db } = connect();
        const waitingForLock = db
          .select({ pid: sql`pid` })
          .from(sql`pg_locks`)
          // Only of this database: other test files use the same server at the same time.
          .where(
            sql`locktype = 'advisory' and not granted and database =
              (select oid from pg_database where datname = current_database())`,
          );
        try {
          await expect.poll(async () => (await waitingForLock).length, { timeout: 20_000 }).toBe(1);
          await timers.advance(LONG);
        } finally {
          finish();
          await other;
        }
        await (await starting).close();
        expect(logger.entries).toEqual([
          {
            level: 'warn',
            message: expect.stringContaining('It waits for its turn') as string,
            fields: { problemCode: 'START-24' },
          },
        ]);
      });
    },
  );
});

describe.skipIf(serverUrl === undefined)('[database-version] a server with another level', () => {
  const level = sql<string>`current_setting('transaction_isolation')`;
  const process = sql<number>`pg_backend_pid()`;
  const nothing = sql`(select 1) as one`;

  /** What everybody who connects to the new database gets, unless they ask for something else. */
  async function withLevel(
    own: string,
    run: (connect: () => PostgresConnection, url: string) => Promise<void>,
  ): Promise<void> {
    await withServerDatabase(async (connect, url) => {
      await connect().db.execute(
        `ALTER DATABASE ${new URL(url).pathname.slice(1)} SET default_transaction_isolation = '${own}'`,
      );
      const other = new pg.Client({ connectionString: url });
      await other.connect();
      const { rows } = await other.query<object>('SHOW transaction_isolation');
      await other.end();
      expect(rows).toEqual([{ transaction_isolation: own }]);
      await run(connect, url);
    });
  }

  describe.each(['repeatable read', 'serializable'])('%s', (own) => {
    it('makes a change that had to wait for another one of the same row', async () => {
      await withLevel(own, async (connect) => {
        const one = await preparePostgres(connect(), APP);
        const two = await preparePostgres(connect(), APP);
        await seedPeople(one);
        const jobs = createJobRepository(two);
        const start = { id: asJobId('job-ann'), mark: 'mark' };
        await jobs.add(waitingJob(start.id, ann));
        await jobs.claimNext(claimAs(start.mark));
        let stopped: Promise<boolean> | undefined;
        await one.db.transaction(async (transaction) => {
          await createJobRepository({ ...one, db: transaction }).beat(start);
          stopped = jobs.finish(start, { state: 'done', exitCode: 0, finishedAt: START });
          const first = stopped.then(() => 'answered');
          expect(
            await Promise.race([
              first,
              new Promise((resolve) => setTimeout(resolve, 200, 'waits')),
            ]),
          ).toBe('waits');
        });
        expect(await stopped).toBe(true);
      });
    });

    it('makes many changes of one row that come at the same moment', async () => {
      await withLevel(own, async (connect) => {
        const one = await preparePostgres(connect(), APP);
        const two = await preparePostgres(connect(), APP);
        await seedPeople(one);
        const [first, second] = [createJobRepository(one), createJobRepository(two)];
        for (let round = 0; round < 20; round += 1) {
          const start = { id: asJobId(`job-${String(round)}`), mark: 'mark' };
          await first.add(waitingJob(start.id, ann));
          await first.claimNext(claimAs(start.mark));
          const beats = [first, second, first, second].map((jobs) => jobs.beat(start));
          expect(await Promise.all(beats)).toEqual([true, true, true, true]);
          expect(await first.listRunning()).toEqual([{ ...start, beat: 4 }]);
          const end = { state: 'done', exitCode: 0, finishedAt: START } as const;
          const [, , stopped] = await Promise.all([
            first.beat(start),
            second.beat(start),
            first.finish(start, end),
          ]);
          expect(stopped).toBe(true);
        }
      });
    });

    it('is not used on any connection of the app, also not on one that is made later', async () => {
      await withLevel(own, async (connect) => {
        const { db, exclusively } = connect();
        // As many as the pool holds.
        const all = await Promise.all(
          Array.from({ length: 10 }, async () => {
            await db.execute('select pg_sleep(0.3)');
            return db.transaction(async (transaction) => {
              await transaction.execute('select pg_sleep(0.3)');
              return transaction.select({ level, process }).from(nothing);
            });
          }),
        );
        expect(new Set(all.flat().map((each) => each.process)).size).toBe(10);
        expect(new Set(all.flat().map((each) => each.level))).toEqual(new Set(['read committed']));

        // Each of them ends its own connection, so none is left.
        const ends = all.map(() => db.execute('select pg_terminate_backend(pg_backend_pid())'));
        const ended = await Promise.allSettled(ends);
        expect(new Set(ended.map(({ status }) => status))).toEqual(new Set(['rejected']));
        const [later] = await db.select({ level, process }).from(nothing);
        expect(later?.level).toBe('read committed');
        expect(all.flat().map((each) => each.process)).not.toContain(later?.process);

        const atStart = await exclusively(({ db: session }) =>
          session.select({ level }).from(nothing),
        );
        expect(atStart).toEqual([{ level: 'read committed' }]);
      });
    });

    it('is not used either when the address of the database asks for it', async () => {
      await withServerDatabase(async (_connect, url) => {
        const address = new URL(url);
        const words = own.replace(' ', '\\ ');
        address.searchParams.set(
          'options',
          `-c default_transaction_isolation=${words} -c lock_timeout=12s`,
        );
        const { db, close } = connectPostgres(address.href, new RecordingLogger());
        try {
          const other = sql<string>`current_setting('lock_timeout')`;
          expect(await db.select({ level, other }).from(nothing)).toEqual([
            { level: 'read committed', other: '12s' },
          ]);
        } finally {
          await close();
        }
      });
    });
  });

  it('leaves a transaction the level that it asks for, and only that one', async () => {
    await withLevel('repeatable read', async (connect) => {
      const { db } = connect();
      const seen = (within: Pick<typeof db, 'select'>): Promise<unknown> =>
        within.select({ level, process }).from(nothing);
      const [first] = await db.select({ level, process }).from(nothing);
      for (const isolationLevel of ['serializable', 'repeatable read', 'read committed'] as const) {
        expect(await db.transaction(seen, { isolationLevel })).toEqual([
          { level: isolationLevel, process: first?.process },
        ]);
        expect(await seen(db)).toEqual([{ level: 'read committed', process: first?.process }]);
      }
    });
  });
});

describe.skipIf(serverUrl === undefined)(
  '[migrations] a server with only a few places for the app',
  () => {
    /** The parts of a start that make connections. The last one closes what is left of them. */
    async function start(connection: PostgresConnection): Promise<void> {
      await connection.checkSessions(() => undefined);
      await connection.exclusively(() => Promise.resolve());
    }

    it.each([1, 2, 3])('is enough for a start with %i', async (places) => {
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(`ALTER ROLE ${user} CONNECTION LIMIT ${String(places)}`);
        await start(connectAsUser());
      });
    });

    it('is enough for several starts at once, which take them from each other', async () => {
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(`ALTER ROLE ${user} CONNECTION LIMIT 2`);
        const starts = Array.from({ length: 6 }, () => start(connectAsUser()));
        await expect(Promise.all(starts)).resolves.toBeDefined();
      });
    });

    it('stops a start when no place comes free', async () => {
      await withOrdinaryUser(async ({ admin, connectAsUser, user }) => {
        await admin.query(`ALTER ROLE ${user} CONNECTION LIMIT 0`);
        await expect(start(connectAsUser(undefined, 600))).rejects.toMatchObject({
          problemCode: 'START-09',
          message: expect.stringContaining(
            'has no free place for another connection (53300)',
          ) as string,
          origin: { error: 'DatabaseError', code: '53300' },
        });
      });
    });
  },
);

describe.skipIf(serverUrl === undefined)(
  '[migrations] poolers with sessions on a real server',
  () => {
    /** Also gives a way to count what is left in the database: the tables of the app, and locks. */
    async function withSharedServer(
      options: PoolerOptions,
      poolers: number,
      sessionsOfEach: number,
      run: (url: string, left: () => Promise<unknown>) => Promise<void>,
    ): Promise<void> {
      await withServerDatabase(async (_connect, direct) => {
        const watcher = new pg.Client({ connectionString: direct });
        await watcher.connect();
        const left = async (): Promise<unknown> =>
          (
            await watcher.query(`SELECT
            (SELECT count(*)::int FROM pg_locks WHERE locktype = 'advisory' AND database =
              (SELECT oid FROM pg_database WHERE datname = current_database())) AS locks,
            (SELECT count(*)::int FROM pg_tables WHERE tablename = 'account') AS tables`)
          ).rows[0];
        try {
          await withServerSessions(direct, poolers * sessionsOfEach, (sessions) =>
            withPoolers(
              Array.from({ length: poolers }, (_, index) =>
                sessions.slice(index * sessionsOfEach, (index + 1) * sessionsOfEach),
              ),
              options,
              (url) => run(url, left),
            ),
          );
        } finally {
          await watcher.end();
        }
      });
    }

    describe.each(['last used', 'in turn'] as const)('that give out the one %s', (next) => {
      it.each([
        [1, 4],
        [2, 2],
        [3, 2],
      ])(
        'are fine when each connection keeps its session (%i with %i sessions)',
        async (poolers, count) => {
          const options = { mode: 'session', next } as const;
          await withSharedServer(options, poolers, count, async (url, left) => {
            const logger = new RecordingLogger();
            for (const _start of ['first', 'second', 'third']) {
              await (await openDatabase({ url, ...APP, logger })).close();
            }
            expect(logger.entries).toEqual([]);
            await vi.waitFor(async () => {
              expect(await left()).toEqual({ locks: 0, tables: 1 });
            });
          });
        },
      );

      it.each([
        [1, 2],
        [1, 3],
        [2, 1],
        [2, 2],
        [3, 1],
        [3, 2],
      ])(
        'stop each start when a connection has it only for a transaction (%i with %i sessions)',
        async (poolers, count) => {
          const options = { mode: 'transaction', next } as const;
          await withSharedServer(options, poolers, count, async (url, left) => {
            const start = (): Promise<unknown> =>
              openDatabase({ url, ...APP, logger: new RecordingLogger() });
            const refusal = ownWords('START-21', 'Set pool_mode = session');
            await expect(start()).rejects.toMatchObject(refusal);
            // Several at once take sessions from each other.
            for (const outcome of await Promise.allSettled([start(), start(), start()])) {
              expect(outcome).toMatchObject({ status: 'rejected', reason: refusal });
            }
            expect(await left()).toEqual({ locks: 0, tables: 0 });
          });
        },
      );
    });
  },
);
