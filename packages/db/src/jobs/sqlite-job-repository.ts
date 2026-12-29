import type {
  Job,
  JobClaim,
  JobEnd,
  JobId,
  JobRepository,
  JobStart,
  NewJob,
  PersonId,
  RunningJob,
} from '@unlisted/core';
import { UnreadableJobError, asJobId } from '@unlisted/core';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { SqliteQueryError } from '../sqlite-errors.js';
import { counted, ended, fromRow, nextInTurn, queued, started } from './job-row.js';

const { job } = schema;

export class SqliteJobRepository implements JobRepository {
  constructor(private readonly db: BetterSQLite3Database<typeof schema>) {}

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

  async claimNext(claim: JobClaim): Promise<Job | undefined> {
    // One statement, so no other process can write between finding the job and marking it.
    const [claimed] = await this.db
      .update(job)
      .set(started(claim))
      .where(eq(job.id, nextInTurn(claim.except)))
      .returning({ id: job.id });
    if (claimed === undefined) return undefined;
    // On its own, because reading a damaged value fails, and then nobody would know which job it was.
    try {
      const [row] = await this.db.select().from(job).where(eq(job.id, claimed.id));
      return row === undefined ? undefined : fromRow(row);
    } catch (cause) {
      const column = cause instanceof SqliteQueryError ? cause.column : undefined;
      throw new UnreadableJobError(asJobId(claimed.id), column, { cause });
    }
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
      .set({ beat: sql`${counted(job.beat)} + 1` })
      .where(running(start))
      .returning({ id: job.id });
    return updated.length > 0;
  }

  async finish(start: JobStart, end: JobEnd): Promise<boolean> {
    return this.end(running(start), end);
  }

  async failAbandoned(abandoned: RunningJob, finishedAt: Date): Promise<boolean> {
    const end = { state: 'failed', exitCode: undefined, finishedAt } as const;
    return this.end(and(running(abandoned), eq(counted(job.beat), abandoned.beat)), end);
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
