import type {
  Job,
  JobEnd,
  JobId,
  JobRepository,
  NewJob,
  PersonId,
  RunningJob,
} from '@unlisted/core';
import { asJobId } from '@unlisted/core';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import { PostgresQueryError } from '../postgres-errors.js';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import { ended, fromRow, nextInTurn, queued, started } from './job-row.js';

const { job } = schema;

export class PostgresJobRepository implements JobRepository {
  constructor(private readonly db: PostgresDatabase) {}

  async add(added: NewJob): Promise<void> {
    await this.db.insert(job).values(queued(added));
  }

  async find(personId: PersonId, jobId: JobId): Promise<Job | undefined> {
    const [row] = await this.db
      .select()
      .from(job)
      .where(and(eq(job.id, jobId), eq(job.personId, personId)));
    return row === undefined ? undefined : fromRow(row);
  }

  async claimNext(startedAt: Date): Promise<Job | undefined> {
    try {
      // A job that another process is claiming right now is skipped, not waited for.
      const [row] = await this.db
        .update(job)
        .set(started(startedAt))
        .where(eq(job.id, nextInTurn(sql`for update of waiting skip locked`)))
        .returning();
      return row === undefined ? undefined : fromRow(row);
    } catch (error) {
      if (startsSecondJob(error)) return undefined;
      throw error;
    }
  }

  async listRunning(): Promise<readonly RunningJob[]> {
    const rows = await this.db
      .select({ id: job.id, beat: job.beat })
      .from(job)
      .where(eq(job.state, 'running'));
    return rows.map(({ id, beat }) => ({ id: asJobId(id), beat }));
  }

  async beat(jobId: JobId): Promise<boolean> {
    const updated = await this.db
      .update(job)
      .set({ beat: sql`${job.beat} + 1` })
      .where(running(jobId))
      .returning({ id: job.id });
    return updated.length > 0;
  }

  async finish(jobId: JobId, end: JobEnd): Promise<boolean> {
    return this.end(running(jobId), end);
  }

  async failAbandoned({ id, beat }: RunningJob, finishedAt: Date): Promise<boolean> {
    const end = { state: 'failed', exitCode: undefined, finishedAt } as const;
    return this.end(and(running(id), eq(job.beat, beat)), end);
  }

  private async end(which: SQL | undefined, end: JobEnd): Promise<boolean> {
    const updated = await this.db
      .update(job)
      .set(ended(end))
      .where(which)
      .returning({ id: job.id });
    return updated.length > 0;
  }
}

function running(jobId: JobId): SQL | undefined {
  return and(eq(job.id, jobId), eq(job.state, 'running'));
}

/**
 * Two jobs that were added for one person at the same moment can both look like the first one, to two
 * processes that claim at the same moment. The database then refuses the slower process.
 */
function startsSecondJob(error: unknown): boolean {
  return (
    error instanceof PostgresQueryError &&
    error.code === '23505' &&
    error.constraint === 'job_one_running_per_person'
  );
}
