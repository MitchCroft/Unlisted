import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { AccountId, PersonId } from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { openDatabase, type SqliteAppDatabase } from './open-database.js';
import { preparePostgres, type PostgresAppDatabase, type PostgresConnection } from './postgres.js';
import * as postgresSchema from './schema/postgres.js';

/** Helpers shared by this package's tests. All data is synthetic. */

export const START = new Date('2026-12-29T00:00:00Z');

/** An in-memory SQLite database, opened the way the app opens one. */
export async function openTestSqlite(): Promise<SqliteAppDatabase> {
  const database = await openDatabase({
    url: 'sqlite::memory:',
    clock: new FakeClock(START),
    logger: new RecordingLogger(),
  });
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  return database;
}

/** Real Postgres compiled to WebAssembly, in memory, so tests need no server. */
export function connectPglite(client: PGlite): PostgresConnection {
  const db = drizzle(client, { schema: postgresSchema });
  return {
    db,
    applyMigrations: (migrationsFolder) => migrate(db, { migrationsFolder }),
    close: () => client.close(),
  };
}

export function openTestPostgres(): Promise<PostgresAppDatabase> {
  return preparePostgres(connectPglite(new PGlite()));
}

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
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-db-'));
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
