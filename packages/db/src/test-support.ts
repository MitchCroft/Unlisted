import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { AccountId, PersonId, ProblemCode } from '@unlisted/core';
import { FakeClock, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, expect } from 'vitest';
import type { Dialect } from './migrations.js';
import { openDatabase, type SqliteAppDatabase } from './open-database.js';
import type { PostgresConnection } from './postgres.js';
import * as postgresSchema from './schema/postgres.js';

/** Helpers shared by this package's tests. All data is synthetic. */

export const START = new Date('2026-12-29T00:00:00Z');

/** What the app supplies when it opens a database, besides the database itself. */
export const APP = {
  clock: new FakeClock(START),
  timers: new FakeTimers(),
  appVersion: '0.0.0-test',
};

/**
 * What an error looks like whose message is the app's own. The log shows the message of no other error,
 * so one that an operator has to read needs a code. See `docs/design.md`, Failures in the log.
 */
export const ownWords = (problemCode: ProblemCode, words: string): object => ({
  problemCode,
  message: expect.stringContaining(words) as string,
});

/** An in-memory SQLite database, opened the way the app opens one. */
export async function openTestSqlite(): Promise<SqliteAppDatabase> {
  const database = await openDatabase({
    url: 'sqlite::memory:',
    ...APP,
    logger: new RecordingLogger(),
  });
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  return database;
}

/**
 * Real Postgres compiled to WebAssembly, in memory, so tests need no server. It has one session, so
 * a Postgres lock could never make anything wait; a queue stands in for it. The real lock is tested
 * against a real server in `postgres-server.test.ts`.
 */
export function connectPglite(client: PGlite): PostgresConnection {
  const db = drizzle(client, { schema: postgresSchema });
  let last: Promise<unknown> = Promise.resolve();
  return {
    db,
    // There is nothing to share, and nobody has to sign in.
    checkSessions: (signedIn) => {
      signedIn();
      return Promise.resolve();
    },
    exclusively: (work) => {
      const run = (): ReturnType<typeof work> => work({ db });
      const result = last.then(run, run);
      last = result;
      return result;
    },
    // The instance is shared by the tests of a file, which stops it when they are done.
    close: () => Promise.resolve(),
  };
}

/**
 * Booting PGlite compiles Postgres and creates a database cluster. That is seconds of pure CPU, and
 * several times more while other test files compete for the same cores. So a file boots it once, in a
 * hook with a limit of its own, and the tests keep the ordinary limit for what they check.
 */
const POSTGRES_BOOT_TIMEOUT_MS = 60_000;

/**
 * For a test or a hook that makes, upgrades or removes several databases, one after the other. Each takes a
 * moment, and several times more on a busy machine, so together they come near the usual limit.
 */
export const SEVERAL_DATABASES = { timeout: 60_000 };

/**
 * Boots one Postgres for the calling test file. The result gives a test that Postgres, emptied, so
 * nothing carries over from the test before. Call it at the top level of the file.
 */
export function sharedPostgres(): () => Promise<PGlite> {
  let client: PGlite | undefined;
  beforeAll(async () => {
    client = await PGlite.create();
  }, POSTGRES_BOOT_TIMEOUT_MS);
  afterAll(async () => {
    await client?.close();
  });
  return async () => {
    if (client === undefined) throw new Error('Postgres has not been started');
    await client.exec(`
      DROP SCHEMA IF EXISTS drizzle CASCADE;
      DROP SCHEMA public CASCADE;
      CREATE SCHEMA public;
    `);
    // Settings and locks belong to the session, which the tests share. This cannot run together with
    // other statements.
    await client.exec('DISCARD ALL');
    return client;
  };
}

/** Everything a failed or refused start on Postgres must leave alone. */
export async function wholeDatabase(client: {
  readonly query: (statement: string) => Promise<{ rows: unknown[] }>;
}): Promise<unknown[]> {
  const ownSchemas = `nspname <> 'information_schema' AND nspname NOT LIKE 'pg\\_%'`;
  const queries = [
    `SELECT nspname FROM pg_namespace WHERE ${ownSchemas} ORDER BY 1`,
    `SELECT nspname, relname, relkind::text, attname, format_type(atttypid, atttypmod) AS type
      FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
      LEFT JOIN pg_attribute ON attrelid = pg_class.oid
      WHERE ${ownSchemas} ORDER BY 1, 2, attnum`,
    `SELECT nspname, relname, query_to_xml(format('SELECT * FROM %I.%I', nspname, relname), true, false, '')::text
      FROM pg_class JOIN pg_namespace ON pg_namespace.oid = relnamespace
      WHERE relkind = 'r' AND ${ownSchemas} ORDER BY 1, 2`,
  ];
  const results: unknown[] = [];
  for (const query of queries) results.push((await client.query(query)).rows);
  return results;
}

const HISTORY_IN_USE =
  'The name drizzle.__drizzle_migrations is already used by something else in this database';
const VERSION_IN_USE = 'The name database_version is already used by something else';
const UNUSABLE_HISTORY = 'which holds the migration history, cannot be used';
const MISMATCH = 'version number does not match its migration history';
const OTHER_VERSION = '(version text); INSERT INTO database_version VALUES';
const inDrizzle = (statements: string): string => `
  CREATE SCHEMA drizzle;
  CREATE TABLE drizzle.other (hash text, created_at bigint);
  ${statements}
`;

/** The advice when another program may have made something, whose data a restore would undo. */
export const OWN_DATABASE_ADVICE =
  'Use a database of its own for Unlisted, or restore a backup if no other program uses this one';

/** What another program may have made in Postgres, how it is made, and the message of a start. */
export const POSTGRES_NAMES_IN_USE: readonly (readonly [string, string, string])[] = [
  [
    'an index has the name of the history',
    inDrizzle('CREATE INDEX __drizzle_migrations ON drizzle.other (hash)'),
    HISTORY_IN_USE,
  ],
  [
    'a sequence has the name of the history',
    inDrizzle('CREATE SEQUENCE drizzle.__drizzle_migrations'),
    HISTORY_IN_USE,
  ],
  [
    'a type has the name of the history',
    inDrizzle(`CREATE TYPE drizzle.__drizzle_migrations AS ENUM ('one')`),
    HISTORY_IN_USE,
  ],
  [
    'a view that takes no new rows has the name of the history',
    inDrizzle(
      'CREATE VIEW drizzle.__drizzle_migrations AS SELECT DISTINCT hash, created_at FROM drizzle.other',
    ),
    HISTORY_IN_USE,
  ],
  [
    'the history has no hash',
    inDrizzle('CREATE TABLE drizzle.__drizzle_migrations (id integer, created_at bigint)'),
    `${UNUSABLE_HISTORY} (hash is missing)`,
  ],
  [
    'the history has other columns',
    inDrizzle('CREATE TABLE drizzle.__drizzle_migrations (label text)'),
    `${UNUSABLE_HISTORY} (hash is missing, created_at is missing)`,
  ],
  [
    'the history is of another program that uses Drizzle',
    inDrizzle(`
      CREATE TABLE drizzle.__drizzle_migrations (id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint);
      INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ('marker-5f1c', 1), ('marker-6a2d', 2);
    `),
    'The migration history in this database does not begin with the first step of Unlisted',
  ],
  [
    'a view that takes no new rows has the name of the version table',
    `CREATE VIEW database_version AS
      SELECT 1 AS version, NULL::text AS app_version, NULL::timestamptz(3) AS applied_at`,
    VERSION_IN_USE,
  ],
  [
    'a type has the name of the version table',
    `CREATE TYPE database_version AS ENUM ('one')`,
    VERSION_IN_USE,
  ],
  [
    'the version is text that starts with digits',
    `CREATE TABLE database_version ${OTHER_VERSION} ('61400000000 marker')`,
    `${MISMATCH} (versions recorded: not a whole number;`,
  ],
  [
    'the version is text that is only digits',
    `CREATE TABLE database_version ${OTHER_VERSION} ('61400000000')`,
    `${MISMATCH} (versions recorded: not a whole number;`,
  ],
  [
    'the version is of a type that has no order',
    `CREATE TABLE database_version (version json);
      INSERT INTO database_version VALUES ('"marker"'), ('{"marker":1}')`,
    `${MISMATCH} (versions recorded: not a whole number, not a whole number;`,
  ],
];

/** What another program may have made with the name of one of the app's other tables or indexes. */
export const TABLE_NAMES_IN_USE: readonly (readonly [string, string, string])[] = [
  [
    'a table',
    `CREATE TABLE account (label text); INSERT INTO account VALUES ('marker-5f1c')`,
    'account',
  ],
  ['a view', 'CREATE VIEW job AS SELECT 1 AS label', 'job'],
  ['an index', 'CREATE TABLE other (label text); CREATE INDEX person ON other (label)', 'person'],
  [
    'each of two tables',
    'CREATE TABLE event (label text); CREATE TABLE account (label text)',
    'account, event',
  ],
  [
    'an index of another table',
    'CREATE TABLE other (label text); CREATE INDEX account_email_idx ON other (label)',
    'account_email_idx',
  ],
];

export function seedAccounts(ids: readonly AccountId[]): {
  id: AccountId;
  displayName: string;
  email: string;
  role: 'user';
  status: string;
  createdAt: Date;
  updatedAt: Date;
}[] {
  return ids.map((id) => ({
    id,
    displayName: id,
    email: `${id}@example.org`,
    role: 'user',
    status: 'active',
    createdAt: START,
    updatedAt: START,
  }));
}

/** The same for a database of an older version, with only the columns that it has had from the first one on. */
export const seedOldAccounts = (ids: readonly AccountId[], dialect: Dialect): SQL =>
  sql.join(
    [
      sql`insert into account (id, display_name, email, role, status, created_at, updated_at) values`,
      sql.join(
        seedAccounts(ids).map(({ id, displayName, email, role, status }) => {
          const at = dialect === 'sqlite' ? START.getTime() : START.toISOString();
          return sql`(${id}, ${displayName}, ${email}, ${role}, ${status}, ${at}, ${at})`;
        }),
        sql`, `,
      ),
    ],
    sql` `,
  );

/** The same for people, with the columns of `seedPerson` only. */
export const seedOldPeople = (people: readonly ReturnType<typeof seedPerson>[]): SQL =>
  sql.join(
    [
      sql`insert into person (id, owner_account_id, display_name, review_mode, status) values`,
      sql.join(
        people.map(
          ({ id, ownerAccountId, displayName, reviewMode, status }) =>
            sql`(${id}, ${ownerAccountId}, ${displayName}, ${reviewMode}, ${status})`,
        ),
        sql`, `,
      ),
    ],
    sql` `,
  );

export function seedPerson(
  id: PersonId,
  ownerAccountId: AccountId,
): {
  id: PersonId;
  ownerAccountId: AccountId;
  displayName: string;
  reviewMode: string;
  status: string;
} {
  return { id, ownerAccountId, displayName: id, reviewMode: 'every_batch', status: 'active' };
}

export async function withTempFolder(run: (folder: string) => Promise<void>): Promise<void> {
  const folder = await realpath(await mkdtemp(join(tmpdir(), 'unlisted-db-')));
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

interface Journal {
  entries: { idx: number; version: string; when: number; tag: string; breakpoints: boolean }[];
}

export async function readJournal(migrationsFolder: string): Promise<Journal> {
  const text = await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8');
  return JSON.parse(text) as Journal;
}

/** Adds a later migration to a copy of the migrations folder, as a future release would. */
export async function addMigration(
  migrationsFolder: string,
  tag: string,
  statements: readonly string[],
): Promise<void> {
  const journal = await readJournal(migrationsFolder);
  const last = journal.entries.at(-1);
  journal.entries.push({
    idx: journal.entries.length,
    version: last?.version ?? '6',
    when: (last?.when ?? 0) + 1000,
    tag,
    breakpoints: true,
  });
  await writeFile(
    join(migrationsFolder, `${tag}.sql`),
    statements.join('\n--> statement-breakpoint\n'),
  );
  await writeFile(join(migrationsFolder, 'meta', '_journal.json'), JSON.stringify(journal));
}

/** Turns a copy of the migrations folder into the one an older version of the app shipped. */
export async function keepFirstMigrations(migrationsFolder: string, count: number): Promise<void> {
  const journal = await readJournal(migrationsFolder);
  journal.entries.splice(count);
  await writeFile(join(migrationsFolder, 'meta', '_journal.json'), JSON.stringify(journal));
}
