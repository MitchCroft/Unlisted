import { asJobId, asPersonId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import { ann, ben, claimAs, seedPeople, waitingJob } from '../jobs/test-support.js';
import { testDatabases } from '../requests/test-support.js';
import { START } from '../test-support.js';
import { createOpenJobs } from './index.js';

describe.each(testDatabases())('[isolation-rule-7] open jobs in %s', (_name, open) => {
  it('are those of one person that wait or run, and none that has ended', async () => {
    const database = await open();
    try {
      await seedPeople(database);
      const [queue, jobs] = [createJobRepository(database), createOpenJobs(database)];
      const both = (): Promise<boolean[]> =>
        Promise.all([ann, ben].map((person) => jobs.hasOpenJobs(person)));
      expect(await both()).toEqual([false, false]);

      await queue.add(waitingJob('first', ann));
      expect(await both()).toEqual([true, false]);
      const { kind } = waitingJob('first', ann);
      expect(await jobs.hasOpenJobs(ann, kind)).toBe(true);
      expect(await jobs.hasOpenJobs(ben, kind)).toBe(false);
      expect(await jobs.hasOpenJobs(ann, 'test_mailbox')).toBe(false);
      await queue.claimNext(claimAs('mark'));
      expect(await both()).toEqual([true, false]);
      const start = { id: asJobId('first'), mark: 'mark' };
      const end = { exitCode: undefined, finishedAt: START };
      await queue.finish(start, { state: 'done', ...end });
      expect(await both()).toEqual([false, false]);

      // One that ended as failed, and one behind it.
      for (const id of ['second', 'third']) await queue.add(waitingJob(id, ben));
      await queue.claimNext(claimAs('mark'));
      await queue.finish(
        { id: asJobId('second'), mark: 'mark' },
        { state: 'failed', failure: 'other', ...end },
      );
      expect(await both()).toEqual([false, true]);
      await queue.claimNext(claimAs('mark'));
      await queue.finish(
        { id: asJobId('third'), mark: 'mark' },
        { state: 'failed', failure: 'other', ...end },
      );
      expect(await both()).toEqual([false, false]);
      expect(await jobs.hasOpenJobs(asPersonId('nobody'))).toBe(false);
    } finally {
      await database.close();
    }
  });
});
