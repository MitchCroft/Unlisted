import type { SendingRepository } from '@unlisted/core';

/** For tests that are not about sending: everybody knows what became of every letter. */
export const nothingInDoubt: Pick<SendingRepository, 'listInDoubt' | 'settle'> = {
  listInDoubt: () => Promise.resolve([]),
  settle: () => Promise.resolve(false),
};
