import {
  asPracticeRound,
  isPracticeSignIn,
  type AuditEntry,
  type JobRepository,
  type PracticeEntry,
  type PracticeSwitch,
} from '@unlisted/core';
import type { FakeClock } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { entry, idOf } from '../audit/audit-repository-contract.js';
import { START } from '../test-support.js';
import { aJob, addJob, claimNow, endJob, owner } from './test-support.js';

/** What the suite needs from one implementation. Somebody is signed in, and no job waits. */
export interface PracticeHarness {
  readonly practice: PracticeSwitch;
  readonly jobs: JobRepository;
  /** What the switch goes by. It stands at `START`. */
  readonly clock: FakeClock;
  signIn(tokenHash: string): Promise<void>;
  countSessions(): Promise<number>;
  /** What stands in the audit trail. */
  entries(): Promise<readonly AuditEntry[]>;
  close(): Promise<void>;
}

export const ROUND = asPracticeRound('5b0e3a52-1c55-4d0a-9d3e-7f1a2b3c4d5e');
export const OTHER_ROUND = asPracticeRound('6c1f4b63-2d66-4e1b-8e4f-8a2b3c4d5e6f');
export const practiceEntry = <Action extends PracticeEntry['action']>(
  action: Action,
  name: string = action,
): PracticeEntry<Action> =>
  entry(name, {
    ...{ personId: undefined, accountId: owner, action, details: {} },
  }) as PracticeEntry<Action>;

/** So long after it was switched on is it switched off in these tests. */
const HOUR = 60 * 60_000;
const END = new Date(START.getTime() + HOUR);

/** As it stood in the audit trail of the copy. */
export const signedIn = (name: string, more: Partial<AuditEntry> = {}): AuditEntry => ({
  id: idOf(name),
  personId: undefined,
  accountId: owner,
  action: 'login-with-password',
  details: {},
  occurredAt: new Date(START.getTime() + 60_000),
  ...more,
});

/** The behaviour every `PracticeSwitch` must have, whether a fake or a real database. */
export function describePracticeSwitchContract(
  implementation: string,
  create: () => Promise<PracticeHarness>,
): void {
  describe(`[contract-tests] [practice-mode] PracticeSwitch: ${implementation}`, () => {
    let harness: PracticeHarness;
    let practice: PracticeSwitch;
    let jobs: JobRepository;
    beforeEach(async () => {
      harness = await create();
      ({ practice, jobs } = harness);
    });
    afterEach(() => harness.close());

    /** And then people practise for an hour. */
    const turnOn = async () => {
      const answer = await practice.switchOn(ROUND, practiceEntry('practice-mode-on'));
      if (answer === 'switched-on') harness.clock.advanceMs(HOUR);
      return answer;
    };
    const turnOff = (signIns: readonly AuditEntry[] = [], name?: string) =>
      practice.switchOff(ROUND, practiceEntry('practice-mode-off', name), signIns);
    /** Everything that the switch can change, for a comparison. */
    const everything = async () => ({
      state: await practice.read(),
      sessions: await harness.countSessions(),
      entries: await harness.entries(),
    });

    it('is off at first, and jobs run as always', async () => {
      expect(await practice.read()).toEqual({ is: 'off' });
      await addJob(jobs);
      expect(await jobs.tryToSave([])).toBe(true);
      expect(await claimNow(jobs)).toBe(aJob.id);
    });

    it('says which round it is and since when, ends every session, and writes down who did it', async () => {
      await harness.signIn('another');
      expect(await harness.countSessions()).toBe(2);
      expect(await turnOn()).toBe('switched-on');
      expect(await everything()).toEqual({
        state: { is: 'on', round: ROUND, since: START },
        sessions: 0,
        entries: [{ ...practiceEntry('practice-mode-on'), occurredAt: START }],
      });
    });

    it('lets no job start until it is off again', async () => {
      await turnOn();
      // Another process may still take one from a page. It waits.
      await addJob(jobs);
      expect(await claimNow(jobs)).toBeUndefined();
      expect(await jobs.tryToSave([])).toBe(false);
      expect(await jobs.find(aJob.personId, aJob.id)).toMatchObject({
        state: 'queued',
        startedAt: undefined,
      });
      await turnOff();
      expect(await claimNow(jobs)).toBe(aJob.id);
    });

    it('is refused while a job waits or runs, and changes nothing then', async () => {
      const before = await everything();
      await addJob(jobs);
      expect(await turnOn()).toBe('jobs-open');
      expect(await claimNow(jobs)).toBe(aJob.id);
      expect(await turnOn()).toBe('jobs-open');
      expect(await everything()).toEqual(before);
      await endJob(jobs);
      expect(await turnOn()).toBe('switched-on');
    });

    it('is switched on once: a second admin changes nothing', async () => {
      await turnOn();
      await harness.signIn('somebody who practises');
      const before = await everything();
      const second = practiceEntry('practice-mode-on', 'second');
      expect(await practice.switchOn(OTHER_ROUND, second)).toBe('on-already');
      expect(await practice.switchOn(ROUND, second)).toBe('on-already');
      expect(await everything()).toEqual(before);
    });

    it('goes off with the sign-ins of the copy, each once and with its own time', async () => {
      await turnOn();
      await harness.signIn('another process');
      const refused = signedIn('refused', {
        accountId: undefined,
        action: 'login-refused',
        details: { why: 'unknown-address', times: 2, minutes: 5 },
      });
      const own = signedIn('own');
      expect(await turnOff([own, refused, own])).toEqual({ leftOut: 0 });
      const after = await everything();
      expect(after).toMatchObject({ state: { is: 'off' }, sessions: 0 });
      expect(after.entries).toHaveLength(4);
      expect(after.entries).toEqual(
        expect.arrayContaining([
          own,
          refused,
          { ...practiceEntry('practice-mode-off'), occurredAt: END },
        ]),
      );
    });

    it('goes off only for the round that is on, and only once', async () => {
      expect(await turnOff([signedIn('too early')])).toBeUndefined();
      expect(await harness.entries()).toEqual([]);
      await turnOn();
      await harness.signIn('another process');
      const before = await everything();
      const other = practiceEntry('practice-mode-off', 'other');
      expect(await practice.switchOff(OTHER_ROUND, other, [signedIn('other')])).toBeUndefined();
      expect(await everything()).toEqual(before);
      expect(await turnOff([signedIn('own')])).toEqual({ leftOut: 0 });
      const after = await everything();
      // As when the answer to the first one was lost.
      expect(await turnOff([signedIn('own'), signedIn('late')], 'again')).toBeUndefined();
      expect(await everything()).toEqual(after);
    });

    it('takes nothing from the copy but sign-ins, and goes off all the same', async () => {
      await turnOn();
      const others: readonly AuditEntry[] = [
        signedIn('from before the app wrote down how', { action: 'login' }),
        signedIn('approved', { action: 'batch-approved', details: { letters: 3 } }),
        signedIn('about somebody', { personId: aJob.personId }),
        signedIn('typed', { details: { name: 'Synthetic Name' } }),
        signedIn('unknown', { action: 'Synthetic Name' }),
        signedIn('no time', { occurredAt: new Date(Number.NaN) }),
        signedIn('a time that could not be read', { occurredAt: undefined as unknown as Date }),
        { ...signedIn('no id'), id: 'somebody@example.org' as AuditEntry['id'] },
      ];
      const time = { since: START, now: END };
      expect(others.filter((each) => isPracticeSignIn(each, time))).toEqual([]);
      const good = signedIn('good');
      expect(isPracticeSignIn(good, time)).toBe(true);
      expect(await turnOff([...others, good])).toEqual({ leftOut: others.length });
      const ids = (await harness.entries()).map(({ id }) => id);
      expect(ids.sort()).toEqual(
        [idOf('practice-mode-on'), idOf('practice-mode-off'), good.id].sort(),
      );
      expect(await practice.read()).toEqual({ is: 'off' });
    });

    it('takes only sign-ins from the time of this round, and goes off all the same', async () => {
      // The round does not begin with the clock of these tests, so that a mistake there shows too.
      harness.clock.advanceMs(HOUR);
      const since = harness.clock.now();
      await turnOn();
      const now = harness.clock.now();
      const at = (name: string, time: Date | number): AuditEntry =>
        signedIn(name, { occurredAt: new Date(time) });
      const good = [at('first moment', since), at('last moment', now)];
      const others = [
        // Postgres has no place for the first and the last of these.
        at('the earliest time there is', -8_640_000_000_000_000),
        at('long before', 0),
        at('just before', since.getTime() - 1),
        at('just after now', now.getTime() + 1),
        at('the year 10001', Date.UTC(10_001, 0, 1)),
        at('the latest time there is', 8_640_000_000_000_000),
      ];
      expect(await turnOff([...others, ...good])).toEqual({ leftOut: others.length });
      expect(await practice.read()).toEqual({ is: 'off' });
      const entries = await harness.entries();
      expect(entries).toHaveLength(4);
      expect(entries).toEqual(expect.arrayContaining(good));
    });

    // The copy has the entries from before it was made, too.
    it('leaves an entry alone that is there already', async () => {
      await turnOn();
      const again = { ...signedIn('any'), id: idOf('practice-mode-on') };
      expect(await turnOff([again])).toEqual({ leftOut: 0 });
      expect(await harness.entries()).toContainEqual({
        ...practiceEntry('practice-mode-on'),
        occurredAt: START,
      });
      expect(await harness.entries()).toHaveLength(2);
    });

    it('takes more sign-ins than one statement can hold', async () => {
      await turnOn();
      const many = Array.from({ length: 1_203 }, (_, i) => signedIn(`sign-in ${String(i)}`));
      expect(await turnOff(many)).toEqual({ leftOut: 0 });
      expect(await harness.entries()).toHaveLength(1_205);
    });

    it('changes all of it or nothing', async () => {
      const before = await everything();
      const refused = { ...practiceEntry('practice-mode-on'), details: { name: 'Synthetic' } };
      await expect(practice.switchOn(ROUND, refused as never)).rejects.toThrow();
      expect(await everything()).toEqual(before);
      await turnOn();
      await harness.signIn('another process');
      const on = await everything();
      // The entry of the switch itself has an id that is taken.
      const taken = practiceEntry('practice-mode-off', 'practice-mode-on');
      await expect(practice.switchOff(ROUND, taken, [signedIn('own')])).rejects.toThrow();
      expect(await everything()).toEqual(on);
    });
  });
}
