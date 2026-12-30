import { RecordCheck, RequestReadModel, asAccountId, type UpstreamRecord } from '@unlisted/core';
import { FakeClock, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import { ann, ben, runnerOn, seedPeople, stateOf, waitingJob } from '../jobs/test-support.js';
import { createOpenJobs } from '../open-jobs/index.js';
import { START } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { recordOf, testDatabases } from './test-support.js';

const admin = { accountId: asAccountId('account-admin'), role: 'admin' } as const;
const OLDER = { ...recordOf(['alpha', 'bravo'], undefined, 'draft'), fingerprint: 'older' };
const NEWEST = { ...recordOf(['alpha', 'bravo']), fingerprint: 'newest' };

describe.each(testDatabases())('[isolation-rule-7] jobs and older copies on %s', (_name, open) => {
  it('stop one person until an admin says "use what is there", when none of their jobs is left', async () => {
    const database = await open();
    await seedPeople(database);
    const folders = new Map<string, UpstreamRecord>();
    const nothing = { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
    const gateway = {
      readRecord: (person: string) => Promise.resolve(folders.get(person) ?? nothing),
    };
    const [repository, logger] = [createRequestRepository(database), new RecordingLogger()];
    const readModel = new RequestReadModel({
      gateway,
      repository,
      clock: new FakeClock(START),
      logger,
    });
    const check = new RecordCheck({
      gateway,
      repository,
      readModel,
      jobs: createOpenJobs(database),
      timers: new FakeTimers(),
      logger,
    });
    const next: UpstreamRecord[] = [];
    const { prepare } = check.guard({
      prepare: {
        run: async ({ personId }) => {
          const left = next.shift();
          if (left !== undefined) folders.set(personId, left);
          await readModel.rebuild(personId);
          return { outcome: 'done' };
        },
      },
    });
    if (prepare === undefined) throw new Error('Expected a handler');
    const queue = createJobRepository(database);
    const start = () => {
      const runner = runnerOn(database, prepare, { pollEveryMs: 2 });
      runner.start();
      return runner;
    };
    let runner = start();
    const run = async (id: string, person = ann): Promise<string | undefined> => {
      await queue.add(waitingJob(id, person));
      const state = () => stateOf(queue, person, id);
      await expect.poll(state).toMatch(/done|failed/);
      return state();
    };
    try {
      next.push(OLDER, NEWEST);
      expect([await run('1'), await run('2')]).toEqual(['done', 'done']);
      folders.set(ann, OLDER);
      expect([await run('3'), await run('4', ben)]).toEqual(['failed', 'done']);

      // This one was approved before the older copy is accepted. It never runs after that.
      await runner.stop();
      await queue.add(waitingJob('5', ann));
      const shown = OLDER.fingerprint;
      expect(await check.useWhatIsThere(admin, ann, shown)).toEqual({
        ok: false,
        reason: 'jobs-left',
      });
      runner = start();
      await expect.poll(() => stateOf(queue, ann, '5')).toBe('failed');
      expect(await check.useWhatIsThere(admin, ann, shown)).toEqual({ ok: true });
      expect(await repository.listWaiting(ann)).toEqual(OLDER.waiting);
      expect(await run('6')).toBe('done');
    } finally {
      await runner.stop();
      await database.close();
    }
  });
});
