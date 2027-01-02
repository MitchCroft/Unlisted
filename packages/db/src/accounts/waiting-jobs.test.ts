import { asJobId, type JobRepository } from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { changes, storedOf } from '../requests/request-repository-contract.js';
import { createRequestRepository } from '../requests/index.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { createSendingRepository } from '../sendings/index.js';
import * as sent from '../sendings/sending-repository-contract.js';
import { START } from '../test-support.js';
import { createAccountRepository } from './index.js';
import { PASSWORD_ONLY, entry, nobody, refusedEntry } from './test-support.js';
import {
  PEOPLE,
  claimAll,
  helper,
  jobFor,
  kim,
  owner,
  tom,
  zoe,
} from './waiting-jobs-test-support.js';

const LATER = new Date(START.getTime() + 60_000);
const NOT_ALLOWED = { state: 'failed', failure: 'not-allowed', finishedAt: LATER };

/** Both in one: two processes at the same moment are in `waiting-jobs-two-processes.test.ts`. */
describe.each(testDatabases())(
  '[admin-role] the jobs of an account that is switched off, on %s',
  (_name, open) => {
    let database: SqliteAppDatabase;
    let jobs: JobRepository;
    let logger: RecordingLogger;
    const clock = new FakeClock(LATER);
    const accounts = () => createAccountRepository(database, clock, logger);
    beforeEach(async () => {
      database = await open();
      jobs = createJobRepository(database);
      logger = new RecordingLogger();
    });
    afterEach(() => database.close());
    const jobNamed = (personId: typeof zoe, name: string) => jobs.find(personId, asJobId(name));
    const untold = async () => (await jobs.listUntold()).map(({ id }) => id).sort();

    it('end in that step if they wait, and no other job does', async () => {
      await seedPeople(database, PEOPLE);
      for (const [name, state] of [
        ['done', 'done'],
        ['failed', 'failed'],
      ] as const) {
        await jobs.add(jobFor(name, zoe));
        expect(await claimAll(jobs, name)).toEqual([name]);
        const end = { exitCode: undefined, finishedAt: START };
        await jobs.finish(
          { id: asJobId(name), mark: name },
          state === 'done' ? { ...end, state } : { ...end, state, failure: 'upstream' },
        );
      }
      await jobs.markTold(asJobId('failed'), START);
      await jobs.add(jobFor('running', zoe));
      expect(await claimAll(jobs, 'mark')).toEqual(['running']);
      await jobs.add(jobFor('waiting', zoe));
      // Somebody else asked for this one, for the same person.
      await jobs.add(jobFor('of-helper', zoe, helper));
      await jobs.add(jobFor('waiting-too', kim));
      await jobs.add(jobFor('of-another', tom, helper));
      const others = async () => [
        ...(await jobs.listNewest(zoe, 9)).filter(({ id }) => id !== 'waiting'),
        ...(await jobs.listNewest(tom, 9)),
      ];
      const before = await others();

      expect(await accounts().disable(owner, PASSWORD_ONLY, entry())).toBe('changed');
      expect(await jobNamed(zoe, 'waiting')).toMatchObject(NOT_ALLOWED);
      expect(await jobNamed(kim, 'waiting-too')).toMatchObject(NOT_ALLOWED);
      expect(before).toHaveLength(5);
      expect(await others()).toEqual(before);
      // Whoever still looks after the person is told, as of every other job that failed.
      expect(await untold()).toEqual(['waiting', 'waiting-too']);

      expect(await accounts().enable(owner, entry())).toBe('changed');
      expect(await claimAll(jobs, 'on again')).toEqual(['of-another']);
      const end = { state: 'done', exitCode: undefined, finishedAt: LATER } as const;
      expect(await jobs.finish({ id: asJobId('running'), mark: 'mark' }, end)).toBe(true);
      expect(await claimAll(jobs, 'on again')).toEqual(['of-helper']);
    });

    it('wait as before when nothing was changed', async () => {
      await seedPeople(database, PEOPLE);
      await database.db.update(database.schema.account).set({ role: 'admin' });
      await jobs.add(jobFor('waiting', zoe));
      const before = await jobNamed(zoe, 'waiting');
      const disable = (by = entry(), whom = owner) => accounts().disable(whom, PASSWORD_ONLY, by);
      expect(await disable(entry(undefined, { accountId: nobody }))).toBe('not-allowed');
      expect(await disable(entry(), nobody)).toBe('no-such-account');
      expect(await accounts().enable(owner, entry())).toBe('unchanged');
      await expect(disable(refusedEntry())).rejects.toThrow();
      expect(await jobNamed(zoe, 'waiting')).toEqual(before);
      expect(logger.entries).toEqual([]);
    });

    it('do not run later either if they came in just as it was switched off', async () => {
      await seedPeople(database, PEOPLE);
      await accounts().disable(owner, PASSWORD_ONLY, entry());
      // The request was let in a moment before.
      await jobs.add(jobFor('late', zoe));
      await jobs.add(jobFor('of-helper', zoe, helper));
      await accounts().enable(owner, entry());
      expect(await jobNamed(zoe, 'late')).toMatchObject(NOT_ALLOWED);
      expect(await claimAll(jobs, 'on again')).toEqual(['of-helper']);
    });

    it('[failure-contract] are in the log with how many they were, and nothing about anybody', async () => {
      await seedPeople(database, PEOPLE);
      await accounts().disable(helper, PASSWORD_ONLY, entry());
      expect(logger.entries).toEqual([]);
      await jobs.add(jobFor('waiting', zoe));
      await jobs.add(jobFor('waiting-too', kim));
      await accounts().disable(owner, PASSWORD_ONLY, entry());
      expect(logger.entries).toEqual([
        {
          level: 'warn',
          message: 'Jobs did not start: the account that asked for them was switched off',
          fields: { jobs: 2 },
        },
      ]);
    });

    it('[review-approve] leave no letter in doubt and no approval that counts later', async () => {
      await seedPeople(database, sent.SENDING_PEOPLE);
      await database.db.update(database.schema.person).set({ profileVersion: sent.VERSION });
      const [requests, sendings] = [
        createRequestRepository(database),
        createSendingRepository(database, clock),
      ];
      await requests.save(sent.ann, '', changes({ waiting: sent.WAITING }));
      const approve = async (number: number) => {
        const { lettersVersion } = await storedOf(requests, sent.ann);
        const approval = sent.approvalOf(number, lettersVersion);
        return sendings.approve(approval, sent.jobOf(number), sent.approvedEntry());
      };
      expect(await approve(1)).toEqual({ result: 'approved' });
      await accounts().disable(sent.owner, PASSWORD_ONLY, entry());
      await accounts().enable(sent.owner, entry());

      expect(await jobs.find(sent.ann, sent.jobOf(1).id)).toMatchObject(NOT_ALLOWED);
      expect(await claimAll(jobs, 'mark')).toEqual([]);
      const begin = await sent.beginOf(sendings, 1);
      expect(await sendings.begin(sent.ann, sent.send(1), begin)).toBe(false);
      expect(await sendings.listInDoubt(sent.ann)).toEqual([]);
      expect(await sendings.listTries(sent.ann, new Date(0))).toEqual([]);
      expect((await storedOf(requests, sent.ann)).waiting).toHaveLength(sent.WAITING.length);
      // Only what somebody approves again goes.
      expect(await approve(2)).toEqual({ result: 'approved' });
      expect(await claimAll(jobs, 'mark')).toEqual([sent.jobOf(2).id]);
      expect((await sendings.find(sent.ann, sent.send(1)))?.ended).toMatchObject({
        mayHaveGone: 'none',
      });
    });
  },
);
