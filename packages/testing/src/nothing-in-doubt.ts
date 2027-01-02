import type { JobRepository, SendingRepository } from '@unlisted/core';

/** For tests that are not about sending: everybody knows what became of every letter. */
export const nothingInDoubt: Pick<SendingRepository, 'listInDoubt' | 'settle'> = {
  listInDoubt: () => Promise.resolve([]),
  settle: () => Promise.resolve(false),
};

/** For tests that are not about what a job did: nobody can tell which one changed the record. */
export const noJobsKnown: Pick<JobRepository, 'find' | 'listNewest'> = {
  find: () => Promise.resolve(undefined),
  listNewest: () => Promise.resolve([]),
};
