import { JobArgumentError, asAccountId, asJobId, asPersonId } from '@unlisted/core';
import type {
  AccountId,
  JobArguments,
  JobClaim,
  JobFailure,
  JobId,
  JobRepository,
  JobStart,
  NewJob,
  PersonId,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. */
export interface JobRepositoryHarness {
  readonly repository: JobRepository;
  /** The same queue, as another process of the app sees it. */
  readonly inAnotherProcess: JobRepository;
  removePerson(personId: PersonId): Promise<void>;
  removeAccount(accountId: AccountId): Promise<void>;
  /**
   * Makes the queue as it is now come back later, as when a database loses changes that it confirmed.
   */
  remember(): Promise<() => Promise<void>>;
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

/** One start of a job. The marks are given out by the tests, one for each job unless it matters. */
const start = (jobId: string, mark = 'mark-1'): JobStart => ({ id: id(jobId), mark });
const next = (more: Partial<JobClaim> = {}): JobClaim => ({
  mark: 'mark-1',
  startedAt: at(1),
  except: [],
  ...more,
});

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
    const claim = async (from = jobs, more: Partial<JobClaim> = {}): Promise<JobId | undefined> =>
      (await from.claimNext(next(more)))?.id;
    const done = (jobId: JobId): Promise<boolean> =>
      jobs.finish(start(jobId), { state: 'done', exitCode: 0, finishedAt: at(9) });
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
        arguments: { action: 'set-aside', letters: ['req-1a2b3c4d', 'req-1a2b3c4d:final-notice'] },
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

    it('lists the newest jobs of one person, whatever became of them', async () => {
      await add(
        newJob('job-1', ann, { createdAt: at(1) }),
        newJob('job-2', ann, { createdAt: at(3), kind: 'act' }),
        newJob('job-3', ann, { createdAt: at(2) }),
        newJob('job-4', ben, { createdAt: at(4) }),
      );
      await claim();
      const listed = await jobs.listNewest(ann, 10);
      expect(listed.map((job) => job.id)).toEqual(['job-2', 'job-3', 'job-1']);
      expect(listed[2]).toEqual(await jobs.find(ann, id('job-1')));
      expect(listed[2]).toMatchObject({ state: 'running', startedAt: at(1) });
      expect((await jobs.listNewest(ann, 2)).map((job) => job.id)).toEqual(['job-2', 'job-3']);
      expect(await jobs.listNewest(cleo, 10)).toEqual([]);
    });

    it('puts what was added last in front when the clock stood still', async () => {
      await add(newJob('job-b', ann), newJob('job-c', ann), newJob('job-a', ann));
      const listed = await jobs.listNewest(ann, 10);
      expect(listed.map((job) => job.id)).toEqual(['job-a', 'job-c', 'job-b']);
    });

    it('refuses an id that is taken', async () => {
      await add(newJob('job-1', ann));
      await expect(jobs.add(newJob('job-1', ben))).rejects.toThrow();
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ personId: ann });
    });

    it('has nothing to start while nothing waits', async () => {
      expect(await jobs.claimNext(next())).toBeUndefined();
      expect(await jobs.listRunning()).toEqual([]);
    });

    it('starts a job once, whoever asks', async () => {
      const job = newJob('job-1', ann, { arguments: { atMostForms: 5, atMostLetters: 20 } });
      await add(job);
      expect(await jobs.claimNext(next())).toEqual({
        ...job,
        state: 'running',
        startedAt: at(1),
        finishedAt: undefined,
        exitCode: undefined,
      });
      expect(await claim(others)).toBeUndefined();
      expect(await claim()).toBeUndefined();
      expect(await others.listRunning()).toEqual([{ ...start('job-1'), beat: 0 }]);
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
      expect(await claim(jobs, { startedAt: at(24 * 60) })).toBe('a-1');
      await done(id('a-1'));
      expect(await claim(jobs, { startedAt: at(0) })).toBe('b-1');
      await done(id('b-1'));
      await add(newJob('b-2', ben), newJob('a-2', ann));
      expect(await claimAll()).toEqual(['a-2', 'b-2']);
    });

    it('records how a job ended, once', async () => {
      await add(newJob('job-1', ann));
      const end = { state: 'failed', exitCode: 1, finishedAt: at(5), failure: 'upstream' } as const;
      expect(await jobs.finish(start('job-1'), end)).toBe(false);
      await claim();
      expect(await jobs.finish(start('job-1'), end)).toBe(true);
      expect(await jobs.finish(start('job-1'), { ...end, state: 'done', exitCode: 0 })).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'failed',
        startedAt: at(1),
        finishedAt: at(5),
        exitCode: 1,
        failure: 'upstream',
      });
      expect(await jobs.listRunning()).toEqual([]);
      expect(await claim()).toBeUndefined();
    });

    it('records a job that ended without an exit code', async () => {
      await add(newJob('job-1', ann));
      await claim();
      await jobs.finish(start('job-1'), { state: 'done', exitCode: undefined, finishedAt: at(5) });
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'done',
        exitCode: undefined,
        failure: undefined,
      });
    });

    it('counts the signs of life of a running job, and only of that one', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ben), newJob('job-3', ann));
      await claim();
      await claim();
      expect(await jobs.beat(start('job-1'))).toBe(true);
      expect(await jobs.beat(start('job-1'))).toBe(true);
      const running = await others.listRunning();
      expect([...running].sort((a, b) => (a.id < b.id ? -1 : 1))).toEqual([
        { ...start('job-1'), beat: 2 },
        { ...start('job-2'), beat: 0 },
      ]);
      expect(await jobs.beat(start('job-3'))).toBe(false);
      expect(await jobs.beat(start('missing'))).toBe(false);
      await done(id('job-1'));
      expect(await jobs.beat(start('job-1'))).toBe(false);
    });

    it('ends an abandoned job as failed, which lets the next one start', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann));
      await claim();
      expect(await others.failAbandoned({ ...start('job-1'), beat: 0 }, at(7), 'cut-off')).toBe(
        true,
      );
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({
        state: 'failed',
        finishedAt: at(7),
        exitCode: undefined,
        failure: 'cut-off',
      });
      // The app that ran it turns out to be there after all: what it says comes too late.
      expect(await jobs.beat(start('job-1'))).toBe(false);
      expect(await done(id('job-1'))).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'failed' });
      expect(await claim()).toBe('job-2');
    });

    it('leaves the people alone who are named', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ben), newJob('job-3', cleo));
      expect(await claim(jobs, { except: [ann, cleo] })).toBe('job-2');
      expect(await claim(jobs, { except: [ann, cleo] })).toBeUndefined();
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'queued' });
      expect(await claim(jobs, { except: [cleo] })).toBe('job-1');
    });

    it('saves the next job once more, and nothing about the queue changes', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ben), newJob('job-3', ann));
      const before = await jobs.find(ann, id('job-1'));
      for (let time = 0; time < 3; time += 1) expect(await jobs.tryToSave([])).toBe(true);
      expect(await others.find(ann, id('job-1'))).toEqual(before);
      expect(await others.listRunning()).toEqual([]);
      expect(await claim(others)).toBe('job-1');
      expect(await others.listRunning()).toEqual([{ ...start('job-1'), beat: 0 }]);
      expect(await jobs.tryToSave([])).toBe(true);
      expect(await claim()).toBe('job-2');
    });

    it('saves nothing once more when no job can start now', async () => {
      expect(await jobs.tryToSave([])).toBe(false);
      await add(newJob('job-1', ann), newJob('job-2', ann));
      expect(await jobs.tryToSave([ann])).toBe(false);
      await claim();
      await jobs.beat(start('job-1'));
      expect(await jobs.tryToSave([])).toBe(false);
      expect(await jobs.listRunning()).toEqual([{ ...start('job-1'), beat: 1 }]);
      await claimAll();
      await done(id('job-1'));
      await claimAll();
      expect(await jobs.tryToSave([])).toBe(false);
    });

    it('takes nothing from somebody whose start has another mark', async () => {
      await add(newJob('job-1', ann));
      await claim(jobs, { mark: 'mark-new' });
      const old = start('job-1', 'mark-old');
      expect(await jobs.beat(old)).toBe(false);
      expect(await jobs.finish(old, { state: 'done', exitCode: 0, finishedAt: at(5) })).toBe(false);
      expect(await jobs.failAbandoned({ ...old, beat: 0 }, at(5), 'cut-off')).toBe(false);
      expect(await jobs.listRunning()).toEqual([{ ...start('job-1', 'mark-new'), beat: 0 }]);
      expect(await jobs.beat(start('job-1', 'mark-new'))).toBe(true);
    });

    it('refuses the first start of a job when the database forgot it and started the job again', async () => {
      await add(newJob('job-1', ann));
      const bringBack = await harness?.remember();
      expect(await claim(jobs, { mark: 'mark-1' })).toBe('job-1');
      await bringBack?.();
      expect(await jobs.beat(start('job-1', 'mark-1'))).toBe(false);
      expect(await claim(others, { mark: 'mark-2' })).toBe('job-1');
      expect(await jobs.beat(start('job-1', 'mark-1'))).toBe(false);
      expect(await others.beat(start('job-1', 'mark-2'))).toBe(true);
    });

    it.each<[string, unknown]>([
      ['a sentence', { letters: ['Dear marker'] }],
      ['an address', { letters: ['marker@example.org'] }],
      ['a name', { approved: 'marker' }],
      ['something else', { note: 'marker' }],
    ])('refuses arguments with %s, whoever adds the job', async (_what, given) => {
      const adding = jobs.add(newJob('job-1', ann, { arguments: given as JobArguments }));
      await expect(adding).rejects.toThrow(JobArgumentError);
      await expect(adding).rejects.not.toThrow(/marker/);
      expect(await jobs.find(ann, id('job-1'))).toBeUndefined();
    });

    it('leaves a job alone that gave a sign of life in the meantime, or is not running', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann));
      await claim();
      const [seen] = await others.listRunning();
      await jobs.beat(start('job-1'));
      expect(seen && (await others.failAbandoned(seen, at(7), 'cut-off'))).toBe(false);
      expect(await others.failAbandoned({ ...start('job-2'), beat: 0 }, at(7), 'cut-off')).toBe(
        false,
      );
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'running' });
      expect(await jobs.find(ann, id('job-2'))).toMatchObject({ state: 'queued' });
    });

    it('does not end a job as abandoned that has ended since', async () => {
      await add(newJob('job-1', ann));
      await claim();
      const [seen] = await others.listRunning();
      await jobs.finish(start('job-1'), { state: 'done', exitCode: 0, finishedAt: at(5) });
      expect(seen && (await others.failAbandoned(seen, at(7), 'cut-off'))).toBe(false);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ state: 'done', finishedAt: at(5) });
    });

    it('forgets who asked when that account is deleted, and keeps the job', async () => {
      await add(newJob('job-1', ann, { requestedBy: helper }));
      await harness?.removeAccount(helper);
      expect(await jobs.claimNext(next())).toMatchObject({ id: 'job-1', requestedBy: undefined });
    });

    it('removes the jobs of a person who is deleted, waiting and running', async () => {
      await add(newJob('job-1', ann), newJob('job-2', ann), newJob('job-3', ben));
      await claim();
      await harness?.removePerson(ann);
      expect(await jobs.beat(start('job-1'))).toBe(false);
      expect(await done(id('job-1'))).toBe(false);
      expect(await claimAll()).toEqual(['job-3']);
    });

    /** Lets a job fail that is added now. */
    const failing = async (
      jobId: string,
      personId: PersonId,
      failure: JobFailure,
      minute = 5,
    ): Promise<void> => {
      await add(newJob(jobId, personId));
      await claim();
      const end = {
        state: 'failed',
        exitCode: undefined,
        finishedAt: at(minute),
        failure,
      } as const;
      expect(await jobs.finish(start(jobId), end)).toBe(true);
    };

    it('lists the jobs that failed until somebody was told, whoever asks', async () => {
      await failing('job-1', ann, 'upstream', 6);
      await failing('job-2', ann, 'folder', 5);
      await add(newJob('job-3', ben), newJob('job-4', ben), newJob('job-5', cleo));
      await claim();
      await others.failAbandoned({ ...start('job-3'), beat: 0 }, at(7), 'not-started');
      // Neither one that is done, nor one that runs or waits.
      await claimAll();
      await add(newJob('job-6', ann), newJob('job-7', ann));
      await claim();
      const all = [
        { id: 'job-2', personId: ann, failure: 'folder' },
        { id: 'job-1', personId: ann, failure: 'upstream' },
        { id: 'job-3', personId: ben, failure: 'not-started' },
      ];
      expect(await jobs.listUntold()).toEqual(all);
      expect(await others.listUntold()).toEqual(all);
      await jobs.markTold(id('job-1'), at(8));
      await others.markTold(id('job-1'), at(9));
      await jobs.markTold(id('missing'), at(9));
      expect(await others.listUntold()).toEqual([all[0], all[2]]);
      // It says nothing about the job itself.
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ failure: 'upstream' });
      await harness?.removePerson(ann);
      expect(await jobs.listUntold()).toEqual([all[2]]);
    });

    it('[schedule] knows a job that nobody asked for, in all that it returns', async () => {
      await add(newJob('job-1', ann, { origin: 'schedule' }), newJob('job-2', ben));
      expect(await jobs.claimNext(next())).toMatchObject({ id: 'job-1', origin: 'schedule' });
      expect(await jobs.claimNext(next({ mark: 'mark-2' }))).not.toHaveProperty('origin');
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ origin: 'schedule' });
      expect((await jobs.listNewest(ben, 5))[0]).not.toHaveProperty('origin');
      const end = { state: 'failed', exitCode: 1, finishedAt: at(5), failure: 'upstream' } as const;
      await jobs.finish(start('job-1'), end);
      await jobs.finish(start('job-2', 'mark-2'), { ...end, finishedAt: at(6) });
      expect(await jobs.listUntold()).toEqual([
        { id: 'job-1', personId: ann, failure: 'upstream', origin: 'schedule' },
        { id: 'job-2', personId: ben, failure: 'upstream' },
      ]);
    });

    it('[schedule] says when somebody was last told of the same failure of the schedule', async () => {
      const told = async (
        jobId: string,
        when: Date,
        failure: JobFailure = 'upstream',
        more: Partial<NewJob> = { origin: 'schedule' },
        personId = ann,
      ): Promise<void> => {
        await add(newJob(jobId, personId, more));
        await claim();
        await jobs.finish(start(jobId), {
          state: 'failed',
          exitCode: 1,
          finishedAt: at(5),
          failure,
        });
        await jobs.markTold(id(jobId), when);
      };
      const last = () => others.lastTold(ann, 'upstream', at(30));
      await told('pressed', at(20), 'upstream', {});
      await told('of-ben', at(20), 'upstream', { origin: 'schedule' }, ben);
      await told('other', at(20), 'folder');
      expect(await last()).toBeUndefined();
      await told('job-1', at(10));
      await told('job-2', at(8));
      // With a clock that was wrong.
      await told('later', at(31));
      expect(await last()).toEqual(at(10));
      await add(newJob('untold', ann, { origin: 'schedule' }));
      await claim();
      expect(await last()).toEqual(at(10));
    });

    it('[isolation-rule-6] keeps no other reason than one from the list', async () => {
      await failing('job-1', ann, 'marker of Ann' as JobFailure);
      expect(await jobs.find(ann, id('job-1'))).toMatchObject({ failure: 'other' });
      expect(await jobs.listUntold()).toEqual([{ id: 'job-1', personId: ann, failure: 'other' }]);
      await add(newJob('job-2', ann));
      await claim();
      await jobs.failAbandoned({ ...start('job-2'), beat: 0 }, at(7), 'marker' as JobFailure);
      expect(await jobs.find(ann, id('job-2'))).toMatchObject({ failure: 'other' });
    });

    it('has no reason for a job that is done, whatever is passed on', async () => {
      await add(newJob('job-1', ann));
      await claim();
      const end = { state: 'done', exitCode: 0, finishedAt: at(5), failure: 'other' } as const;
      await jobs.finish(start('job-1'), end);
      expect((await jobs.find(ann, id('job-1')))?.failure).toBeUndefined();
      expect(await jobs.listUntold()).toEqual([]);
    });

    it('does not share what it returns', async () => {
      const list = ['req-1a2b3c4d'];
      await add(newJob('job-1', ann, { arguments: { letters: list } }));
      list.push('req-2a2b3c4d');
      const job = await jobs.claimNext(next());
      (job?.arguments.letters as string[]).push('req-3a2b3c4d');
      expect((await jobs.find(ann, id('job-1')))?.arguments).toEqual({ letters: ['req-1a2b3c4d'] });
    });
  });
}
