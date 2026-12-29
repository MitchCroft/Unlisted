import { asAccountId, asJobId, asPersonId } from '@unlisted/core';
import type { AccountId, JobId, JobRepository, NewJob, PersonId } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface JobRepositoryHarness {
  readonly repository: JobRepository;
  /** The same queue, as another process of the app sees it. */
  readonly inAnotherProcess: JobRepository;
  removePerson(personId: PersonId): Promise<void>;
  removeAccount(accountId: AccountId): Promise<void>;
  close(): Promise<void>;
}

const owner = asAccountId('account-owner');
const helper = asAccountId('account-helper');
const [ann, ben, cleo] = ['person-ann', 'person-ben', 'person-cleo'].map(asPersonId) as [
  PersonId,
  PersonId,
  PersonId,
];

/** What the suite uses. A harness with real foreign keys creates these first. */
export const CONTRACT_ACCOUNTS: readonly AccountId[] = [owner, helper];
export const CONTRACT_PEOPLE: readonly [PersonId, AccountId][] = [
  [ann, owner],
  [ben, owner],
  [cleo, owner],
];

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 29, 1, minute, 2, 345));
const id = asJobId;

function newJob(jobId: string, personId: PersonId, more: Partial<NewJob> = {}): NewJob {
  return {
    id: id(jobId),
    personId,
    kind: 'prepare',
    arguments: {},
    requestedBy: owner,
    createdAt: at(0),
    ...more,
  };
}

/** The behaviour every `JobRepository` must have, whether a fake or a real database. */
export function describeJobRepositoryContract(
  implementation: string,
  createHarness: () => Promise<JobRepositoryHarness>,
): void {
  describe(`[isolation-rule-4] JobRepository contract: ${implementation}`, () => {
    let harness: JobRepositoryHarness | undefined;
    let jobs: JobRepository;
    let others: JobRepository;

    beforeEach(async () => {
      harness = await createHarness();
      jobs = harness.repository;
      others = harness.inAnotherProcess;
    });

    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    const add = async (...added: readonly NewJob[]): Promise<void> => {
      for (const job of added) await jobs.add(job);
    };
    const claim = async (from = jobs): Promise<JobId | undefined> =>
      (await from.claimNext(at(1)))?.id;
    const done = (jobId: JobId): Promise<boolean> =>
      jobs.finish(jobId, { state: 'done', exitCode: 0, finishedAt: at(9) });
    /** Starts and ends jobs one after another until none is left. */
    const claimAll = async (): Promise<JobId[]> => {
      const order: JobId[] = [];
      for (;;) {
        const jobId = await claim();
        if (jobId === undefined) return order;
        order.push(jobId);
        await done(jobId);
      }
    };

    it('returns a job as it was added, waiting', async () => {
      const job = newJob('job-1', ann, {
        kind: 'act',
        arguments: { skip: ['req-1', 'req-2:final-notice'], seen: 'a1b2', count: 2, all: false },
        requestedBy: helper,
      });
      await add(job);
      expect(await others.find(ann, id('job-1'))).toEqual({
        ...job,
        state: 'queued',
        startedAt: undefined,
        finishedAt: undefined,
        exitCode: undefined,
      });
    });

    it('does not find a job through another person', async () => {
      await add(newJob('job-1', ann));
      expect(await jobs.find(ben, id('job-1'))).toBeUndefined();
      expect(await jobs.find(ann, id('job-2'))).toBeUndefined();
    });

    it('refuses an id that is taken', async () => {
      await add(newJob('job-1', ann));
      await expect(jobs.add(newJob('job-1', ben))).rejects.toThrow();
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ personId: ann });
    });

    it('has nothing to start while nothing waits', async () => {
      expect(await jobs.claimNext(at(1))).toBeUndefined();
      expect(await jobs.listRunning()).toEqual([]);
    });

    it('starts a job once, whoever asks', async () => {
      const job = newJob('job-1', ann, { arguments: { approved: ['req-1'] } });
      await add(job);
      expect(await jobs.claimNext(at(1))).toEqual({
        ...job,
        state: 'running',
        startedAt: at(1),
        finishedAt: undefined,
        exitCode: undefined,
      });
      expect(await claim(others)).toBeUndefined();
      expect(await claim()).toBeUndefined();
      expect(await others.listRunning()).toEqual([{ id: id('job-1'), beat: 0 }]);
    });

    it('starts no second job for a person until the first has ended', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann), newJob('job-3', ben));
      expect(await claim()).toBe('job-1');
      expect(await claim(others)).toBe('job-3');
      expect(await claim(others)).toBeUndefined();
      await done(id('job-1'));
      expect(await claim(others)).toBe('job-2');
    });

    it('never gives two jobs of a person to callers that ask at the same time', async () => {
      await add(newJob('a-1', ann), newJob('a-2', ann), newJob('a-3', ann), newJob('b-1', ben));
      const claimed = await Promise.all([jobs, others, jobs, others].map((one) => claim(one)));
      expect(claimed.filter((one) => one !== undefined).sort()).toEqual(['a-1', 'b-1']);
    });

    it("keeps the order of a person's jobs when the clock is set back", async () => {
      await add(
        newJob('job-c', ann, { createdAt: at(30) }),
        newJob('job-b', ann, { createdAt: at(20) }),
        newJob('job-a', ann, { createdAt: at(10) }),
      );
      expect(await claimAll()).toEqual(['job-c', 'job-b', 'job-a']);
    });

    it('lets people take turns, so that one with many jobs holds nobody up', async () => {
      await add(
        ...['a-1', 'a-2', 'a-3'].map((one) => newJob(one, ann)),
        ...['b-1', 'b-2'].map((one) => newJob(one, ben)),
        newJob('c-1', cleo),
      );
      expect(await claimAll()).toEqual(['a-1', 'b-1', 'c-1', 'a-2', 'b-2', 'a-3']);
    });

    it('gives the turn to whoever waited longest since their last job, whatever the clock says', async () => {
      await add(newJob('a-1', ann), newJob('b-1', ben));
      // The clock goes back a day between the two.
      expect((await jobs.claimNext(at(24 * 60)))?.id).toBe('a-1');
      await done(id('a-1'));
      expect((await jobs.claimNext(at(0)))?.id).toBe('b-1');
      await done(id('b-1'));
      await add(newJob('b-2', ben), newJob('a-2', ann));
      expect(await claimAll()).toEqual(['a-2', 'b-2']);
    });

    it('records how a job ended, once', async () => {
      await add(newJob('job-1', ann));
      const end = { state: 'failed', exitCode: 1, finishedAt: at(5) } as const;
      expect(await jobs.finish(id('job-1'), end)).toBe(false);
      await claim();
      expect(await jobs.finish(id('job-1'), end)).toBe(true);
      expect(await jobs.finish(id('job-1'), { ...end, state: 'done', exitCode: 0 })).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'failed',
        startedAt: at(1),
        finishedAt: at(5),
        exitCode: 1,
      });
      expect(await jobs.listRunning()).toEqual([]);
      expect(await claim()).toBeUndefined();
    });

    it('records a job that ended without an exit code', async () => {
      await add(newJob('job-1', ann));
      await claim();
      await jobs.finish(id('job-1'), { state: 'done', exitCode: undefined, finishedAt: at(5) });
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'done',
        exitCode: undefined,
      });
    });

    it('counts the signs of life of a running job, and only of that one', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ben), newJob('job-3', ann));
      await claim();
      await claim();
      expect(await jobs.beat(id('job-1'))).toBe(true);
      expect(await jobs.beat(id('job-1'))).toBe(true);
      const running = await others.listRunning();
      expect([...running].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual([
        { id: id('job-1'), beat: 2 },
        { id: id('job-2'), beat: 0 },
      ]);
      expect(await jobs.beat(id('job-3'))).toBe(false);
      expect(await jobs.beat(id('missing'))).toBe(false);
      await done(id('job-1'));
      expect(await jobs.beat(id('job-1'))).toBe(false);
    });

    it('ends an abandoned job as failed, which lets the next one start', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann));
      await claim();
      expect(await others.failAbandoned({ id: id('job-1'), beat: 0 }, at(7))).toBe(true);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'failed',
        finishedAt: at(7),
        exitCode: undefined,
      });
      // The app that ran it turns out to be there after all: what it says comes too late.
      expect(await jobs.beat(id('job-1'))).toBe(false);
      expect(await done(id('job-1'))).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'failed' });
      expect(await claim()).toBe('job-2');
    });

    it('leaves a job alone that gave a sign of life in the meantime, or is not running', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann));
      await claim();
      const [seen] = await others.listRunning();
      await jobs.beat(id('job-1'));
      expect(seen && (await others.failAbandoned(seen, at(7)))).toBe(false);
      expect(await others.failAbandoned({ id: id('job-2'), beat: 0 }, at(7))).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'running' });
      expect(await jobs.find(ann, id('job-2'))).toMatchObject({ state: 'queued' });
    });

    it('forgets who asked when that account is deleted, and keeps the job', async () => {
      await add(newJob('job-1', ann, { requestedBy: helper }));
      await harness?.removeAccount(helper);
      expect(await jobs.claimNext(at(1))).toMatchObject({ id: 'job-1', requestedBy: undefined });
    });

    it('removes the jobs of a person who is deleted, waiting and running', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann), newJob('job-3', ben));
      await claim();
      await harness?.removePerson(ann);
      expect(await jobs.beat(id('job-1'))).toBe(false);
      expect(await done(id('job-1'))).toBe(false);
      expect(await claimAll()).toEqual(['job-3']);
    });

    it('does not share what it returns', async () => {
      const list = ['req-1'];
      await add(newJob('job-1', ann, { arguments: { approved: list } }));
      list.push('req-2');
      const job = await jobs.claimNext(at(1));
      (job?.arguments['approved'] as string[]).push('req-3');
      expect((await jobs.find(ann, id('job-1')))?.arguments).toEqual({ approved: ['req-1'] });
    });
  });
}
