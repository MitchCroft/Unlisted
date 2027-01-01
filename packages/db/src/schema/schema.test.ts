import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { asAccountId, asPersonId, asRequestRef } from '@unlisted/core';
import { Table, eq, getTableColumns, is, type Column } from 'drizzle-orm';
import { getTableConfig as postgresConfig, PgTable } from 'drizzle-orm/pg-core';
import { getTableConfig as sqliteConfig, SQLiteTable } from 'drizzle-orm/sqlite-core';
import {
  generateDrizzleJson,
  generateMigration,
  generateSQLiteDrizzleJson,
  generateSQLiteMigration,
} from 'drizzle-kit/api';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import { preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import {
  APP,
  START,
  connectPglite,
  openTestSqlite,
  readJournal,
  seedAccounts,
  seedPerson,
  sharedPostgres,
} from '../test-support.js';
import * as postgresSchema from './postgres.js';
import * as sqliteSchema from './sqlite.js';

const ENTITIES = [
  'account',
  'allowed_mail_server',
  'audit_event',
  'auth_provider',
  'consent',
  'consent_taken_back',
  'event',
  'identity',
  'job',
  'letter',
  'local_login',
  'mailbox_look',
  'mail_connection',
  'notification',
  'notification_channel',
  'pasted_reply',
  'person',
  'person_access',
  'person_permission',
  'read_model',
  'reply',
  'request_view',
  'seen_mail',
  'sending',
  'sending_letter',
  'session',
  'untold_news',
  'waiting_form',
];

interface TableShape {
  readonly columns: Record<string, { type: string; notNull: boolean; default: unknown }>;
  readonly foreignKeys: string[];
  readonly indexes: string[];
  readonly checks: string[];
  readonly primaryKeys: string[];
}

function shape(table: unknown): [string, TableShape] {
  if (!is(table, Table)) throw new Error('the schema modules may export only tables');
  const config = is(table, SQLiteTable)
    ? sqliteConfig(table)
    : is(table, PgTable)
      ? postgresConfig(table)
      : undefined;
  if (config === undefined) throw new Error('unknown kind of table');
  const columns: TableShape['columns'] = {};
  for (const [key, column] of Object.entries<Column>(getTableColumns(table))) {
    columns[`${key}/${column.name}`] = {
      type: column.dataType,
      notNull: column.notNull,
      default: column.default,
    };
  }
  return [
    config.name,
    {
      columns,
      foreignKeys: config.foreignKeys
        .map((key) => `${key.getName()} on delete ${key.onDelete ?? 'no action'}`)
        .sort(),
      indexes: config.indexes
        .map(({ config: index }) => `${index.name ?? ''} unique=${String(index.unique)}`)
        .sort(),
      checks: config.checks.map((check) => check.name).sort(),
      primaryKeys: config.primaryKeys.map((key) => key.getName()),
    },
  ];
}

const shapes = (schema: object): Record<string, TableShape> =>
  Object.fromEntries(Object.values(schema).map(shape));

/** drizzle-kit does not ship usable types for its snapshots, so only the part used here is typed. */
async function latestSnapshot(dialect: Dialect): Promise<{ readonly id: string }> {
  const folder = migrationsFolderFor(dialect);
  const last = (await readJournal(folder)).entries.at(-1);
  const file = `${String(last?.idx).padStart(4, '0')}_snapshot.json`;
  return JSON.parse(await readFile(join(folder, 'meta', file), 'utf8')) as { id: string };
}

describe('[data-model] schema', () => {
  it('has a table for every entity in the design, and one for the database version', () => {
    expect(Object.keys(shapes(sqliteSchema)).sort()).toEqual(
      [...ENTITIES, 'database_version'].sort(),
    );
  });

  it('is the same in SQLite and Postgres', () => {
    expect(shapes(postgresSchema)).toEqual(shapes(sqliteSchema));
  });
});

describe('[migrations] migration files', () => {
  it('build exactly the SQLite schema (run `npm run generate` if this fails)', async () => {
    const previous = await latestSnapshot('sqlite');
    const current: unknown = await generateSQLiteDrizzleJson(sqliteSchema, previous.id);
    expect(await generateSQLiteMigration(previous, current)).toEqual([]);
  });

  it('build exactly the Postgres schema (run `npm run generate` if this fails)', async () => {
    const previous = await latestSnapshot('postgres');
    const current: unknown = generateDrizzleJson(postgresSchema, previous.id);
    expect(await generateMigration(previous, current)).toEqual([]);
  });

  it.each(['sqlite', 'postgres'] as const)(
    'are in time order for %s, because the next start would refuse an out-of-order one',
    async (dialect) => {
      const times = (await readJournal(migrationsFolderFor(dialect))).entries.map((e) => e.when);
      expect(times).toEqual([...new Set(times)].sort((a, b) => a - b));
    },
  );

  // The first migration made its tables in `public`. An upgrade makes new ones in the first schema of the
  // search path of the database, which can be another one, and a wrong name there stops the upgrade.
  it('name the schema "public" only for tables of the first one, as drizzle-kit does not', async () => {
    const folder = migrationsFolderFor('postgres');
    const files = (await readdir(folder)).filter((name) => name.endsWith('.sql')).sort();
    const [first = '', ...later] = await Promise.all(
      files.map((name) => readFile(join(folder, name), 'utf8')),
    );
    const made = new Set([...first.matchAll(/CREATE TABLE "(\w+)"/g)].map(([, table]) => table));
    expect(made).toContain('person');
    const named = later.flatMap((text) =>
      [...text.matchAll(/"public"\."(\w+)"/g)].map(([, table]) => table),
    );
    expect(named).toContain('person');
    expect(named.filter((table) => !made.has(table))).toEqual([]);
  });
});

const alice = asAccountId('account-alice');
const bob = asAccountId('account-bob');
const personId = asPersonId('person-1');

const emptyPostgres = sharedPostgres();
const openTestPostgres = async (): Promise<PostgresAppDatabase> =>
  preparePostgres(connectPglite(await emptyPostgres()), APP);

/** The same rules are checked on both databases, because each enforces them itself. */
describe.each([
  ['SQLite', openTestSqlite],
  // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
  ['Postgres', openTestPostgres as unknown as typeof openTestSqlite],
])('[data-model] rules enforced by %s', (_name, open) => {
  async function seeded(): ReturnType<typeof openTestSqlite> {
    const database = await open();
    const { db, schema } = database;
    await db.insert(schema.account).values(seedAccounts([alice, bob]));
    await db.insert(schema.person).values(seedPerson(personId, alice));
    await db.insert(schema.personAccess).values({ personId, accountId: bob, rights: 'view' });
    return database;
  }

  it('deleting a person deletes its rows and keeps the audit trail', async () => {
    const { db, schema, close } = await seeded();
    await db.insert(schema.job).values({
      id: 'job-1',
      personId,
      kind: 'prepare',
      state: 'queued',
      requestedBy: bob,
      createdAt: START,
    });
    await db
      .insert(schema.mailConnection)
      .values({ id: 'mail-1', personId, kind: 'smtp', settings: {} });
    await db.insert(schema.event).values({
      id: 'event-1',
      personId,
      kind: 'batch_sent',
      severity: 'info',
      payload: { firstLetters: [asRequestRef('req-00000001')] },
      occurredAt: START,
    });
    await db.insert(schema.notification).values({ accountId: alice, eventId: 'event-1' });
    await db
      .insert(schema.requestView)
      .values({ personId, requestRef: 'req-1', brokerName: 'Synthetic Broker', state: 'sent' });
    await db.insert(schema.letter).values({
      personId,
      status: 'sent',
      number: 1,
      requestRef: 'req-1',
      kind: 'first-letter',
      brokerName: 'Synthetic Broker',
      text: 'Synthetic letter',
    });
    await db.insert(schema.readModel).values({ personId, version: 1 });
    await db.insert(schema.reply).values({
      id: 'reply-1',
      personId,
      requestRef: 'req-1',
      receivedAt: START,
      storedAt: START,
      class: 'done',
      sender: 'broker@example.org',
      subject: 'Synthetic',
      text: 'Synthetic reply',
    });
    await db.insert(schema.seenMail).values({ personId, mail: 'synthetic' });
    await db.insert(schema.auditEvent).values({
      id: 'audit-1',
      personId,
      accountId: alice,
      action: 'person_deleted',
      details: { confirmed: true },
      occurredAt: START,
    });

    await db.delete(schema.person);

    for (const table of [
      schema.personAccess,
      schema.job,
      schema.mailConnection,
      schema.event,
      schema.notification,
      schema.requestView,
      schema.letter,
      schema.readModel,
      schema.reply,
      schema.seenMail,
    ]) {
      expect(await db.select().from(table)).toEqual([]);
    }
    expect(await db.select().from(schema.auditEvent)).toEqual([
      {
        id: 'audit-1',
        personId,
        accountId: alice,
        action: 'person_deleted',
        details: { confirmed: true },
        occurredAt: START,
      },
    ]);
    await close();
  });

  it('an account that still owns a person cannot be deleted, but a delegate can', async () => {
    const { db, schema, accessRepository, close } = await seeded();
    await expect(
      (async () => {
        await db.delete(schema.account);
      })(),
    ).rejects.toThrow();
    expect(await accessRepository.findOwner(personId)).toBe(alice);

    await db.delete(schema.account).where(eq(schema.account.id, bob));
    expect(await accessRepository.findOwner(personId)).toBe(alice);
    expect(await accessRepository.findGrant(personId, bob)).toBeUndefined();
    await close();
  });

  it('an issuer and subject belong to one identity only', async () => {
    const { db, schema, close } = await seeded();
    await db.insert(schema.authProvider).values({
      id: 'provider-1',
      kind: 'oidc',
      config: {},
      enabled: true,
      allowedEmailDomains: ['example.org'],
      groupRules: {},
    });
    const identity = {
      providerId: 'provider-1',
      issuer: 'https://id.example.org',
      subject: 'subject-1',
      emailAtLogin: 'login@example.org',
      emailVerified: true,
    };
    await db.insert(schema.identity).values({ ...identity, id: 'identity-1', accountId: alice });
    await expect(
      (async () => {
        await db.insert(schema.identity).values({ ...identity, id: 'identity-2', accountId: bob });
      })(),
    ).rejects.toThrow();
    await close();
  });

  it('refuses a right that is neither view nor manage', async () => {
    const { db, schema, close } = await seeded();
    await expect(
      (async () => {
        await db
          .insert(schema.personAccess)
          .values({ personId, accountId: alice, rights: 'owner' as 'manage' });
      })(),
    ).rejects.toThrow();
    await close();
  });
});
