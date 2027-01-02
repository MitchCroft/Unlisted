import {
  asAccountId,
  asJobId,
  asPersonId,
  type JobRepository,
  type NewJob,
  type PersonId,
  type Round,
  type ScheduledPerson,
  type ScheduleRepository,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one implementation. Everybody of `CONTRACT_PEOPLE` has finished the set-up. */
export interface ScheduleHarness {
  readonly repository: ScheduleRepository;
  /** The same, as another process of the app sees it. */
  readonly inAnotherProcess: ScheduleRepository;
  readonly jobs: JobRepository;
  /** Somebody whose set-up is not finished. */
  addUnfinished(personId: PersonId): Promise<void>;
  removePerson(personId: PersonId): Promise<void>;
  close(): Promise<void>;
}

export const owner = asAccountId('account-owner');
export const [ann, ben] = [asPersonId('person-ann'), asPersonId('person-ben')];
export const CONTRACT_PEOPLE = [ann, ben] as const;

const NOW = new Date('2027-03-02T10:00:00Z');
export const ROUND: Round = {
  ...{ minute: 600, begunOn: '2027-03-02', begunThatDay: 1, wroteNewOn: '2027-03-01' },
  ...{ jobId: undefined, behindSince: undefined },
};
const job = (id: string) =>
  ({ id: asJobId(id), kind: 'read_replies', requestedBy: owner, createdAt: NOW }) as const;
const at = (id: string): Round => ({ ...ROUND, jobId: asJobId(id) });

/** The behaviour every `ScheduleRepository` must have, whether a fake or a real database. */
export function describeScheduleRepositoryContract(
  implementation: string,
  createHarness: () => Promise<ScheduleHarness>,
): void {
  describe(`[schedule] ScheduleRepository contract: ${implementation}`, () => {
    let harness: ScheduleHarness | undefined;
    let schedule: ScheduleRepository;
    let others: ScheduleRepository;
    let jobs: JobRepository;

    beforeEach(async () => {
      harness = await createHarness();
      schedule = harness.repository;
      others = harness.inAnotherProcess;
      jobs = harness.jobs;
    });
    afterEach(async () => {
      await harness?.close();
      harness = undefined;
    });

    const find = async (personId: PersonId): Promise<ScheduledPerson | undefined> =>
      (await schedule.list()).find(({ id }) => id === personId);
    const end = async (id: string, failure?: 'cut-off'): Promise<void> => {
      const start = { id: asJobId(id), mark: 'mark-1' };
      await jobs.claimNext({ mark: 'mark-1', startedAt: NOW, except: [] });
      const how =
        failure === undefined ? { state: 'done' as const } : { state: 'failed' as const, failure };
      await jobs.finish(start, { ...how, exitCode: undefined, finishedAt: NOW });
    };

    it('has everybody whose set-up is finished, and nobody has a round at first', async () => {
      await harness?.addUnfinished(asPersonId('person-unfinished'));
      const nothing = { owner, stored: undefined, step: undefined, hasOpenJob: false };
      expect(await schedule.list()).toEqual([
        { id: ann, ...nothing },
        { id: ben, ...nothing },
      ]);
      expect(await schedule.howOften()).toBe('every-day');
      expect(await schedule.hasOpenStep()).toBe(false);
    });

    it('keeps a round for one person, with all that is in it', async () => {
      const round = { ...ROUND, behindSince: '2027-02-01', begunThatDay: 2 };
      expect(await schedule.save(ann, undefined, round)).toBe(true);
      const ofAnn = await find(ann);
      expect(ofAnn?.stored?.round).toEqual(round);
      expect((await find(ben))?.stored).toBeUndefined();
      expect(await others.list()).toEqual(await schedule.list());
      expect(await others.save(ann, ofAnn?.stored?.version, ROUND)).toBe(true);
      expect((await find(ann))?.stored?.round).toEqual(ROUND);
    });

    it('lets only the first of two change the same round', async () => {
      await schedule.save(ann, undefined, ROUND);
      const version = (await find(ann))?.stored?.version;
      expect(await others.save(ann, undefined, { ...ROUND, minute: 700 })).toBe(false);
      expect(await schedule.save(ann, version, { ...ROUND, minute: 701 }, job('job-1'))).toBe(true);
      expect(await others.save(ann, version, { ...ROUND, minute: 702 }, job('job-2'))).toBe(false);
      expect((await find(ann))?.stored?.round.minute).toBe(701);
      expect(await jobs.find(ann, asJobId('job-2'))).toBeUndefined();
    });

    it('queues the job with the round, as one of the schedule, and tells how it ended', async () => {
      expect(await schedule.save(ann, undefined, at('job-1'), job('job-1'))).toBe(true);
      expect(await jobs.find(ann, asJobId('job-1'))).toMatchObject({
        ...{ kind: 'read_replies', origin: 'schedule', state: 'queued', arguments: {} },
        ...{ requestedBy: owner, createdAt: NOW },
      });
      const step = { id: 'job-1', kind: 'read_replies' };
      expect(await find(ann)).toMatchObject({
        step: { ...step, state: 'queued', failure: undefined },
        hasOpenJob: true,
      });
      await end('job-1', 'cut-off');
      expect(await find(ann)).toMatchObject({
        step: { ...step, state: 'failed', failure: 'cut-off' },
        hasOpenJob: false,
      });
    });

    it('has one job of the schedule open in the whole app, whoever it is for, and changes nothing otherwise', async () => {
      await schedule.save(ann, undefined, at('job-1'), job('job-1'));
      expect(await others.hasOpenStep()).toBe(true);
      expect(await others.save(ben, undefined, at('job-2'), job('job-2'))).toBe(false);
      expect((await find(ben))?.stored).toBeUndefined();
      expect(await jobs.find(ben, asJobId('job-2'))).toBeUndefined();
      // Also while it runs.
      await jobs.claimNext({ mark: 'mark-1', startedAt: NOW, except: [] });
      expect(await others.save(ben, undefined, at('job-2'), job('job-2'))).toBe(false);
      // A change without a job does not wait.
      expect(await others.save(ben, undefined, ROUND)).toBe(true);
      await jobs.finish(
        { id: asJobId('job-1'), mark: 'mark-1' },
        { state: 'done', exitCode: 0, finishedAt: NOW },
      );
      expect(await schedule.hasOpenStep()).toBe(false);
      const version = (await find(ben))?.stored?.version;
      expect(await others.save(ben, version, at('job-2'), job('job-2'))).toBe(true);
    });

    it('asks for nothing beside a job that somebody asked for, and those are never held up', async () => {
      const pressed: NewJob = {
        ...{ id: asJobId('pressed'), personId: ann, kind: 'prepare', arguments: {} },
        ...{ requestedBy: owner, createdAt: NOW },
      };
      await jobs.add(pressed);
      expect(await find(ann)).toMatchObject({ hasOpenJob: true, step: undefined });
      expect(await schedule.hasOpenStep()).toBe(false);
      expect(await schedule.save(ann, undefined, at('job-1'), job('job-1'))).toBe(false);
      expect((await find(ann))?.stored).toBeUndefined();

      expect(await schedule.save(ben, undefined, at('job-2'), job('job-2'))).toBe(true);
      await jobs.add({ ...pressed, id: asJobId('pressed-2'), personId: ben });
      expect(await jobs.find(ben, asJobId('pressed-2'))).toMatchObject({ state: 'queued' });
      expect((await jobs.find(ben, asJobId('pressed-2')))?.origin).toBeUndefined();
    });

    it('has no step once the job is gone, and keeps the round', async () => {
      await schedule.save(ann, undefined, at('not-there'));
      expect(await find(ann)).toMatchObject({
        stored: { round: at('not-there') },
        step: undefined,
      });
    });

    it('never takes the job of another person for the step', async () => {
      await schedule.save(ben, undefined, at('job-1'), job('job-1'));
      await schedule.save(ann, undefined, at('job-1'));
      expect((await find(ann))?.step).toBeUndefined();
    });

    it('forgets somebody who is deleted, and saves nothing for them any more', async () => {
      await schedule.save(ann, undefined, ROUND);
      await harness?.removePerson(ann);
      expect((await schedule.list()).map(({ id }) => id)).toEqual([ben]);
      expect(await schedule.save(ann, undefined, at('job-1'), job('job-1'))).toBe(false);
      expect(await schedule.hasOpenStep()).toBe(false);
    });
  });
}
