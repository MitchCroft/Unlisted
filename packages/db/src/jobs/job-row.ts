import { asAccountId, asJobId, asPersonId, checkJobArguments } from '@unlisted/core';
import type { Job, JobClaim, JobEnd, NewJob } from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type Row = typeof schema.job.$inferSelect;

/**
 * The number after the highest one in use. Jobs that are added at the same moment on Postgres can get
 * the same one. Nothing then says which came first, and their ids decide.
 */
const nextSequence = sql<number>`(select coalesce(max(sequence), 0) + 1 from job)`;

/**
 * The id of the job whose turn it is, as `JobRepository.claimNext` describes. Two conditions, not one
 * with `or`: SQLite would then read everything the person ever did, once for each waiting job.
 */
export const nextInTurn = (except: readonly string[], lock?: SQL): SQL => sql`(
  select waiting.id from job as waiting
  where waiting.state = 'queued'
  ${except.length === 0 ? undefined : sql`and waiting.person_id not in ${except}`}
  and not exists (
    select 1 from job as current
    where current.person_id = waiting.person_id and current.state = 'running'
  )
  and not exists (
    select 1 from job as earlier
    where earlier.person_id = waiting.person_id and earlier.state = 'queued'
    and (earlier.sequence, earlier.id) < (waiting.sequence, waiting.id)
  )
  order by
    (
      select coalesce(max(former.sequence), 0) from job as former
      where former.person_id = waiting.person_id and former.state <> 'queued'
    ),
    waiting.sequence,
    waiting.id
  limit 1
  ${lock}
)`;

/** Every new row comes from here, so nothing is saved that `checkJobArguments` refuses. */
export function queued(job: NewJob): NewJob & { state: 'queued'; sequence: SQL<number> } {
  checkJobArguments(job.arguments);
  return { ...job, state: 'queued', sequence: nextSequence };
}

export function started({ mark, startedAt }: JobClaim): {
  state: 'running';
  startedAt: Date;
  mark: string;
  sequence: SQL<number>;
} {
  return { state: 'running', startedAt, mark, sequence: nextSequence };
}

export function ended({ state, exitCode, finishedAt }: JobEnd): {
  state: JobEnd['state'];
  exitCode: number | null;
  finishedAt: Date;
} {
  return { state, exitCode: exitCode ?? null, finishedAt };
}

export function fromRow(row: Row): Job {
  return {
    id: asJobId(row.id),
    personId: asPersonId(row.personId),
    kind: row.kind,
    state: row.state,
    arguments: row.arguments,
    requestedBy: row.requestedBy === null ? undefined : asAccountId(row.requestedBy),
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    finishedAt: row.finishedAt ?? undefined,
    exitCode: row.exitCode ?? undefined,
  };
}
