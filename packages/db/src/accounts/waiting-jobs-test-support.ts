import { once, type EventEmitter } from 'node:events';
import { asAccountId, asJobId, asPersonId, type JobRepository, type NewJob } from '@unlisted/core';
import { expect } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import type { AppDatabase } from '../open-database.js';
import { seedPeople } from '../requests/test-support.js';
import { START } from '../test-support.js';
import { createAccountRepository } from './index.js';
import { PASSWORD_ONLY, entry } from './test-support.js';

/** For the tests of what becomes of the jobs of an account that is switched off. */

const id = (kind: number, number: number): string =>
  `${String(kind).padStart(8, '0')}-0000-4000-8000-${String(number).padStart(12, '0')}`;
export const owner = asAccountId(id(1, 1));
export const helper = asAccountId(id(1, 2));
/** The first two belong to `owner`, and the third one to `helper`. */
export const [zoe, kim, tom] = [1, 2, 3].map((number) => asPersonId(id(2, number))) as [
  ReturnType<typeof asPersonId>,
  ReturnType<typeof asPersonId>,
  ReturnType<typeof asPersonId>,
];
export const PEOPLE = [
  [zoe, owner],
  [kim, owner],
  [tom, helper],
] as const;

export const jobFor = (
  name: string,
  personId: NewJob['personId'],
  requestedBy = owner,
): NewJob => ({
  ...{ id: asJobId(name), personId, requestedBy, createdAt: START },
  ...{ kind: 'prepare', arguments: {} },
});

/** Claims what can start now, and says which jobs that were. */
export async function claimAll(jobs: JobRepository, mark: string): Promise<readonly string[]> {
  const claimed: string[] = [];
  for (;;) {
    const job = await jobs.claimNext({ mark, startedAt: START, except: [] });
    if (job === undefined) return claimed;
    claimed.push(job.id);
  }
}

const ROUNDS = 60;

/** A process that runs `claim-in-own-process.ts` on the same database. Only a test may start one. */
type OtherProcess = EventEmitter & { send(mark: string): boolean; kill(): boolean };

/**
 * Some times over, the other process takes up jobs in the moment in which this one switches off the account
 * that asked for two of them. Each of the two either runs or has ended, and never both or neither. Of every
 * ten rounds, one of them is surely first in two.
 */
export async function claimedWhileSwitchedOff(
  database: AppDatabase,
  child: OtherProcess,
): Promise<void> {
  const clock = { now: () => new Date() };
  const [accounts, jobs] = [
    createAccountRepository(database, clock),
    createJobRepository(database),
  ];
  try {
    await seedPeople(database, PEOPLE);
    expect(await once(child, 'message')).toEqual(['ready', undefined]);
    for (let round = 0; round < ROUNDS; round += 1) {
      const name = (each: string) => `${String(round)}-${each}`;
      const its = [jobFor(name('zoe'), zoe), jobFor(name('kim'), kim)];
      const other = jobFor(name('tom'), tom, helper);
      for (const job of [...its, other]) await jobs.add(job);
      const mark = name('mark');
      const switchOff = async (): Promise<void> => {
        expect(await accounts.disable(owner, PASSWORD_ONLY, entry())).toBe('changed');
      };
      const first = (['off', 'taken up'] as const)[round % 10];
      if (first === 'off') await switchOff();
      const answered = once(child, 'message');
      child.send(mark);
      if (first === 'taken up') await answered;
      // A little later each time, so that each of the two is the first one now and then.
      const until = performance.now() + (round % 20) / 5;
      while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
      if (first !== 'off') await switchOff();
      const [claimed] = (await answered) as [readonly string[]];
      expect(claimed).toContain(other.id);
      if (first !== undefined) expect(claimed).toHaveLength(first === 'off' ? 1 : 3);
      for (const job of its) {
        const isClaimed = claimed.includes(job.id);
        expect(await jobs.find(job.personId, job.id)).toMatchObject(
          isClaimed ? { state: 'running' } : { state: 'failed', failure: 'not-allowed' },
        );
      }
      for (const jobId of claimed) {
        const end = { state: 'done', exitCode: undefined, finishedAt: clock.now() } as const;
        expect(await jobs.finish({ id: asJobId(jobId), mark }, end)).toBe(true);
      }
      await accounts.enable(owner, entry());
      expect(await claimAll(jobs, 'nothing is left')).toEqual([]);
    }
  } finally {
    child.kill();
  }
}
