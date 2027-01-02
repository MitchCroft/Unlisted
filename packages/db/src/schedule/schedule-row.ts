import {
  asAccountId,
  asJobFailure,
  asJobId,
  asPersonId,
  isDay,
  isMinuteOfARound,
  JOB_KINDS,
  type JobState,
  type PersonId,
  type Round,
  type ScheduledPerson,
  type StoredRound,
} from '@unlisted/core';
import { sql } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The one row of `app_setting`. */
export const THE_APP = 'app';

export const OPEN: readonly JobState[] = ['queued', 'running'];
const STATES: readonly JobState[] = [...OPEN, 'done', 'failed'];

/** What is read, as it is stored. SQLite can have anything in any column. */
export type RoundRow = Readonly<Record<keyof Round | 'version', unknown>>;
export type PersonRow = RoundRow &
  Readonly<Record<'id' | 'owner' | 'stepKind' | 'stepState' | 'stepFailure' | 'openJobs', unknown>>;

/** Undefined for somebody whom nobody could find again by what is stored. */
export function toScheduled(row: PersonRow): ScheduledPerson | undefined {
  const { id, owner } = row;
  if (!isText(id) || !isText(owner)) return undefined;
  const stored = toStored(row);
  return {
    ...{ id: asPersonId(id), owner: asAccountId(owner), stored },
    step: stored && toStep(row),
    hasOpenJob: row.openJobs !== 0 && row.openJobs !== '0',
  };
}

/**
 * Undefined when anything in it is damaged. The person is then new to the schedule: a round comes the next day,
 * and nothing is done twice.
 */
export function toStored(row: RoundRow): StoredRound | undefined {
  const { begunOn, begunThatDay, behindSince, jobId, minute, version, wroteNewOn } = row;
  const isWhole =
    isMinuteOfARound(minute) &&
    isDay(begunOn) &&
    isDay(wroteNewOn) &&
    isCount(begunThatDay) &&
    isCount(version) &&
    (jobId === null || isText(jobId)) &&
    (behindSince === null || isDay(behindSince));
  if (!isWhole) return undefined;
  return {
    round: {
      ...{ minute, begunOn, begunThatDay, wroteNewOn },
      jobId: jobId === null ? undefined : asJobId(jobId),
      behindSince: behindSince ?? undefined,
    },
    version,
  };
}

/** A step whose job is gone or damaged is undefined, and its round is over then. */
function toStep({ jobId, stepFailure, stepKind, stepState }: PersonRow): ScheduledPerson['step'] {
  const kind = JOB_KINDS.find((each) => each === stepKind);
  const state = STATES.find((each) => each === stepState);
  if (!isText(jobId) || kind === undefined || state === undefined) return undefined;
  const failure = stepFailure === null ? undefined : asJobFailure(stepFailure);
  return { id: asJobId(jobId), kind, state, failure };
}

/** How many jobs of the person of a row are open. */
export const openJobs = sql<unknown>`(
  select count(*) from job as theirs
  where theirs.person_id = person.id and theirs.state in ('queued', 'running')
)`;

export const columnsOf = (
  personId: PersonId,
  round: Round,
  version: number,
): typeof schema.personSchedule.$inferInsert => ({
  ...{ personId, version },
  ...{ minute: round.minute, begunOn: round.begunOn, begunThatDay: round.begunThatDay },
  ...{ wroteNewOn: round.wroteNewOn, jobId: round.jobId ?? null },
  behindSince: round.behindSince ?? null,
});

/** Thrown inside a transaction, so that nothing of it stays. */
export class NotSaved extends Error {}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
