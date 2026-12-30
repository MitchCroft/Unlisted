import type { Clock, FolderStatus, KnownPeople, PersonId } from '@unlisted/core';
import { eq, isNotNull, sql } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { PostgresDatabase } from '../postgres.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

export class SqliteKnownPeople implements KnownPeople {
  constructor(
    private readonly db: BetterSQLite3Database<typeof sqliteSchema>,
    private readonly clock: Clock,
  ) {}

  async folderStatus(personId: PersonId): Promise<FolderStatus> {
    const { person } = sqliteSchema;
    const rows = await this.db
      .select({ madeAt: sql<unknown>`${person.folderMadeAt}` })
      .from(person)
      .where(eq(person.id, personId));
    return statusOf(rows[0]);
  }

  async recordFolder(personId: PersonId): Promise<void> {
    const { person } = sqliteSchema;
    const rows = await this.db
      .update(person)
      .set({ folderMadeAt: firstTime(sql.param(this.clock.now(), person.folderMadeAt)) })
      .where(eq(person.id, personId))
      .returning({ id: person.id });
    if (rows.length === 0) throw new Error('No such person');
  }

  async hasAnyFolder(): Promise<boolean> {
    const { person } = sqliteSchema;
    const made = isNotNull(person.folderMadeAt);
    // Reads nothing of the person, so that no damage gets in the way.
    const rows = await this.db
      .select({ made: sql`1` })
      .from(person)
      .where(made)
      .limit(1);
    return rows.length > 0;
  }
}

export class PostgresKnownPeople implements KnownPeople {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  async folderStatus(personId: PersonId): Promise<FolderStatus> {
    const { person } = postgresSchema;
    const rows = await this.db
      .select({ madeAt: sql<unknown>`${person.folderMadeAt}` })
      .from(person)
      .where(eq(person.id, personId));
    return statusOf(rows[0]);
  }

  async recordFolder(personId: PersonId): Promise<void> {
    const { person } = postgresSchema;
    const rows = await this.db
      .update(person)
      .set({ folderMadeAt: firstTime(sql.param(this.clock.now(), person.folderMadeAt)) })
      .where(eq(person.id, personId))
      .returning({ id: person.id });
    if (rows.length === 0) throw new Error('No such person');
  }

  async hasAnyFolder(): Promise<boolean> {
    const { person } = postgresSchema;
    const made = isNotNull(person.folderMadeAt);
    const rows = await this.db.select({ id: person.id }).from(person).where(made).limit(1);
    return rows.length > 0;
  }
}

/** Recording a folder again keeps the time of the first one. */
const firstTime = (now: ReturnType<typeof sql.param>) =>
  sql<Date>`coalesce(folder_made_at, ${now})`;

/** Any time says that there was a folder, also one that is damaged, so it comes as it is stored. */
function statusOf(row: { readonly madeAt: unknown } | undefined): FolderStatus {
  if (row === undefined) return 'unknown-person';
  return row.madeAt === null ? 'never-made' : 'made';
}
