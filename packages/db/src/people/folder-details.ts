import type { FolderDetails, PersonId } from '@unlisted/core';
import { eq, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

export class SqliteFolderDetails implements FolderDetails {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  async versionIn(personId: PersonId): Promise<number | undefined> {
    const { person } = sqliteSchema;
    const rows = await this.db
      .select({ version: sql<unknown>`${person.folderProfileVersion}` })
      .from(person)
      .where(eq(person.id, personId));
    return versionOf(rows[0]);
  }

  async noteVersion(personId: PersonId, version: number | undefined): Promise<void> {
    const { person } = sqliteSchema;
    await this.db
      .update(person)
      .set({ folderProfileVersion: version ?? null })
      .where(eq(person.id, personId));
  }
}

export class PostgresFolderDetails implements FolderDetails {
  constructor(private readonly db: PostgresDatabase) {}

  async versionIn(personId: PersonId): Promise<number | undefined> {
    const { person } = postgresSchema;
    const rows = await this.db
      .select({ version: person.folderProfileVersion })
      .from(person)
      .where(eq(person.id, personId));
    return versionOf(rows[0]);
  }

  async noteVersion(personId: PersonId, version: number | undefined): Promise<void> {
    const { person } = postgresSchema;
    await this.db
      .update(person)
      .set({ folderProfileVersion: version ?? null })
      .where(eq(person.id, personId));
  }
}

/** Damage says as much as nothing: the details are then written once more. */
const versionOf = (row: { readonly version: unknown } | undefined): number | undefined =>
  Number.isInteger(row?.version) && (row?.version as number) >= 0
    ? (row?.version as number)
    : undefined;
