import type { AccountId, JobId, PersonId } from '../ids.js';
import type { JobArguments } from './job-arguments.js';
import type { JobFailure } from './job-failure.js';

/**
 * What a job does (docs/design.md, Job cycle). `update_profile` hands changed details to upstream.
 * `test_mailbox` signs in to a mailbox and leaves. It does not touch upstream or the person's folder.
 */
export const JOB_KINDS = [
  'update_profile',
  'prepare',
  'send_approved',
  'read_replies',
  'chase',
  'act',
  'test_mailbox',
] as const;
export type JobKind = (typeof JOB_KINDS)[number];

/**
 * A job goes from `queued` to `running` once, and from there to `done` or `failed` once. It never
 * goes back, so nothing runs twice. A job that has to be repeated is a new job.
 */
export type JobState = 'queued' | 'running' | 'done' | 'failed';

/** Who asked for a job, when that was not a person: the daily round (`packages/core/src/schedule`). */
export type JobOrigin = 'schedule';

/** One run of upstream for one person, as it is recorded. */
export interface Job {
  readonly id: JobId;
  readonly personId: PersonId;
  readonly kind: JobKind;
  readonly state: JobState;
  readonly arguments: JobArguments;
  /** Left out when somebody asked for it. Then `requestedBy` is that one, and otherwise the owner. */
  readonly origin?: JobOrigin;
  /** Undefined when that account has since been deleted. */
  readonly requestedBy: AccountId | undefined;
  readonly createdAt: Date;
  readonly startedAt: Date | undefined;
  readonly finishedAt: Date | undefined;
  readonly exitCode: number | undefined;
  /** Only of a failed job, and undefined when it failed before the app noted reasons. */
  readonly failure: JobFailure | undefined;
}
