import { PersonFolderError, asAccountId } from '@unlisted/core';
import type { JobHandler, JobResult } from '@unlisted/core';
import { FakeAccessRepository } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  World,
  ann,
  ben,
  cleo,
  everybodyManagedBy,
  helper,
  owner,
  type AppProcess,
  type Interference,
} from './test-support.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

/** The database answers a claim only after this long, although it was saved at once. */
const slowClaims =
  (world: World, delayMs: number): Interference =>
  async (method, call) => {
    const answer = await call();
    if (method === 'claimNext') {
      await new Promise<void>((resolve) => world.timers.after(delayMs, resolve));
    }
    return answer;
  };

describe('[job-cycle] JobRunner', () => {
  it('runs a waiting job and records when it ran and how it ended', async () => {
    const world = new World();
    await world.queue('job-1', ann, { arguments: { approved: ['req-1'] } });
    const { runner } = world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.of('job-1').job.arguments).toEqual({ approved: ['req-1'] });
    expect(await world.state('job-1')).toBe('running');
    await world.pass(MINUTE);
    world.handler.of('job-1').end({ outcome: 'done', exitCode: 0 });
    await world.pass(0);
    expect(await world.job('job-1')).toMatchObject({
      state: 'done',
      exitCode: 0,
      createdAt: new Date('2026-12-29T00:00:00Z'),
      finishedAt: new Date('2026-12-29T00:01:03Z'),
    });
    expect(await runner.stop()).toBe(true);
  });

  it('runs jobs that are queued later', async () => {
    const world = new World();
    world.startApp();
    await world.pass(MINUTE);
    await world.queue('job-1', ann);
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
  });

  it('runs two people at a time, and the next one when a place is free', async () => {
    const world = new World();
    await world.queue('job-a', ann);
    await world.queue('job-b', ben);
    await world.queue('job-c', cleo);
    world.startApp();
    await world.pass(MINUTE);
    expect(world.handler.started).toEqual(['job-a', 'job-b']);
    world.handler.of('job-b').end();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-a', 'job-b', 'job-c']);
  });

  it('does not let one person with many jobs hold up the others', async () => {
    const world = new World();
    for (const number of [1, 2, 3, 4, 5]) await world.queue(`job-a${String(number)}`, ann);
    await world.queue('job-b', ben);
    await world.queue('job-c', cleo);
    world.startApp({ limits: { jobsAtOnce: 1 } });
    for (let round = 0; round < 7; round += 1) {
      await world.pass(3 * SECOND);
      world.handler.runs.at(-1)?.end();
    }
    await world.pass(0);
    expect(world.handler.started.slice(0, 4)).toEqual(['job-a1', 'job-b', 'job-c', 'job-a2']);
    expect(world.handler.started).toHaveLength(7);
  });

  it('records what a handler reports, and goes on with other people after a failure', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    await world.queue('job-3', ann);
    world.startApp({ limits: { jobsAtOnce: 1 } });
    await world.pass(0);
    world.handler.of('job-1').end({ outcome: 'failed', exitCode: 1 });
    await world.pass(3 * SECOND);
    world.handler.of('job-2').fail(new Error('broken'));
    await world.pass(3 * SECOND);
    world.handler.of('job-3').end({ outcome: 'done' });
    await world.pass(0);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: 1 });
    expect(await world.job('job-2')).toMatchObject({ state: 'failed', exitCode: undefined });
    expect(await world.job('job-3')).toMatchObject({ state: 'done', exitCode: undefined });
  });

  it.each<[string, JobHandler]>([
    [
      'throws before it returns a promise',
      {
        run: () => {
          throw new Error('broken');
        },
      },
    ],
    ['returns nothing', { run: () => Promise.resolve(undefined as unknown as JobResult) }],
    [
      'returns an exit code that no database takes',
      { run: () => Promise.resolve({ outcome: 'failed', exitCode: 2 ** 40 }) },
    ],
  ])('fails the job of a handler that %s, and goes on', async (_what, broken) => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann, { kind: 'act' });
    world.startApp({ handlers: { prepare: broken, act: world.handler } });
    await world.pass(3 * SECOND);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: undefined });
    expect(world.handler.started).toEqual(['job-2']);
  });

  it('fails a job of a kind that nothing handles, and says so', async () => {
    const world = new World();
    await world.queue('job-1', ann, { kind: 'chase' });
    await world.queue('job-2', ann);
    world.startApp();
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started).toEqual(['job-2']);
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message: 'A job did not start: this version of the app has no handler for its kind',
      fields: { jobId: 'job-1', kind: 'chase' },
    });
  });

  it('gives the places of jobs that do not end to other people', async () => {
    const world = new World();
    await world.queue('job-a', ann);
    await world.queue('job-b', ben);
    await world.queue('job-c', cleo);
    await world.queue('job-a2', ann);
    world.startApp();
    await world.pass(29 * MINUTE);
    expect(world.handler.started).toEqual(['job-a', 'job-b']);
    await world.pass(2 * MINUTE);
    expect(world.handler.started).toEqual(['job-a', 'job-b', 'job-c']);
    await world.pass(10 * HOUR);
    expect(world.handler.started).toEqual(['job-a', 'job-b', 'job-c']);
  });

  it('goes on after the database could not be reached, and logs it once', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => (one.interference = () => Promise.reject(new TypeError('marker-text'))),
    });
    await world.pass(10 * MINUTE);
    app.interference = (_method, call) => call();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
    await world.pass(MINUTE);
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'Cannot reach the job queue. Trying again until it answers',
        fields: { error: 'TypeError' },
      },
      { level: 'info', message: 'The job queue can be reached again', fields: {} },
    ]);
  });
});

describe('[isolation-rule-4] two jobs of one person never overlap', () => {
  it('with two processes on one database', async () => {
    const world = new World();
    for (const number of [1, 2, 3]) await world.queue(`job-${String(number)}`, ann);
    world.startApp();
    world.startApp();
    for (const number of [1, 2, 3]) {
      await world.pass(20 * MINUTE);
      expect(world.handler.started).toHaveLength(number);
      world.handler.of(`job-${String(number)}`).end();
    }
    await world.pass(MINUTE);
    expect(world.handler.overlapped).toBe(false);
    expect(await world.state('job-3')).toBe('done');
  });

  it('when a job takes too long: it is told to stop, and the next one waits until it has ended', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    world.startApp();
    world.startApp();
    await world.pass(29 * MINUTE);
    const run = world.handler.of('job-1');
    expect(run.stop.aborted).toBe(false);
    let told = 0;
    run.stop.addEventListener('abort', () => (told += 1));
    await world.pass(2 * MINUTE);
    expect(run.stop.aborted).toBe(true);
    // It takes no notice. Nothing else of this person starts, however long that takes.
    await world.pass(5 * HOUR);
    expect(told).toBe(1);
    expect(world.handler.started).toEqual(['job-1']);
    expect(await world.state('job-1')).toBe('running');
    // It says that it got everything done, but it was told to stop, so nobody can rely on that.
    run.end({ outcome: 'done', exitCode: 0 });
    await world.pass(3 * SECOND);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: 0 });
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(world.handler.overlapped).toBe(false);
  });

  it('says in the log when a job was told to stop and goes on', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(30 * MINUTE + 30 * SECOND);
    const levels = (): string[] => world.logger.entries.map(({ level }) => level);
    expect(levels()).toEqual(['warn']);
    await world.pass(HOUR);
    expect(levels()).toEqual(['warn', 'error']);
    expect(world.logger.entries[1]).toMatchObject({ fields: { jobId: 'job-1', kind: 'prepare' } });
  });

  it('when a second process starts while the first one runs a job', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    world.startApp();
    await world.pass(10 * MINUTE);
    world.startApp();
    await world.pass(15 * MINUTE);
    expect(await world.state('job-1')).toBe('running');
    expect(world.handler.started).toEqual(['job-1']);
    world.handler.of('job-1').end();
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('done');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it.each([
    ['forwards', 400 * 24 * HOUR],
    ['back', -400 * 24 * HOUR],
  ])('when the clock is set %s during a job', async (_where, jump) => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    world.startApp();
    world.startApp();
    await world.pass(MINUTE);
    world.clock.advanceMs(jump);
    await world.pass(20 * MINUTE);
    expect(world.handler.started).toEqual(['job-1']);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    world.handler.of('job-1').end();
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('done');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it.each<[string, Interference]>([
    ['refuses', () => Promise.reject(new Error('no connection'))],
    ['does not answer', () => new Promise(() => undefined)],
  ])(
    'when the database %s to one process: its job ends before another may start',
    async (_what, interference) => {
      const world = new World();
      await world.queue('job-1', ann);
      await world.queue('job-2', ann);
      const cutOff = world.startApp();
      await world.pass(MINUTE);
      const { stop } = world.handler.of('job-1');
      let told = false;
      stop.addEventListener('abort', () => {
        told = true;
        // It takes half a minute to end.
        world.timers.after(30 * SECOND, () => {
          world.handler.of('job-1').end({ outcome: 'failed' });
        });
      });
      cutOff.interference = interference;
      world.startApp();
      await world.pass(45 * SECOND);
      expect(told).toBe(false);
      await world.pass(5 * MINUTE);
      expect(told).toBe(true);
      expect(await world.state('job-1')).toBe('failed');
      expect(world.handler.started).toEqual(['job-1', 'job-2']);
      expect(world.handler.overlapped).toBe(false);
    },
  );

  it('counts the time without contact from when the claim was sent, not from when it was answered', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp({
      prepare: (app) => {
        const claims = slowClaims(world, 40 * SECOND);
        app.interference = (method, call) =>
          method === 'beat' ? Promise.reject(new Error('no connection')) : claims(method, call);
      },
    });
    await world.pass(59 * SECOND);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    await world.pass(2 * SECOND);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
  });

  it('when only the signs of life do not get through, and the job does not stop', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const app = world.startApp();
    app.interference = (method, call) =>
      method === 'beat' ? Promise.reject(new Error('no connection')) : call();
    await world.pass(HOUR);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    // The process itself knows better than its missing signs of life.
    expect(await world.state('job-1')).toBe('running');
    expect(world.handler.started).toEqual(['job-1']);
  });

  it('goes on with a job when the database was away for less than a minute', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    world.startApp();
    await world.pass(MINUTE);
    app.interference = () => Promise.reject(new Error('no connection'));
    await world.pass(40 * SECOND);
    app.interference = (_method, call) => call();
    await world.pass(10 * MINUTE);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    expect(await world.state('job-1')).toBe('running');
  });

  it('stops a job whose person was removed while it ran', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(MINUTE);
    world.repository.removePerson(ann);
    await world.pass(20 * SECOND);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    world.handler.of('job-1').end({ outcome: 'failed' });
    await world.pass(MINUTE);
    expect(await world.job('job-1')).toBeUndefined();
  });
});

describe('[isolation-rule-4] a job that was cut off', () => {
  /** Lets a call through to the database, and then the process dies before it hears the answer. */
  const crashAfter =
    (app: AppProcess, method: string): Interference =>
    async (called, call) => {
      const answer = await call();
      if (called === method) app.crash();
      return answer;
    };
  const crashBefore =
    (app: AppProcess, method: string): Interference =>
    (called, call) => {
      if (called !== method) return call();
      app.crash();
      return new Promise(() => undefined);
    };

  it.each<[string, (world: World, app: AppProcess) => void, number, string]>([
    [
      'before it was claimed',
      (_world, app) => {
        app.interference = crashBefore(app, 'claimNext');
      },
      1,
      'done',
    ],
    [
      'just after it was claimed',
      (_world, app) => {
        app.interference = crashAfter(app, 'claimNext');
      },
      0,
      'failed',
    ],
    [
      'while the right to run it was checked',
      (world, app) => {
        const rights = world.rights;
        world.rights = {
          findOwner: (person) => {
            app.crash();
            world.rights = rights;
            return new Promise(() => person);
          },
          findGrant: () => Promise.resolve(undefined),
        };
      },
      0,
      'failed',
    ],
    [
      'while it ran',
      (world, app) => {
        world.timers.after(MINUTE, () => {
          app.crash();
        });
      },
      1,
      'failed',
    ],
    [
      'when it had ended, before that was saved',
      (_world, app) => {
        app.interference = crashBefore(app, 'finish');
      },
      1,
      'failed',
    ],
    [
      'just after its end was saved',
      (_world, app) => {
        app.interference = crashAfter(app, 'finish');
      },
      1,
      'done',
    ],
  ])(
    'by a crash %s never runs twice, and does not hold up the next one',
    async (_when, arrange, runs, state) => {
      const world = new World();
      await world.queue('job-1', ann);
      await world.queue('job-2', ann);
      const first = world.startApp({
        prepare: (app) => {
          arrange(world, app);
        },
      });
      await world.pass(2 * MINUTE);
      world.handler.runs.at(0)?.end();
      await world.pass(SECOND);
      // The app is started again.
      first.crash();
      world.startApp();
      await world.pass(3 * SECOND);
      world.handler.runs.find(({ job }) => job.id === 'job-1')?.end();
      await world.pass(3 * MINUTE);

      expect(world.handler.started.filter((id) => id === 'job-1')).toHaveLength(runs);
      expect(await world.state('job-1')).toBe(state);
      expect(world.handler.started.at(-1)).toBe('job-2');
      expect(world.handler.started.filter((id) => id === 'job-2')).toHaveLength(1);
      expect(await world.state('job-2')).toBe('running');
    },
  );

  it('is marked as failed by the app that is started again, and not sooner than is safe', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const first = world.startApp();
    await world.pass(MINUTE);
    first.crash();
    world.startApp();
    await world.pass(110 * SECOND);
    expect(await world.state('job-1')).toBe('running');
    await world.pass(30 * SECOND);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: undefined });
    expect(world.handler.started).toEqual(['job-1']);
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message:
        'A job was cut off: the app that ran it gave no sign of life any more. It counts as failed',
      fields: { jobId: 'job-1' },
    });
  });

  it('is not started again when only the answer to the claim was lost', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    let lost = 0;
    const loseFirstAnswer: Interference = async (method, call) => {
      const answer = await call();
      if (method !== 'claimNext' || lost > 0) return answer;
      lost += 1;
      throw new Error('connection lost');
    };
    world.startApp({ prepare: (app) => (app.interference = loseFirstAnswer) });
    await world.pass(3 * MINUTE);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started).toEqual(['job-2']);
  });

  it('is not started when the answer to the claim comes so late that somebody else may be running', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    world.startApp({ prepare: (app) => (app.interference = slowClaims(world, 3 * MINUTE)) });
    await world.pass(SECOND);
    world.startApp();
    await world.pass(10 * MINUTE);
    expect(world.handler.started).toEqual(['job-2']);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.logger.entries.at(-1)).toEqual({
      level: 'warn',
      message: 'A job did not start: the app is stopping, or the database took too long to answer',
      fields: { jobId: 'job-1', kind: 'prepare' },
    });
  });

  it.each([
    ['only the answer was lost', true],
    ['nothing was saved', false],
  ])('is recorded all the same when saving its end failed and %s', async (_what, saved) => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const app = world.startApp();
    let failures = 0;
    app.interference = async (method, call) => {
      if (method !== 'finish' || failures === 3) return call();
      failures += 1;
      if (saved) await call();
      throw new Error('connection lost');
    };
    await world.pass(MINUTE);
    world.handler.of('job-1').end();
    await world.pass(10 * SECOND);
    expect(failures).toBe(3);
    expect(await world.state('job-1')).toBe('done');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(world.handler.overlapped).toBe(false);
  });
});

describe('[isolation-rule-2] the right to manage the person is checked when a job runs', () => {
  const askedByHelper = { requestedBy: helper };

  it('runs a job of the owner, and one of somebody who may manage the person', async () => {
    const world = new World();
    world.rights = everybodyManagedBy(owner).grant(ben, helper, 'manage');
    await world.queue('job-1', ann);
    await world.queue('job-2', ben, askedByHelper);
    world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it.each<[string, FakeAccessRepository]>([
    ['whose access was removed', everybodyManagedBy(owner)],
    ['who may only look by now', everybodyManagedBy(owner).grant(ann, helper, 'view')],
    ['for a person who has another owner by now', everybodyManagedBy(asAccountId('account-new'))],
    ['for a person who is gone', new FakeAccessRepository()],
  ])('does not run a job of somebody %s', async (_who, rightsLater) => {
    const world = new World();
    world.rights = everybodyManagedBy(helper);
    await world.queue('job-1', ann, askedByHelper);
    world.rights = rightsLater;
    world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual([]);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: undefined });
    expect(world.logger.entries).toMatchObject([
      {
        level: 'warn',
        message: 'A job did not start: whoever asked for it may not manage the person',
      },
    ]);
    expect(world.logger.contains(ann) || world.logger.contains(helper)).toBe(false);
  });

  it('does not take a job of a deleted account for one that the app asked for itself', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.repository.removeAccount(owner);
    world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
  });

  it('does not run a job when the right cannot be checked', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.rights = {
      findOwner: () => Promise.reject(new Error('marker-text')),
      findGrant: () => Promise.resolve('manage'),
    };
    world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.logger.contains('marker')).toBe(false);
  });
});

describe('[isolation-rule-6] nothing private gets into the record or the log', () => {
  class MailError extends Error {
    readonly code = 'ECONNRESET';
  }

  it('keeps the text of an error out of both', async () => {
    const world = new World();
    await world.queue('job-1', ann, { arguments: { approved: ['marker-reference'] } });
    world.startApp();
    await world.pass(0);
    const cause = new Error('marker-cause');
    world.handler.of('job-1').fail(new MailError('marker-password /marker/path', { cause }));
    await world.pass(3 * SECOND);
    const record = await world.job('job-1');
    expect(record).toEqual({
      id: 'job-1',
      personId: ann,
      kind: 'prepare',
      state: 'failed',
      arguments: { approved: ['marker-reference'] },
      requestedBy: owner,
      createdAt: record?.createdAt,
      startedAt: record?.startedAt,
      finishedAt: record?.finishedAt,
      exitCode: undefined,
    });
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job failed',
        fields: { jobId: 'job-1', kind: 'prepare', error: 'MailError', code: 'ECONNRESET' },
      },
    ]);
  });

  it.each<[unknown]>([
    ['marker-text'],
    [undefined],
    [{ message: 'marker-text', code: 'marker x' }],
  ])('logs only the type of something else that is thrown', async (thrown) => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(0);
    world.handler.of('job-1').fail(thrown);
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.logger.entries.at(-1)?.fields).toEqual({
      jobId: 'job-1',
      kind: 'prepare',
      error: typeof thrown,
    });
  });

  it("fails a job whose person's folder cannot be used, and says what is wrong with it", async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    world.startApp();
    await world.pass(0);
    world.handler
      .of('job-1')
      .fail(new PersonFolderError('missing', 'Restore the folder', 'this-person'));
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(await world.state('job-2')).toBe('running');
    expect(world.logger.entries.at(-1)?.fields).toMatchObject({
      error: 'PersonFolderError',
      problem: 'missing',
      affects: 'this-person',
    });
  });
});

describe('[job-cycle] stopping the runner', () => {
  it('ends at once when nothing runs, and leaves no timer behind', async () => {
    const world = new World();
    const { runner } = world.startApp();
    await world.pass(MINUTE);
    expect(await runner.stop()).toBe(true);
    expect(world.timers.count).toBe(0);
    await world.queue('job-1', ann);
    await world.pass(HOUR);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('queued');
  });

  it('tells running jobs to stop, waits for them, and marks them as failed', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const { runner } = world.startApp();
    await world.pass(MINUTE);
    const run = world.handler.of('job-1');
    let stopped: boolean | undefined;
    void runner.stop().then((result) => (stopped = result));
    await world.pass(SECOND);
    expect(run.stop.aborted).toBe(true);
    expect(stopped).toBeUndefined();
    run.end({ outcome: 'failed' });
    await world.pass(0);
    expect(stopped).toBe(true);
    expect(await world.state('job-1')).toBe('failed');
    // What had not started runs after the restart.
    expect(await world.state('job-2')).toBe('queued');
    expect(world.timers.count).toBe(0);
  });

  it('does not wait for ever, and keeps the person until the job has really ended', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const { runner } = world.startApp();
    await world.pass(MINUTE);
    let stopped: boolean | undefined;
    void runner.stop().then((result) => (stopped = result));
    await world.pass(6 * SECOND);
    expect(stopped).toBe(false);
    // Another process has started by now, and this one is still there.
    world.startApp();
    await world.pass(HOUR);
    expect(await world.state('job-1')).toBe('running');
    expect(world.handler.started).toEqual(['job-1']);
    world.handler.of('job-1').end({ outcome: 'failed' });
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it('does not tell a job to stop that has ended and only waits to be recorded', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    app.interference = (method, call) =>
      method === 'finish' ? Promise.reject(new Error('no connection')) : call();
    world.handler.of('job-1').end();
    await world.pass(MINUTE);
    void app.runner.stop();
    await world.pass(2 * MINUTE);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    expect(world.logger.contains('told to stop')).toBe(false);
    app.interference = (_method, call) => call();
    await world.pass(MINUTE);
    expect(await world.state('job-1')).toBe('done');
  });

  it('does not start a job whose claim was answered after the runner was told to stop', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => (one.interference = slowClaims(world, SECOND)),
    });
    await world.pass(0);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(2 * SECOND);
    expect(stopped).toBe(true);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.timers.count).toBe(0);
  });
});
