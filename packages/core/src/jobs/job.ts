import type { AccountId, JobId, PersonId } from '../ids.js';
import type { JobArguments } from './job-arguments.js';

/** What a job does (docs/design.md, Job cycle). `update_profile` hands changed details to upstream. */
export const JOB_KINDS = [
  'update_profile',
  'prepare',
  'send_approved',
  'read_replies',
  'chase',
  'act',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/**
 * A job goes from `queued` to `running` once, and from there to `done` or `failed` once. It never
 * goes back, so nothing runs twice. A job that has to be repeated is a new job.
 */
export type JobState = 'queued' | 'running' | 'done' | 'failed';

/** One run of upstream for one person, as it is recorded. The record says nothing about why it failed. */
export interface Job {
  readonly id: JobId;
  readonly personId: PersonId;
  readonly kind: JobKind;
  readonly state: JobState;
  readonly arguments: JobArguments;
  /** Undefined when that account has since been deleted. */
  readonly requestedBy: AccountId | undefined;
  readonly createdAt: Date;
  readonly startedAt: Date | undefined;
  readonly finishedAt: Date | undefined;
  readonly exitCode: number | undefined;
}
