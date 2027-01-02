import { asAccountId, asJobFailure, asJobId, asPersonId, checkJobArguments } from '@unlisted/core';
import type {
  AccountId,
  Job,
  JobClaim,
  JobEnd,
  JobFailure,
  JobOrigin,
  NewJob,
  PersonId,
} from '@unlisted/core';
import { and, between, desc, eq, isNotNull, isNull, sql, type Column, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type Row = typeof schema.job.$inferSelect;

/**
 * A number that counts, and -1 in place of anything that the app cannot have counted to. SQLite takes
 * text for a number column, and a damaged file can hold it. One such row would otherwise decide the
 * order of all later jobs, or keep `listRunning` from listing any.
 */
export const counted = (column: Column | SQL): SQL<number> =>
  sql<number>`(case when ${column} between 0 and 1000000000 then ${column} else -1 end)`;

/**
 * One sign of life more. Never 0, whatever was there, because that means that none was given and that
 * the job never began.
 */
export const oneMore = (column: Column): SQL<number> =>
  sql<number>`(case when ${column} between 0 and 1000000000 then ${column} + 1 else 1 end)`;

/**
 * The number after the highest one in use. Jobs that are added at the same moment on Postgres can get
 * the same one. Nothing then says which came first, and their ids decide.
 */
const nextSequence = sql<number>`(
  select coalesce(max(${counted(sql`sequence`)}), 0) + 1 from job
)`;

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
      select coalesce(max(${counted(sql`former.sequence`)}), 0) from job as former
      where former.person_id = waiting.person_id and former.state <> 'queued'
    ),
    waiting.sequence,
    waiting.id
  limit 1
  ${lock}
)`;

/** What `job.origin` holds. */
export type StoredOrigin = JobOrigin | 'person';

/**
 * Whatever is not known to come from a person counts as from the schedule, which may do less: a word that is
 * damaged must not let more happen.
 */
export const toOrigin = (stored: unknown): Pick<Job, 'origin'> =>
  stored === 'person' ? {} : { origin: 'schedule' };

/** Every new row comes from here, so nothing is saved that `checkJobArguments` refuses. */
export function queued({ origin, ...job }: NewJob): Omit<NewJob, 'origin'> & {
  origin: StoredOrigin;
  state: 'queued';
  sequence: SQL<number>;
} {
  checkJobArguments(job.arguments);
  return { ...job, origin: origin ?? 'person', state: 'queued', sequence: nextSequence };
}

/** Both databases write the row again, also when no value in it changes. */
export const unchanged = { beat: sql<number>`beat` };

export function started({ mark, startedAt }: JobClaim): {
  state: 'running';
  startedAt: Date;
  mark: string;
  sequence: SQL<number>;
  beat: 0;
} {
  // All of these are written again, so whatever was in them does no harm.
  return { state: 'running', startedAt, mark, sequence: nextSequence, beat: 0 };
}

/** The only way in which a reason gets into the database, so nothing but a word from the list is there. */
export function ended(end: JobEnd): {
  state: JobEnd['state'];
  exitCode: number | null;
  finishedAt: Date;
  failure: JobFailure | null;
  toldAt: null;
} {
  const { state, exitCode, finishedAt } = end;
  const failure = end.state === 'failed' ? asJobFailure(end.failure) : null;
  return { state, exitCode: exitCode ?? null, finishedAt, failure, toldAt: null };
}

/** The jobs that this account asked for and that wait. Never one that runs, whoever has just taken it up. */
export const waitingFor = (
  accountId: AccountId,
  { requestedBy, state }: Readonly<Record<'requestedBy' | 'state', Column>>,
): SQL | undefined => and(eq(requestedBy, accountId), eq(state, 'queued'));

/** As a waiting job ends whose turn comes when nobody may ask for it any more. */
export const notAllowed = (finishedAt: Date): ReturnType<typeof ended> =>
  ended({ state: 'failed', failure: 'not-allowed', exitCode: undefined, finishedAt });

/** The index of the same rows makes this quick. It finds nothing from before there were reasons. */
export const untold = ({
  failure,
  toldAt,
}: Readonly<Record<'failure' | 'toldAt', Column>>): SQL | undefined =>
  and(isNotNull(failure), isNull(toldAt));

/** The jobs of `JobRepository.lastTold`. SQLite sorts a text behind every number, so a damaged time is not in it. */
export const toldOf = (
  personId: PersonId,
  failure: JobFailure,
  now: Date,
  its: Readonly<Record<'personId' | 'origin' | 'failure' | 'toldAt', Column>>,
): SQL | undefined =>
  and(
    eq(its.personId, personId),
    eq(its.origin, 'schedule'),
    eq(its.failure, failure),
    between(its.toldAt, new Date(0), now),
  );

/** The newest first. What was asked for at the same moment is in the order in which it goes. */
export const newestFirst = ({
  createdAt,
  sequence,
  id,
}: Readonly<Record<'createdAt' | 'sequence' | 'id', Column>>): SQL[] => [
  desc(createdAt),
  desc(sequence),
  desc(id),
];

export function fromRow(row: Row): Job {
  return {
    id: asJobId(row.id),
    personId: asPersonId(row.personId),
    kind: row.kind,
    state: row.state,
    arguments: row.arguments,
    ...toOrigin(row.origin),
    requestedBy: row.requestedBy === null ? undefined : asAccountId(row.requestedBy),
    createdAt: row.createdAt,
    startedAt: row.startedAt ?? undefined,
    finishedAt: row.finishedAt ?? undefined,
    exitCode: row.exitCode ?? undefined,
    failure: row.failure === null ? undefined : asJobFailure(row.failure),
  };
}
