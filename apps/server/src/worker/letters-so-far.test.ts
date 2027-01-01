import { asAccountId, asJobId, asPersonId, type Job, type JobResult } from '@unlisted/core';
import { HELD } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { LettersSoFar } from './letters-so-far.js';

const job: Job = {
  id: asJobId('job-1'),
  personId: asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01'),
  kind: 'prepare',
  state: 'running',
  arguments: {},
  requestedBy: asAccountId('account-owner'),
  createdAt: new Date(0),
  startedAt: new Date(0),
  finishedAt: undefined,
  exitCode: undefined,
  failure: undefined,
};
const DONE: JobResult = { outcome: 'done' };

describe('[dashboard] how many letters a job has written so far', () => {
  it('goes up while the job is at work, and is about no other job', async () => {
    const letters = new LettersSoFar();
    const seen: unknown[] = [];
    const { prepare } = letters.around({
      prepare: {
        run: ({ id }) => {
          const count = letters.countFor(id);
          seen.push(letters.of(job));
          count(50);
          seen.push(letters.of(job), letters.of({ ...job, id: asJobId('job-2') }));
          count(70);
          seen.push(letters.of(job));
          return Promise.resolve(DONE);
        },
      },
    });
    expect(await prepare?.run(job, HELD)).toBe(DONE);
    expect(seen).toEqual([undefined, 50, undefined, 70]);
  });

  it.each([
    ['is done', () => Promise.resolve(DONE)],
    ['fails', () => Promise.reject(new Error('made up'))],
  ])('is gone when the job %s', async (_how, end) => {
    const letters = new LettersSoFar();
    const { prepare } = letters.around({
      prepare: {
        run: ({ id }) => {
          letters.countFor(id)(7);
          return end();
        },
      },
    });
    await prepare?.run(job, HELD).catch(() => undefined);
    expect(letters.of(job)).toBeUndefined();
  });

  it('is not said of a job that has ended, whatever is still known', () => {
    const letters = new LettersSoFar();
    letters.countFor(job.id)(7);
    expect(letters.of(job)).toBe(7);
    expect(letters.of({ ...job, state: 'failed' })).toBeUndefined();
  });
});
