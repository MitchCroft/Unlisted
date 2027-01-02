import {
  asAccountId,
  asJobId,
  asPersonId,
  type JobRepository,
  type JobStart,
  type NewJob,
} from '@unlisted/core';
import { START } from '../test-support.js';

/** Helpers for the tests of practice mode. All data is synthetic. */

export const owner = asAccountId('9f3f0c5e-7a51-4a0f-8a37-0d6b1c2e3f40');
export const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');

export const jobWith = (id: string): NewJob => ({
  ...{ id: asJobId(id), personId: ann, requestedBy: owner, createdAt: START },
  ...{ kind: 'send_approved', arguments: {} },
});
export const aJob = jobWith('job-1');
export const addJob = (jobs: JobRepository, job = aJob): Promise<void> => jobs.add(job);

const MARK = 'mark';
/** The job that somebody can start now, if there is one. */
export const claimNow = async (jobs: JobRepository): Promise<string | undefined> =>
  (await jobs.claimNext({ mark: MARK, startedAt: START, except: [] }))?.id;

export async function endJob(jobs: JobRepository, job = aJob): Promise<void> {
  const start: JobStart = { id: job.id, mark: MARK };
  const end = { state: 'done', exitCode: 0, finishedAt: START } as const;
  if (!(await jobs.finish(start, end))) throw new Error('The job does not run');
}
