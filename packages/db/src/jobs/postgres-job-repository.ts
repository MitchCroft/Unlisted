import type {
  Job,
  JobClaim,
  JobEnd,
  JobFailure,
  JobId,
  JobRepository,
  JobStart,
  NewJob,
  PersonId,
  RunningJob,
  UntoldJob,
} from '@unlisted/core';
import { asJobFailure, asJobId, asPersonId } from '@unlisted/core';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { PostgresQueryError } from '../postgres-errors.js';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import {
  counted,
  ended,
  fromRow,
  newestFirst,
  nextInTurn,
  oneMore,
  queued,
  started,
  toldOf,
  toOrigin,
  unchanged,
  untold,
} from './job-row.js';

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

  async listNewest(personId: PersonId, atMost: number): Promise<readonly Job[]> {
    const rows = await this.db
      .select()
      .from(job)
      .where(eq(job.personId, personId))
      .orderBy(...newestFirst(job))
      .limit(atMost);
    return rows.map(fromRow);
  }

  async claimNext(claim: JobClaim): Promise<Job | undefined> {
    try {
      // A job that another process is claiming right now is skipped, not waited for. Postgres refuses a
      // damaged value when it is written, so the row can always be read back.
      const [row] = await this.db
        .update(job)
        .set(started(claim))
        .where(eq(job.id, nextInTurn(claim.except, sql`for update of waiting skip locked`)))
        .returning();
      return row === undefined ? undefined : fromRow(row);
    } catch (error) {
      if (startsSecondJob(error)) return undefined;
      throw error;
    }
  }

  async tryToSave(except: JobClaim['except']): Promise<boolean> {
    // One that another process is claiming is skipped here too, so nothing is written to a running job.
    const saved = await this.db
      .update(job)
      .set(unchanged)
      .where(eq(job.id, nextInTurn(except, sql`for update of waiting skip locked`)))
      .returning({ id: job.id });
    return saved.length > 0;
  }

  async listRunning(): Promise<readonly RunningJob[]> {
    const rows = await this.db
      .select({ id: job.id, mark: job.mark, beat: counted(job.beat) })
      .from(job)
      .where(eq(job.state, 'running'));
    return rows.map(({ id, ...row }) => ({ id: asJobId(id), ...row }));
  }

  async beat(start: JobStart): Promise<boolean> {
    const updated = await this.db
      .update(job)
      .set({ beat: oneMore(job.beat) })
      .where(running(start))
      .returning({ id: job.id });
    return updated.length > 0;
  }

  async finish(start: JobStart, end: JobEnd): Promise<boolean> {
    return this.end(running(start), end);
  }

  async failAbandoned(
    abandoned: RunningJob,
    finishedAt: Date,
    failure: JobFailure,
  ): Promise<boolean> {
    const end = { state: 'failed', exitCode: undefined, finishedAt, failure } as const;
    return this.end(and(running(abandoned), eq(counted(job.beat), abandoned.beat)), end);
  }

  async listUntold(): Promise<readonly UntoldJob[]> {
    const rows = await this.db
      .select({ id: job.id, personId: job.personId, failure: job.failure, origin: job.origin })
      .from(job)
      .where(untold(job))
      .orderBy(job.finishedAt);
    return rows.map(({ id, personId, failure, origin }) => ({
      id: asJobId(id),
      personId: asPersonId(personId),
      failure: asJobFailure(failure),
      ...toOrigin(origin),
    }));
  }

  async lastTold(personId: PersonId, failure: JobFailure, now: Date): Promise<Date | undefined> {
    const [row] = await this.db
      .select({ at: job.toldAt })
      .from(job)
      .where(toldOf(personId, failure, now, job))
      .orderBy(desc(job.toldAt))
      .limit(1);
    return row?.at ?? undefined;
  }

  async markTold(jobId: JobId, at: Date): Promise<void> {
    await this.db
      .update(job)
      .set({ toldAt: at })
      .where(and(untold(job), eq(job.id, jobId)));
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

function running({ id, mark }: JobStart): SQL | undefined {
  return and(eq(job.id, id), eq(job.state, 'running'), eq(job.mark, mark));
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
