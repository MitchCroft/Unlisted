import type { JobKind, OpenJobs, PersonId } from '@unlisted/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { OPEN_JOB_STATES } from '../jobs/job-row.js';
import type { AppDatabase } from '../open-database.js';
import type { PostgresDatabase } from '../postgres.js';
import * as postgresSchema from '../schema/postgres.js';
import * as sqliteSchema from '../schema/sqlite.js';

class SqliteOpenJobs implements OpenJobs {
  constructor(private readonly db: BetterSQLite3Database<typeof sqliteSchema>) {}

  async hasOpenJobs(personId: PersonId, kind?: JobKind): Promise<boolean> {
    const { job } = sqliteSchema;
    const its = and(
      eq(job.personId, personId),
      inArray(job.state, OPEN_JOB_STATES),
      kind && eq(job.kind, kind),
    );
    return (await this.db.select({ id: job.id }).from(job).where(its).limit(1)).length > 0;
  }
}

class PostgresOpenJobs implements OpenJobs {
  constructor(private readonly db: PostgresDatabase) {}

  async hasOpenJobs(personId: PersonId, kind?: JobKind): Promise<boolean> {
    const { job } = postgresSchema;
    const its = and(
      eq(job.personId, personId),
      inArray(job.state, OPEN_JOB_STATES),
      kind && eq(job.kind, kind),
    );
    return (await this.db.select({ id: job.id }).from(job).where(its).limit(1)).length > 0;
  }
}

/** Asks an open database about the jobs of one person. For the composition root only. */
export function createOpenJobs(database: AppDatabase): OpenJobs {
  return database.dialect === 'sqlite'
    ? new SqliteOpenJobs(database.db)
    : new PostgresOpenJobs(database.db);
}
