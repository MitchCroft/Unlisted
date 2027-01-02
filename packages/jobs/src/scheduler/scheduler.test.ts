import {
  asJobId,
  asPersonId,
  JOB_KINDS,
  type JobFailure,
  type ScheduleRepository,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { A_MOMENT, ann, ben, CONNECTED, owner, ScheduleWorld, untilTold } from './test-support.js';

const MINUTE = 60_000;

/** Ann and, when asked for, Ben, whom the schedule saw on the first of March. */
async function world(
  who: Parameters<ScheduleWorld['addPerson']>[1] = {},
  { withRunner = true } = {},
): Promise<ScheduleWorld> {
  const its = new ScheduleWorld();
  await its.addPerson(ann, who);
  its.startScheduler();
  if (withRunner) its.startRunner();
  await its.timers.advance(A_MOMENT);
  return its;
}

const changePlace = async ({ people }: ScheduleWorld, place: string): Promise<unknown> =>
  people.putInPlace(ann, (await people.find(ann))?.profileVersion ?? 0, place);

const failsWith = (failure: JobFailure) => () => ({ outcome: 'failed', failure }) as const;

describe('[schedule] the daily round', () => {
  it('does nothing on the day on which it first sees somebody, and then looks and writes reminders each day', async () => {
    const its = await world();
    await its.goTo('2027-03-01T23:00:00Z');
    expect(its.ranSince()).toEqual([]);
    for (const day of ['02', '03', '04']) {
      await its.goTo(`2027-03-${day}T07:59:00Z`);
      expect(its.ranSince()).toEqual([]);
      await its.goTo(`2027-03-${day}T20:00:00Z`);
      expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann chase']);
      await its.goTo(`2027-03-${day}T23:30:00Z`);
      expect(its.ranSince()).toEqual([]);
    }
  });

  it('writes to new companies once a week in place of the reminders alone', async () => {
    const its = await world();
    const second: string[] = [];
    for (let day = 2; day <= 16; day += 1) {
      await its.goTo(`2027-03-${String(day).padStart(2, '0')}T20:00:00Z`);
      second.push(its.ranSince()[1]?.replace('person-ann ', '') ?? 'nothing');
    }
    expect(second.flatMap((kind, index) => (kind === 'prepare' ? [index + 2] : []))).toEqual([
      8, 15,
    ]);
    expect(new Set(second)).toEqual(new Set(['chase', 'prepare']));
  });

  it('asks for no job that sends, so nothing goes out by itself', async () => {
    const its = await world();
    await its.goTo('2027-03-08T20:00:00Z');
    const jobs = await its.jobs.listNewest(ann, 10);
    expect(
      jobs.map(({ kind, origin, requestedBy, arguments: about }) => [
        kind,
        origin,
        requestedBy,
        about,
      ]),
    ).toEqual([
      ['prepare', 'schedule', owner, {}],
      ['read_replies', 'schedule', owner, {}],
    ]);
  });

  it('is one round after the app was off for two weeks, and it comes at once', async () => {
    const its = await world();
    await its.goTo('2027-03-15T03:00:00Z');
    await its.timers.advance(10 * MINUTE);
    expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann prepare']);
    await its.goTo('2027-03-15T20:00:00Z');
    expect(its.ranSince()).toEqual([]);
  });

  it('starts nothing on a day on which the clock went back, says so once, and goes on the day after', async () => {
    const its = await world();
    await its.goTo('2031-06-01T20:00:00Z');
    expect(its.ranSince()).toHaveLength(2);
    await its.goTo('2027-03-02T20:00:00Z');
    await its.goTo('2027-03-02T23:00:00Z');
    expect(its.ranSince()).toEqual([]);
    const warnings = its.logger.entries.filter(({ level }) => level === 'warn');
    expect(warnings.map(({ fields }) => fields)).toEqual([
      { problemCode: 'JOB-12', today: '2027-03-02' },
    ]);
    await its.goTo('2027-03-03T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann prepare']);
  });
});

describe('[schedule] reminders come only after a look that got to its end', () => {
  it.each(['cut-off', 'upstream', 'app-stopped', 'took-too-long', 'other'] as const)(
    'ends the round when the look failed with %s, and does not do it again that day',
    async (failure) => {
      const its = await world();
      its.ends.set('read_replies', failsWith(failure));
      // Also letters to new companies would be due.
      await its.goTo('2027-03-08T20:00:00Z');
      await its.timers.advance(30 * MINUTE);
      expect(its.ranSince()).toEqual(['person-ann read_replies']);
      its.ends.clear();
      await its.goTo('2027-03-09T20:00:00Z');
      expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann prepare']);
    },
  );

  it.each(['wrong-password', 'mailbox-not-read', 'server-not-usable'] as const)(
    'asks for no reminders after %s, and once a week for letters to new companies',
    async (failure) => {
      const its = await world();
      its.ends.set('read_replies', failsWith(failure));
      await its.goTo('2027-03-02T20:00:00Z');
      expect(its.ranSince()).toEqual(['person-ann read_replies']);
      await its.goTo('2027-03-08T20:00:00Z');
      expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann prepare']);
    },
  );

  it('writes nothing with a look that began before midnight', async () => {
    const its = await world({}, { withRunner: false });
    // At 23:59, because the app was off until then.
    await its.goTo('2027-03-02T23:58:30Z');
    its.startRunner();
    its.ends.set('read_replies', async () => {
      await new Promise<void>((resolve) => its.timers.after(5 * MINUTE, resolve));
      return { outcome: 'done', exitCode: 0 };
    });
    await its.timers.advance(10 * MINUTE);
    expect(its.ranSince()).toEqual(['person-ann read_replies']);
    expect(its.said()).toContain('The daily round of a person is over: its day is over');
  });
});

describe('[schedule] for whom a round does what', () => {
  it('only looks for somebody who has not agreed', async () => {
    const its = await world({ consent: false });
    await its.goTo('2027-03-08T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann read_replies']);
  });

  it('writes reminders for somebody who sends by hand, without a look', async () => {
    const its = await world({ mailbox: false });
    await its.people.rememberByHand(ann, true);
    await its.goTo('2027-03-02T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann chase']);
    await its.goTo('2027-03-08T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann prepare']);
  });

  it('asks only for letters to new companies while the mailbox is not connected', async () => {
    const its = await world();
    await its.people.rememberByHand(ann, true);
    its.mailboxes.set(ann, [{ ...CONNECTED, secretState: 'reconnect' }]);
    await its.goTo('2027-03-02T20:00:00Z');
    expect(its.ranSince()).toEqual([]);
    await its.goTo('2027-03-08T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann prepare']);
  });

  const waits: readonly (readonly [
    string,
    (its: ScheduleWorld) => unknown,
    (its: ScheduleWorld) => unknown,
  ])[] = [
    [
      'the owner may not manage the person, or their account is disabled',
      (its) => its.people.setActive(owner, false),
      (its) => its.people.setActive(owner, true),
    ],
    [
      'nobody has said yet whether some letters went',
      (its) => its.inDoubt.set(ann, 'open'),
      (its) => its.inDoubt.set(ann, 'cannot-tell'),
    ],
    [
      'the jobs of the person are stopped',
      (its) => its.onHold.add(ann),
      (its) => its.onHold.delete(ann),
    ],
    [
      'there are no letters for the place',
      (its) => changePlace(its, 'elsewhere'),
      (its) => changePlace(its, 'uk'),
    ],
  ];
  it.each(waits)(
    'waits while %s, says so once, and comes when that is over',
    async (why, begin, end) => {
      const its = await world();
      await begin(its);
      await its.goTo('2027-03-02T20:00:00Z');
      await its.timers.advance(60 * MINUTE);
      expect(its.ranSince()).toEqual([]);
      expect(its.said()).toEqual([`The daily round of a person waits: ${why}`]);
      await end(its);
      await its.timers.advance(11 * MINUTE);
      expect(its.ranSince()[0]).toBe('person-ann read_replies');
    },
  );

  it.each(waits)('ends a round that is on when %s', async (why, begin) => {
    const its = await world();
    its.ends.set('read_replies', async () => {
      await begin(its);
      return { outcome: 'done', exitCode: 0 };
    });
    await its.goTo('2027-03-02T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann read_replies']);
    expect(its.said()).toContain(`The daily round of a person is over: ${why}`);
  });

  it('leaves somebody alone whose set-up is not finished', async () => {
    const its = await world({ setUp: false });
    await its.goTo('2027-03-20T20:00:00Z');
    expect(its.ranSince()).toEqual([]);
    expect(its.schedule.roundOf(ann)).toBeUndefined();
  });
});

describe('[schedule] people take turns, and nobody waits behind the rounds of others', () => {
  const many = Array.from({ length: 200 }, (_, index) =>
    asPersonId(`person-${String(index).padStart(3, '0')}`),
  );

  it('has one job of the schedule open at any time, also when 200 people are due at once', async () => {
    const its = new ScheduleWorld();
    for (const id of many) await its.addPerson(id);
    const scheduler = its.startScheduler();
    await its.timers.advance(A_MOMENT);
    await its.goTo('2027-03-05T20:00:00Z');
    const open = async (): Promise<number> =>
      (await Promise.all(many.map((id) => its.jobs.hasOpenJobs(id)))).filter(Boolean).length;
    expect(await open()).toBe(1);

    // Somebody else presses a button, and one place to run jobs is free for that.
    const slow = untilTold();
    its.ends.set('read_replies', slow.run);
    its.startRunner();
    await its.timers.advance(10_000);
    expect(its.ranSince()).toEqual([expect.stringMatching(/ read_replies$/)]);
    await its.press(asPersonId('person-199'), 'prepare', 'pressed');
    await its.timers.advance(10_000);
    expect(its.ranSince()).toEqual(['person-199 prepare']);

    slow.end();
    await its.timers.advance(60 * MINUTE);
    const began = its.ranSince().filter((each) => each.endsWith('read_replies'));
    // Each of them once, whoever it was.
    expect(new Set(began).size).toBe(began.length);
    expect(began.length).toBeGreaterThan(100);
    await scheduler.stop();
  });

  it('spreads the rounds of many over the day', async () => {
    const its = new ScheduleWorld();
    for (const id of many) await its.addPerson(id);
    its.startScheduler();
    await its.timers.advance(A_MOMENT);
    const hours = new Map<number, number>();
    for (const id of many) {
      const hour = Math.floor((its.schedule.roundOf(id)?.minute ?? 0) / 60);
      hours.set(hour, (hours.get(hour) ?? 0) + 1);
    }
    expect([...hours.keys()].sort((a, b) => a - b)).toEqual([
      8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
    expect(Math.max(...hours.values())).toBeLessThan(40);
  });

  it('never has two jobs of one person at once, and waits for the one that somebody asked for', async () => {
    const its = await world();
    const pressed = untilTold();
    its.ends.set('send_approved', pressed.run);
    await its.press(ann, 'send_approved', 'pressed');
    await its.goTo('2027-03-02T20:00:00Z');
    await its.timers.advance(10 * MINUTE);
    expect(its.ranSince()).toEqual(['person-ann send_approved']);
    // Nothing of it waits either, so others have their turn.
    expect(await its.schedule.hasOpenStep()).toBe(false);
    pressed.end();
    await its.timers.advance(A_MOMENT);
    expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann chase']);
    expect(its.overlapped).toBe(false);
  });
});

describe('[schedule] a round that was cut off', () => {
  /** A process that ends after so many changes of the database, without knowing what came of the last one. */
  const diesAfter = (its: ScheduleWorld, saves: number): ScheduleRepository => {
    let left = saves;
    const never = new Promise<never>(() => undefined);
    return {
      howOften: () => (left <= 0 ? never : its.schedule.howOften()),
      hasOpenStep: () => (left <= 0 ? never : its.schedule.hasOpenStep()),
      list: () => (left <= 0 ? never : its.schedule.list()),
      save: async (...given) => {
        if (left <= 0) return never;
        left -= 1;
        const isSaved = await its.schedule.save(...given);
        return left === 0 ? never : isSaved;
      },
    };
  };

  it.each([1, 2, 3, 4])(
    'is gone on with by the next process after %i saved steps, and no job is asked for twice',
    async (saves) => {
      const its = new ScheduleWorld();
      await its.addPerson(ann);
      its.startRunner();
      its.startScheduler(diesAfter(its, saves));
      await its.timers.advance(A_MOMENT);
      await its.goTo('2027-03-02T20:00:00Z');
      its.startScheduler();
      await its.timers.advance(A_MOMENT);
      await its.goTo('2027-03-02T23:00:00Z');
      expect(its.ranSince()).toEqual(
        // Who was not seen before is first seen on that day, when the process died before that was saved.
        ['person-ann read_replies', 'person-ann chase'],
      );
      expect(its.schedule.roundOf(ann)).toMatchObject({ begunOn: '2027-03-02', jobId: undefined });
    },
  );

  it('ends when its job is gone, as after a backup was put back, and the next one begins with a look', async () => {
    const its = await world({}, { withRunner: false });
    await its.goTo('2027-03-02T20:00:00Z');
    expect(its.schedule.roundOf(ann)?.jobId).toBeDefined();
    its.jobs.removePerson(ann);
    await its.timers.advance(A_MOMENT);
    expect(its.schedule.roundOf(ann)).toMatchObject({ begunOn: '2027-03-02', jobId: undefined });
    its.startRunner();
    await its.goTo('2027-03-03T20:00:00Z');
    expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann chase']);
  });

  it('asks for each job once with two processes on one database', async () => {
    const its = new ScheduleWorld();
    await its.addPerson(ann);
    await its.addPerson(ben);
    const all = [its.startScheduler(), its.startScheduler()];
    its.startRunner();
    await its.timers.advance(A_MOMENT);
    await its.goTo('2027-03-02T20:00:00Z');
    await its.timers.advance(5 * MINUTE);
    expect([...its.ranSince()].sort()).toEqual([
      ...['person-ann chase', 'person-ann read_replies'],
      ...['person-ben chase', 'person-ben read_replies'],
    ]);
    await Promise.all(all.map((each) => each.stop()));
  });

  it('asks for nothing more after the app was told to stop, and leaves no timer behind', async () => {
    const its = new ScheduleWorld();
    await its.addPerson(ann);
    const scheduler = its.startScheduler();
    await its.timers.advance(A_MOMENT);
    await scheduler.stop();
    expect(its.timers.count).toBe(0);
    await its.goTo('2027-03-02T20:00:00Z');
    expect(await its.jobs.listNewest(ann, 5)).toEqual([]);
    scheduler.start();
    expect(its.timers.count).toBe(0);
  });
});

describe('[schedule] what goes wrong', () => {
  it('holds up nobody else when one person cannot be read, and says it once', async () => {
    const its = await world();
    await its.addPerson(ben);
    await its.timers.advance(A_MOMENT);
    its.people.makeUnreadable(ann);
    await its.goTo('2027-03-02T20:00:00Z');
    await its.timers.advance(60 * MINUTE);
    expect(its.ranSince()).toEqual(['person-ben read_replies', 'person-ben chase']);
    const warnings = its.logger.entries.filter(({ level }) => level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ fields: { personId: ann } });
  });

  it('goes on when the database answers again, and says once that it did not', async () => {
    const its = new ScheduleWorld();
    await its.addPerson(ann);
    its.startRunner();
    let isAway = false;
    its.startScheduler({
      howOften: () => its.schedule.howOften(),
      hasOpenStep: () => its.schedule.hasOpenStep(),
      list: () =>
        isAway ? Promise.reject(new Error('marker-of-the-driver')) : its.schedule.list(),
      save: (...given) => its.schedule.save(...given),
    });
    await its.timers.advance(A_MOMENT);
    isAway = true;
    await its.goTo('2027-03-02T20:00:00Z');
    await its.timers.advance(10 * MINUTE);
    const warnings = its.logger.entries.filter(({ level }) => level === 'warn');
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.fields).toMatchObject({ problemCode: 'JOB-12' });
    isAway = false;
    await its.timers.advance(A_MOMENT);
    expect(its.ranSince()).toEqual(['person-ann read_replies', 'person-ann chase']);
  });

  it('says in the log what happened to whom by id, without anything about the person', async () => {
    const its = await world();
    await its.goTo('2027-03-02T20:00:00Z');
    expect(its.said()).toEqual([
      'The daily round asked for a job',
      'The daily round asked for a job',
      'The daily round of a person is over: there is nothing more to do',
    ]);
    for (const text of ['Made', 'example.org']) expect(its.logger.contains(text)).toBe(false);
  });
});

describe('[schedule] the jobs of the schedule in the queue', () => {
  it.each(JOB_KINDS.filter((kind) => !['read_replies', 'prepare', 'chase'].includes(kind)))(
    'never runs %s, whatever is stored',
    async (kind) => {
      const its = await world();
      await its.jobs.add({
        ...{ id: asJobId('made-up'), personId: ann, kind, arguments: {} },
        ...{ requestedBy: owner, createdAt: its.clock.now(), origin: 'schedule' },
      });
      await its.timers.advance(A_MOMENT);
      expect(its.ranSince()).toEqual([]);
      const [job] = await its.jobs.listNewest(ann, 1);
      expect(job).toMatchObject({ state: 'failed', failure: 'not-started' });
    },
  );

  it('asks for the rights again when a job starts', async () => {
    const its = await world({}, { withRunner: false });
    await its.goTo('2027-03-02T20:00:00Z');
    its.people.setActive(owner, false);
    its.startRunner();
    await its.timers.advance(A_MOMENT);
    expect(its.ranSince()).toEqual([]);
    const [job] = await its.jobs.listNewest(ann, 1);
    expect(job).toMatchObject({ state: 'failed', failure: 'not-allowed' });
  });
});

describe('[schedule] telling people that a round failed', () => {
  /** The days on which somebody was told, when each round fails like this. */
  const toldOn = async (
    its: ScheduleWorld,
    days: number,
    failureOn: (day: number) => JobFailure,
  ): Promise<readonly number[]> => {
    const told: number[] = [];
    for (let day = 2; day < 2 + days; day += 1) {
      its.ends.set('read_replies', failsWith(failureOn(day)));
      await its.goTo(`2027-03-${String(day).padStart(2, '0')}T20:00:00Z`);
      if (its.raised.splice(0).length > 0) told.push(day);
    }
    return told;
  };

  it('says the same thing once a week, and another thing at once', async () => {
    const its = await world({ consent: false });
    expect(await toldOn(its, 16, () => 'mailbox-not-read')).toEqual([2, 9, 16]);
    const other = await world({ consent: false });
    expect(
      await toldOn(other, 5, (day) => (day === 4 ? 'wrong-password' : 'mailbox-not-read')),
    ).toEqual([2, 4]);
  });

  it('says it with every job that somebody asked for, and that this one came by itself', async () => {
    const its = await world({ consent: false });
    its.ends.set('read_replies', failsWith('mailbox-not-read'));
    await its.goTo('2027-03-02T20:00:00Z');
    const payloads = (): unknown[] => its.raised.splice(0).map(({ happened }) => happened.payload);
    expect(payloads()).toEqual([{ reason: 'mailbox-not-read', byItself: true }]);
    await its.press(ann, 'read_replies', 'pressed');
    await its.timers.advance(A_MOMENT);
    expect(payloads()).toEqual([{ reason: 'mailbox-not-read' }]);
  });
});
