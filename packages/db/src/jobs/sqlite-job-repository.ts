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
import { UnreadableJobError, asJobFailure, asJobId, asPersonId } from '@unlisted/core';
import { and, desc, eq, sql, type Column, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { SqliteQueryError, damagedPlace } from '../sqlite-errors.js';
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

  async listNewest(personId: PersonId, atMost: number): Promise<readonly Job[]> {
    const newest = this.db.select().from(job).where(eq(job.personId, personId));
    try {
      return (await newest.orderBy(...newestFirst(job)).limit(atMost)).map(fromRow);
    } catch (error) {
      if (damagedPlace(error) === undefined) throw error;
    }
    // One damaged value fails the whole query, so each row is read by itself.
    const rows = await this.db
      .select({ rowid: sql<number>`rowid` })
      .from(job)
      .where(eq(job.personId, personId))
      .orderBy(...newestFirst(job))
      .limit(atMost);
    const jobs: Job[] = [];
    for (const { rowid } of rows) {
      try {
        const [row] = await this.db
          .select()
          .from(job)
          .where(sql`rowid = ${rowid}`);
        if (row !== undefined) jobs.push(fromRow(row));
      } catch (error) {
        if (damagedPlace(error) === undefined) throw error;
      }
    }
    return jobs;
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

  async tryToSave(except: JobClaim['except']): Promise<boolean> {
    const saved = await this.db
      .update(job)
      .set(unchanged)
      .where(eq(job.id, nextInTurn(except)))
      .returning({ found: sql`1` });
    return saved.length > 0;
  }

  async listRunning(): Promise<readonly RunningJob[]> {
    const rows = await this.db
      .select({ id: readable(job.id), mark: readable(job.mark), beat: counted(job.beat) })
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
    // Not `running`, which would never find a job whose id or mark is damaged.
    const which = and(
      eq(job.state, 'running'),
      eq(readable(job.id), abandoned.id),
      eq(readable(job.mark), abandoned.mark),
      eq(counted(job.beat), abandoned.beat),
    );
    return this.end(which, end);
  }

  async listUntold(): Promise<readonly UntoldJob[]> {
    const rows = await this.db
      .select({
        id: readable(job.id),
        personId: job.personId,
        failure: readable(job.failure),
        origin: readable(job.origin),
      })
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
      .where(and(untold(job), eq(readable(job.id), jobId)));
  }

  private async end(which: SQL | undefined, end: JobEnd): Promise<boolean> {
    const updated = await this.db
      .update(job)
      .set(ended(end))
      .where(which)
      // Nothing that is stored, because reading a damaged value can fail.
      .returning({ found: sql`1` });
    return updated.length > 0;
  }
}

/**
 * An id or a mark, or its bytes as hexadecimal digits when it is not plain text. A damaged file can
 * hold bytes that cannot be read, or that are not found again by what was read, and then nobody could
 * end that job. The app makes none that look like that, so whoever runs the job is told that it is not
 * theirs any more. The zero byte has its own condition, because `glob` does not look past it.
 */
const readable = (column: Column): SQL<string> => sql<string>`(
  case when typeof(${column}) = 'text' and instr(${column}, char(0)) = 0
    and ${column} not glob '*[^ -~]*' then ${column}
  else hex(${column}) end
)`;

function running({ id, mark }: JobStart): SQL | undefined {
  return and(eq(job.id, id), eq(job.state, 'running'), eq(job.mark, mark));
}
