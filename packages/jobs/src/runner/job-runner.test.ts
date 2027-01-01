import {
  PersonFolderError,
  UnreadableJobError,
  UpstreamError,
  asAccountId,
  asJobId,
} from '@unlisted/core';
import type { Job, JobArguments, JobHandler, JobKind, JobResult } from '@unlisted/core';
import { FakeAccessRepository } from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import {
  World,
  ann,
  ben,
  cleo,
  everybodyManagedBy,
  helper,
  owner,
  type AppProcess,
  type HandlerRun,
  type Interference,
  type Method,
} from './test-support.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

const wait = (world: World, milliseconds: number): Promise<void> =>
  new Promise((resolve) => world.timers.after(milliseconds, resolve));

/** The database saves everything at once, and answers only after this long. */
const slow =
  (world: World, delayMs: number): Interference =>
  async (_method, call) => {
    const answer = await call();
    await wait(world, delayMs);
    return answer;
  };

const passOn: Interference = (_method, call) => call();

/** What this answers to one method, in place of what the database says. */
const answering =
  (method: Method, change: (answer: unknown) => unknown): Interference =>
  async <T>(called: Method, call: () => Promise<T>): Promise<T> => {
    const answer = await call();
    return called === method ? (change(answer) as T) : answer;
  };

describe('[job-cycle] JobRunner', () => {
  it('runs a waiting job and records when it ran and how it ended', async () => {
    const world = new World();
    await world.queue('job-1', ann, { arguments: { atMostLetters: 20 } });
    const { runner } = world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.of('job-1').job.arguments).toEqual({ atMostLetters: 20 });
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
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message: 'A job failed, as its handler says',
      fields: { jobId: 'job-1', kind: 'prepare', exitCode: 1 },
    });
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

  // A newer version of the app may have left these behind, or somebody changed the database.
  it.each<[string, Partial<Job>, string, string]>([
    [
      'an argument that this version does not know',
      { arguments: { atMostLetters: 5, onlyTheseBrokers: ['marker'] } as JobArguments },
      'A job did not start: this version of the app does not know one of its arguments',
      'prepare',
    ],
    [
      'no arguments at all',
      { arguments: null as unknown as JobArguments },
      'A job did not start: this version of the app does not know one of its arguments',
      'prepare',
    ],
    [
      'a kind that this version does not know',
      { kind: 'marker' as JobKind },
      'A job did not start: this version of the app has no handler for its kind',
      'unknown',
    ],
    [
      'a kind that every object has',
      { kind: 'constructor' as JobKind },
      'A job did not start: this version of the app has no handler for its kind',
      'unknown',
    ],
  ])('fails a job with %s, and says so without repeating it', async (_what, odd, message, kind) => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    const change = (job: unknown): unknown =>
      (job as Job | undefined)?.id === 'job-1' ? { ...(job as Job), ...odd } : job;
    world.startApp({ prepare: (app) => (app.interference = answering('claimNext', change)) });
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started).toEqual(['job-2']);
    expect(world.logger.entries).toEqual([
      { level: 'warn', message, fields: { jobId: 'job-1', kind } },
    ]);
  });

  it('fails a job whose record cannot be read back, at once, and says which one it is', async () => {
    const world = new World();
    for (const id of ['job-1', 'job-2']) await world.queue(id, ann);
    await world.queue('job-3', ben);
    const change = (job: unknown): unknown => {
      if ((job as Job | undefined)?.id !== 'job-1') return job;
      const cause = new RangeError('marker-text');
      throw new UnreadableJobError(asJobId('job-1'), 'created_at', { cause });
    };
    world.startApp({ prepare: (app) => (app.interference = answering('claimNext', change)) });
    // In the same round, and the person is free again.
    await world.pass(SECOND);
    expect(await world.job('job-1')).toMatchObject({ state: 'failed', exitCode: undefined });
    expect(world.handler.started).toEqual(['job-3', 'job-2']);
    expect(world.logger.entries).toEqual([
      {
        level: 'error',
        message: 'A job did not start: its record in the database could not be read',
        fields: { jobId: 'job-1', column: 'created_at', error: 'RangeError' },
      },
    ]);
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
    await world.pass(4 * MINUTE);
    app.interference = passOn;
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
    await world.pass(10 * MINUTE);
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'The database refused or did not answer a call for the job queue. Trying again',
        fields: { during: expect.any(String) as string, error: 'TypeError' },
      },
      { level: 'info', message: 'The job queue works again', fields: {} },
    ]);
    // The next time is another one.
    app.interference = () => Promise.reject(new TypeError('marker-text'));
    await world.pass(20 * SECOND);
    expect(world.logger.entries.slice(2)).toMatchObject([
      { level: 'warn', fields: { error: 'TypeError' } },
    ]);
  });

  it('starts jobs again at once when the database only refused to, however long that was', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => {
        one.interference = (method, call) =>
          method === 'claimNext' ? Promise.reject(new TypeError('marker-text')) : call();
      },
    });
    await world.pass(20 * MINUTE + SECOND);
    app.interference = passOn;
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
  });

  it('logs another cause during the same outage, and once that it lasts for long', async () => {
    const world = new World();
    let error: Error = new TypeError('marker-text');
    const app = world.startApp({
      prepare: (one) => (one.interference = () => Promise.reject(error)),
    });
    await world.pass(MINUTE);
    error = new RangeError('marker-text');
    await world.pass(HOUR);
    const trying = 'The database refused or did not answer a call for the job queue. Trying again';
    const during = expect.any(String) as string;
    expect(world.logger.entries).toEqual([
      { level: 'warn', message: trying, fields: { during, error: 'TypeError' } },
      { level: 'warn', message: trying, fields: { during, error: 'RangeError' } },
      {
        level: 'error',
        message:
          'For 5 minutes the database has refused calls of the job queue or not answered them. New ' +
          'jobs may not start. If the rest of the app works, start the app again',
        fields: { during: expect.any(String) as string },
      },
    ]);
    app.interference = passOn;
    await world.pass(MINUTE);
    expect(world.logger.entries.at(-1)?.message).toBe('The job queue works again');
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

  it('counts the time without contact from when the last call was sent, not from its answer', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    let beats = 0;
    // The first one is before the start. The second is sent after 15 seconds and answered after 24.
    const secondIsLate: Interference = async (method, call) => {
      if (method !== 'beat') return call();
      beats += 1;
      if (beats > 2) throw new Error('no connection');
      const answer = await call();
      if (beats === 2) {
        await new Promise<void>((resolve) => world.timers.after(9 * SECOND, resolve));
      }
      return answer;
    };
    world.startApp({ prepare: (app) => (app.interference = secondIsLate) });
    await world.pass(74 * SECOND);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    await world.pass(2 * SECOND);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message: 'A job was told to stop: the database could not be told that it is still running',
      fields: { jobId: 'job-1', kind: 'prepare', error: 'Error' },
    });
  });

  it('when only the signs of life do not get through, and the job does not stop', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const app = world.startApp();
    await world.pass(0);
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

/** A process that never starts a job itself, and only looks for those that nobody runs any more. */
const onlyLooks = { limits: { jobsAtOnce: 0 } };

describe('[isolation-rule-4] a process that lost its job without knowing it', () => {
  it('does not name a failure as the cause that was over long before', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    app.interference = (method, call) =>
      method === 'beat' ? Promise.reject(new TypeError('marker-text')) : call();
    await world.pass(20 * SECOND);
    app.interference = slow(world, 10);
    await world.pass(MINUTE);
    app.freeze();
    await world.pass(90 * SECOND);
    app.thaw();
    await world.pass(SECOND);
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job was told to stop: the database could not be told that it is still running',
        fields: { jobId: 'job-1', kind: 'prepare' },
      },
    ]);
  });

  it('does not start the next job of a person while its own earlier one goes on', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const frozen = world.startApp();
    world.startApp(onlyLooks);
    await world.pass(MINUTE);
    frozen.freeze();
    await world.pass(5 * MINUTE);
    expect(await world.state('job-1')).toBe('failed');
    frozen.thaw();
    await world.pass(HOUR);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    expect(world.handler.started).toEqual(['job-1']);
    expect(await world.state('job-2')).toBe('queued');
    world.handler.of('job-1').end();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(world.handler.overlapped).toBe(false);
  });

  it('serves other people in the meantime', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const frozen = world.startApp();
    world.startApp(onlyLooks);
    await world.pass(MINUTE);
    frozen.freeze();
    await world.pass(5 * MINUTE);
    await world.queue('job-2', ann);
    await world.queue('job-3', ben);
    frozen.thaw();
    await world.pass(MINUTE);
    expect(world.handler.started).toEqual(['job-1', 'job-3']);
  });

  it.each<Method>(['claimNext', 'findOwner', 'beat'])(
    'does not start a job that was taken away while it was frozen in %s, before the start',
    async (method) => {
      const world = new World();
      await world.queue('job-1', ann);
      const frozen = world.startApp({
        prepare: (app) => {
          app.interference = async (called, call) => {
            const answer = await call();
            if (called === method) app.freeze();
            return answer;
          };
        },
      });
      world.startApp(onlyLooks);
      await world.pass(5 * MINUTE);
      expect(await world.state('job-1')).toBe('failed');
      frozen.interference = (_method, call) => call();
      frozen.thaw();
      await world.pass(5 * MINUTE);
      expect(world.handler.started).toEqual([]);
    },
  );
});

describe('[isolation-rule-4] a database that loses a change it had confirmed', () => {
  /** Runs `job-1` for a minute, and then the database forgets that it was ever started. */
  async function forgetTheStart(world: World): Promise<AppProcess> {
    await world.queue('job-1', ann);
    const bringBack = world.repository.remember();
    const app = world.startApp();
    await world.pass(MINUTE);
    expect(world.handler.started).toEqual(['job-1']);
    bringBack();
    expect(await world.state('job-1')).toBe('queued');
    return app;
  }

  it('does not make one process run a job twice, neither at once nor later', async () => {
    const world = new World();
    await forgetTheStart(world);
    await world.queue('job-2', ann);
    await world.pass(20 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    world.handler.of('job-1').end();
    await world.pass(10 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.overlapped).toBe(false);
    expect(world.logger.entries).toContainEqual({
      level: 'error',
      message:
        'A job did not start: it was started before, and the database has lost that. ' +
        'Check that Postgres keeps every change it has confirmed (docs/design.md, Packaging)',
      fields: { jobId: 'job-1', kind: 'prepare' },
    });
  });

  it('is noticed by the process that ran the job when another one starts it again', async () => {
    const world = new World();
    const first = await forgetTheStart(world);
    world.startApp();
    await world.pass(0);
    // The second process cannot know. Only Postgres can prevent this, with the right settings.
    expect(world.handler.started).toEqual(['job-1', 'job-1']);
    const [old, current] = world.handler.runs;
    expect(await old?.confirm()).toBe(false);
    expect(old?.stop.aborted).toBe(true);
    expect(await current?.confirm()).toBe(true);
    // What the first one says about its own run changes nothing for the second.
    old?.end({ outcome: 'failed' });
    await world.pass(5 * MINUTE);
    expect(await world.state('job-1')).toBe('running');
    current?.end();
    await world.pass(0);
    expect(await world.state('job-1')).toBe('done');
    expect(await first.runner.stop()).toBe(true);
  });

  it('is noticed within 15 seconds by a job that does not ask', async () => {
    const world = new World();
    await forgetTheStart(world);
    world.startApp();
    await world.pass(16 * SECOND);
    expect(world.handler.runs.map(({ stop }) => stop.aborted)).toEqual([true, false]);
  });

  it('is not confused with a sign of life of the earlier start', async () => {
    const world = new World();
    await forgetTheStart(world);
    // The first process has seen its own start. The second one starts the job again and crashes.
    const second = world.startApp();
    await world.pass(0);
    second.crash();
    world.handler.runs[0]?.end();
    await world.pass(3 * MINUTE);
    expect(await world.state('job-1')).toBe('failed');
  });
});

describe('[isolation-rule-4] asking whether a job is still ours', () => {
  async function running(world: World): Promise<[AppProcess, HandlerRun]> {
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    return [app, world.handler.of('job-1')];
  }

  /** Asks, and says what the answer is by now. */
  function ask(run: HandlerRun): () => boolean | undefined {
    let answer: boolean | undefined;
    void run.confirm().then((result) => (answer = result));
    return () => answer;
  }

  it('says no, and tells the job to stop, once somebody else ended it', async () => {
    const world = new World();
    const [, run] = await running(world);
    expect(await run.confirm()).toBe(true);
    const [job] = await world.repository.listRunning();
    if (job !== undefined) await world.repository.failAbandoned(job, world.clock.now(), 'cut-off');
    expect(await run.confirm()).toBe(false);
    expect(run.stop.aborted).toBe(true);
  });

  it('goes on asking while the database is away, and then says yes', async () => {
    const world = new World();
    const [app, run] = await running(world);
    app.interference = () => Promise.reject(new Error('no connection'));
    const answer = ask(run);
    await world.pass(30 * SECOND);
    expect(answer()).toBeUndefined();
    app.interference = (_method, call) => call();
    await world.pass(3 * SECOND);
    expect(answer()).toBe(true);
    expect(run.stop.aborted).toBe(false);
  });

  it.each<[string, Interference]>([
    ['refuses', () => Promise.reject(new Error('no connection'))],
    ['does not answer', () => new Promise(() => undefined)],
  ])('says no when the database %s for more than a minute', async (_what, interference) => {
    const world = new World();
    const [app, run] = await running(world);
    app.interference = interference;
    const answer = ask(run);
    await world.pass(80 * SECOND);
    expect(answer()).toBe(false);
    expect(run.stop.aborted).toBe(true);
  });

  it('does not count how long a question waited for its turn', async () => {
    const world = new World();
    const [app, run] = await running(world);
    app.interference = slow(world, 9 * SECOND);
    // Three calls may be out at once. The fourth is sent after 9 seconds, and answered 9 later.
    const answers = [ask(run), ask(run), ask(run), ask(run)];
    await world.pass(19 * SECOND);
    expect(answers.map((answer) => answer())).toEqual([true, true, true, true]);
  });

  it('says no at once when the app stops, also while the database does not answer', async () => {
    const world = new World();
    const [app, run] = await running(world);
    app.interference = () => new Promise(() => undefined);
    const answer = ask(run);
    await world.pass(SECOND);
    void app.runner.stop();
    await world.pass(0);
    expect(answer()).toBe(false);
    expect(await run.confirm()).toBe(false);
  });

  it.each<[string, Interference]>([
    ['refuses', () => Promise.reject(new Error('no connection'))],
    ['does not answer', () => new Promise(() => undefined)],
  ])('stops asking when the job ends while the database %s', async (_what, interference) => {
    const world = new World();
    const [app, run] = await running(world);
    let beats = 0;
    app.interference = (method, call) => {
      if (method === 'beat') beats += 1;
      return method === 'finish' ? call() : interference(method, call);
    };
    const answer = ask(run);
    await world.pass(0);
    run.fail(new Error('gave up'));
    await world.pass(0);
    expect(answer()).toBe(false);
    expect(await world.state('job-1')).toBe('failed');
    expect(await run.confirm()).toBe(false);
    await world.pass(HOUR);
    expect(beats).toBe(1);
  });

  it('does not take an old yes for a new one after the process was frozen', async () => {
    const world = new World();
    const [app, run] = await running(world);
    world.startApp(onlyLooks);
    app.interference = async (method, call) => {
      const yes = await call();
      if (method === 'beat') app.freeze();
      return yes;
    };
    const answer = ask(run);
    await world.pass(5 * MINUTE);
    expect(await world.state('job-1')).toBe('failed');
    app.interference = (_method, call) => call();
    app.thaw();
    await world.pass(SECOND);
    expect(answer()).toBe(false);
  });
});

describe('[job-cycle] a database call that is never answered', () => {
  /** Swallows the first call of this kind. Whether it was saved is up to the test. */
  const swallowOne = (swallowed: Method, saved: boolean): Interference => {
    let done = false;
    return async (method, call) => {
      if (method !== swallowed || done) return call();
      done = true;
      if (saved) await call();
      return new Promise(() => undefined);
    };
  };
  const refusal = (during: string): object => ({
    level: 'warn',
    message: 'The database refused or did not answer a call for the job queue. Trying again',
    fields: { during, error: 'NoAnswerError' },
  });

  it.each([
    ['was saved', true, 'failed', ['job-2', 'job-3']],
    ['was not saved', false, 'running', ['job-1', 'job-2']],
  ] as const)(
    'does not stop the queue when it was a claim that %s, and is in the log',
    async (_what, saved, state, started) => {
      const world = new World();
      await world.queue('job-1', ann);
      await world.queue('job-2', ben);
      await world.queue('job-3', ann);
      world.startApp({ prepare: (app) => (app.interference = swallowOne('claimNext', saved)) });
      await world.pass(9 * SECOND);
      expect(world.handler.started).toEqual([]);
      await world.pass(15 * SECOND);
      // The claim without an answer keeps its place, because its job may start when it comes.
      expect(world.handler.started).toEqual([started[0]]);
      expect(world.logger.entries).toContainEqual(refusal('starting jobs'));
      world.handler.of(started[0]).end();
      await world.pass(3 * MINUTE);
      expect(world.handler.started).toEqual(started);
      expect(await world.state('job-1')).toBe(state === 'running' ? 'done' : state);
    },
  );

  it('costs one job at most while every answer takes too long', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    await world.queue('job-3', cleo);
    const app = world.startApp({
      prepare: (one) => (one.interference = slow(world, 11 * SECOND)),
    });
    await world.pass(HOUR);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    expect(await world.state('job-2')).toBe('queued');
    app.interference = passOn;
    await world.pass(15 * SECOND);
    expect(world.handler.started).toEqual(['job-2', 'job-3']);
  });

  it('runs a job whose claim is answered late, when it is still ours', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    let first = true;
    world.startApp({
      prepare: (app) => {
        app.interference = async (method, call) => {
          const answer = await call();
          if (method === 'claimNext' && first) {
            first = false;
            await wait(world, 90 * SECOND);
          }
          return answer;
        };
      },
    });
    await world.pass(89 * SECOND);
    expect(await world.state('job-1')).toBe('running');
    expect(world.handler.started).toEqual([]);
    await world.pass(20 * MINUTE);
    expect(world.handler.started).toEqual(['job-1']);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    world.handler.of('job-1').end();
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('done');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it('starts nothing for somebody it already works for when a claim comes through late', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    let claims = 0;
    world.startApp({
      prepare: (app) => {
        app.interference = async (method, call) => {
          if (method === 'claimNext') claims += 1;
          // The first claim is under way for 5 minutes. By then nobody remembers who was free.
          if (method === 'claimNext' && claims === 1) await wait(world, 5 * MINUTE);
          return call();
        };
      },
    });
    await world.pass(MINUTE);
    expect(world.handler.started).toEqual(['job-1']);
    const [job] = await world.repository.listRunning();
    if (job !== undefined) await world.repository.failAbandoned(job, world.clock.now(), 'cut-off');
    await world.queue('job-2', ann);
    await world.pass(10 * MINUTE);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    expect(world.handler.started).toEqual(['job-1']);
    expect(await world.state('job-2')).toBe('failed');
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message: 'A job did not start: an earlier job of the same person goes on in this app',
      fields: { jobId: 'job-2', kind: 'prepare' },
    });
  });

  it.each([true, false])(
    'does not keep the person when it was the end of their job (saved: %s)',
    async (saved) => {
      const world = new World();
      await world.queue('job-1', ann);
      await world.queue('job-2', ann);
      world.startApp({ prepare: (app) => (app.interference = swallowOne('finish', saved)) });
      await world.pass(MINUTE);
      world.handler.of('job-1').end();
      await world.pass(15 * SECOND);
      expect(await world.state('job-1')).toBe('done');
      expect(world.handler.started).toEqual(['job-1', 'job-2']);
      expect(world.logger.entries).toContainEqual(refusal('saving the end of a job'));
    },
  );

  it.each<Method>(['listRunning', 'failAbandoned'])(
    'does not end the search for jobs that nobody runs, when it was %s',
    async (method) => {
      const world = new World();
      await world.queue('job-1', ann);
      const first = world.startApp();
      await world.pass(MINUTE);
      first.crash();
      world.startApp({ prepare: (app) => (app.interference = swallowOne(method, false)) });
      await world.pass(4 * MINUTE);
      expect(await world.state('job-1')).toBe('failed');
      expect(world.logger.entries).toContainEqual(refusal('finding jobs that were cut off'));
    },
  );

  it.each<Method>(['findOwner', 'findGrant', 'isActive'])(
    'costs no job when it was the check of the right, in %s',
    async (method) => {
      const world = new World();
      world.rights = everybodyManagedBy(owner).grant(ann, helper, 'manage');
      await world.queue('job-1', ann, { requestedBy: helper });
      await world.queue('job-2', ann);
      world.startApp({ prepare: (app) => (app.interference = swallowOne(method, false)) });
      await world.pass(25 * SECOND);
      expect(world.handler.started).toEqual(['job-1']);
      expect(world.logger.entries).toEqual([
        {
          level: 'warn',
          message:
            'The right to manage the person of a job could not be checked in time. Trying once more',
          fields: { jobId: 'job-1', kind: 'prepare', error: 'NoAnswerError' },
        },
      ]);
    },
  );
});

describe('[isolation-rule-2] the check of the right on a slow database', () => {
  it('waits for both of its answers, also when each of them takes nearly 10 seconds', async () => {
    const world = new World();
    world.rights = everybodyManagedBy(owner).grant(ann, helper, 'manage');
    await world.queue('job-1', ann, { requestedBy: helper });
    await world.queue('job-2', ben, { requestedBy: helper });
    world.startApp({
      prepare: (app) => (app.interference = slow(world, 9 * SECOND)),
    });
    await world.pass(2 * MINUTE);
    expect(world.handler.started).toEqual(['job-1']);
    // This one may not manage the person, and that is still what counts.
    expect(await world.state('job-2')).toBe('failed');
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job did not start: whoever asked for it may not manage the person',
        fields: { jobId: 'job-2', kind: 'prepare' },
      },
    ]);
  });

  it('is given up after the second time, and does not keep the person', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    let checks = 0;
    const app = world.startApp({
      prepare: (one) => {
        one.interference = (method, call) => {
          if (method !== 'findOwner') return call();
          checks += 1;
          return new Promise(() => undefined);
        };
      },
    });
    await world.pass(39 * SECOND);
    expect(await world.state('job-1')).toBe('running');
    // Each holds one of the three calls, and a job that runs needs one for its signs of life.
    expect(checks).toBe(2);
    app.interference = passOn;
    await world.pass(5 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started).toEqual(['job-2']);
    expect(world.logger.entries.map(({ message }) => message)).toEqual([
      'The right to manage the person of a job could not be checked in time. Trying once more',
      'A job did not start: the right to manage the person could not be checked',
    ]);
  });

  it('does not hold up the end of the app', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => {
        one.interference = (method, call) =>
          method === 'findOwner' ? new Promise(() => undefined) : call();
      },
    });
    await world.pass(5 * SECOND);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(0);
    expect(stopped).toBe(true);
    expect(await world.state('job-1')).toBe('failed');
    // Nor is it tried once more by then.
    await world.pass(MINUTE);
    expect(world.logger.entries.map(({ message }) => message)).toEqual([
      'A job was told to stop: the app is stopping',
      'A job did not start: it was told to stop before that',
    ]);
  });

  it('is also tried once more when it had to wait too long for its turn', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    app.interference = async (method, call) => {
      if (method === 'claimNext') await wait(world, 3 * SECOND);
      if (method === 'beat') await released;
      return call();
    };
    await world.queue('job-2', ben);
    await world.pass(3 * SECOND);
    // The third of these takes the turn that the claim gives back, before the check can have it.
    for (let i = 0; i < 3; i += 1) void world.handler.of('job-1').confirm();
    await world.pass(14 * SECOND);
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message:
        'The right to manage the person of a job could not be checked in time. Trying once more',
      fields: { jobId: 'job-2', kind: 'prepare', error: 'TooManyUnansweredError' },
    });
    release();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });
});

describe('[job-cycle] the end of a job that cannot be saved', () => {
  const message =
    'The end of a job was not saved: it was removed, another process took it for abandoned, ' +
    'or the database lost its start';

  it('is in the log when the job was taken away just before', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(SECOND);
    const [job] = await world.repository.listRunning();
    if (job !== undefined) await world.repository.failAbandoned(job, world.clock.now(), 'cut-off');
    world.handler.of('job-1').end();
    await world.pass(0);
    expect(world.logger.entries).toEqual([
      { level: 'warn', message, fields: { jobId: 'job-1', kind: 'prepare', state: 'done' } },
    ]);
  });

  it('is not in the log when it was saved, and only the answer was lost', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(SECOND);
    let first = true;
    app.interference = async (method, call) => {
      const answer = await call();
      if (method !== 'finish' || !first) return answer;
      first = false;
      throw new Error('connection lost');
    };
    world.handler.of('job-1').end();
    await world.pass(MINUTE);
    expect(await world.state('job-1')).toBe('done');
    expect(world.logger.contains('was not saved')).toBe(false);
  });
});

describe('[job-cycle] a database that does not answer for long', () => {
  /** Counts the calls that are out at the same time, and how many there were of each method. */
  class Counter {
    out = 0;
    most = 0;
    readonly calls = new Map<Method, number>();

    counting(interference: Interference): Interference {
      return async (method, call) => {
        this.out += 1;
        this.most = Math.max(this.most, this.out);
        this.calls.set(method, (this.calls.get(method) ?? 0) + 1);
        try {
          return await interference(method, call);
        } finally {
          this.out -= 1;
        }
      };
    }
  }

  /** It answers what only reads, and holds up every change. So does Postgres without its standby. */
  function holdUpChanges(): { interference: Interference; release: () => void } {
    const reads: readonly Method[] = ['find', 'listRunning', 'findOwner', 'findGrant', 'isActive'];
    let release: () => void = () => undefined;
    const released = new Promise<void>((resolve) => (release = resolve));
    const interference: Interference = async (method, call) => {
      if (!reads.includes(method)) await released;
      return call();
    };
    return { interference, release };
  }

  it('has no more than 3 calls out, and no waiting job fails, while changes are held up', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    await world.queue('job-3', cleo);
    const counter = new Counter();
    const { interference, release } = holdUpChanges();
    world.startApp({ prepare: (app) => (app.interference = counter.counting(interference)) });
    await world.pass(HOUR);
    expect(world.handler.started).toEqual([]);
    expect(counter.most).toBeLessThanOrEqual(3);
    // While it only waits, and asks nothing, it does not say that all is well.
    expect(world.logger.entries.map(({ level }) => level)).toEqual(['warn', 'error']);
    release();
    await world.pass(5 * SECOND);
    // Both claims are answered now. That does not make it more than two at a time.
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    world.handler.of('job-1').end();
    world.handler.of('job-2').end();
    await world.pass(5 * SECOND);
    world.handler.of('job-3').end();
    await world.pass(0);
    for (const id of ['job-1', 'job-2', 'job-3']) expect(await world.state(id)).toBe('done');
  });

  const changes: readonly Method[] = ['claimNext', 'tryToSave', 'beat', 'finish', 'failAbandoned'];

  /** Without its standby server, Postgres saves a change and does not say so. The app then gives it up. */
  const givingUpChanges =
    (world: World, isSaved = true): Interference =>
    async (method, call) => {
      if (!changes.includes(method)) return call();
      const undo = world.repository.remember();
      const answer = await call();
      // A change that finds nothing to change is a query that only reads.
      if (answer === undefined || answer === false) return answer;
      if (!isSaved) undo();
      await wait(world, MINUTE);
      throw new Error('no answer in time');
    };

  /** Those that do not wait any more, although they never ran. */
  const lostOf = async (world: World, all: readonly string[]): Promise<string[]> => {
    const states = await Promise.all(all.map((id) => world.state(id)));
    const started: readonly string[] = world.handler.started;
    return all.filter((id, i) => states[i] !== 'queued' && !started.includes(id));
  };

  it('loses only the 2 jobs that it has claimed when an outage begins before they are confirmed', async () => {
    const world = new World();
    const all = Array.from({ length: 12 }, (_, i) => `job-${String(i + 1)}`);
    for (const [i, id] of all.entries()) await world.queue(id, [ann, ben, cleo][i % 3] ?? ann);
    let isOut = false;
    const app = world.startApp({
      prepare: (one) => {
        const outage = givingUpChanges(world);
        one.interference = (method, call) => {
          isOut ||= method === 'beat';
          return isOut ? outage(method, call) : call();
        };
      },
    });
    await world.pass(HOUR);
    expect(await lostOf(world, all)).toEqual(['job-1', 'job-2']);
    expect(world.handler.started).toEqual([]);
    app.interference = passOn;
    await world.pass(MINUTE + 5 * SECOND);
    expect(world.handler.started).toHaveLength(2);
  });

  it.each([
    [1, 'saved', 5 * SECOND],
    [1, 'saved', HOUR],
    [1, 'not saved', 5 * SECOND],
    [2, 'saved', 5 * SECOND],
    [2, 'saved', HOUR],
    [2, 'not saved', 5 * SECOND],
  ] as const)(
    'loses 2 waiting jobs at most in each of %d app(s), whenever the outage begins (changes %s, jobs of %d ms)',
    async (apps, what, takes) => {
      const all = Array.from({ length: 16 }, (_, i) => `job-${String(i + 1)}`);
      for (let beginsAt = 1; beginsAt <= 14; beginsAt += 1) {
        const world = new World();
        for (const [i, id] of all.entries()) await world.queue(id, [ann, ben, cleo][i % 3] ?? ann);
        const outage = givingUpChanges(world, what === 'saved');
        let count = 0;
        let isOver = false;
        const interference: Interference = (method, call) => {
          if (changes.includes(method)) count += 1;
          return isOver || count < beginsAt ? call() : outage(method, call);
        };
        const run: JobHandler['run'] = async (job, hold) => {
          const stopped = new Promise<void>((resolve) => {
            hold.stop.addEventListener('abort', () => {
              resolve();
            });
          });
          await Promise.race([world.handler.run(job, hold), wait(world, takes), stopped]);
          world.handler.of(job.id).end();
          return { outcome: 'done' };
        };
        for (let app = 0; app < apps; app += 1) {
          world.startApp({
            handlers: { prepare: { run } },
            prepare: (one) => (one.interference = interference),
          });
        }
        await world.pass(HOUR);
        const lost = await lostOf(world, all);
        expect(lost.length, `begins at change ${String(beginsAt)}`).toBeLessThanOrEqual(2 * apps);
        isOver = true;
        await world.pass(takes === HOUR ? 5 * MINUTE : 10 * MINUTE);
        const { started } = world.handler;
        expect(new Set(started).size).toBe(started.length);
        expect(await lostOf(world, all)).toEqual(lost);
        if (takes < HOUR) expect(started.length + lost.length).toBe(all.length);
      }
    },
  );

  it('goes on trying first when a claim finds no job after a lost answer', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    const calls: Method[] = [];
    world.startApp({
      prepare: (app) => {
        app.interference = async <T>(method: Method, call: () => Promise<T>): Promise<T> => {
          if (method !== 'claimNext' && method !== 'tryToSave') return call();
          calls.push(method);
          const claims = calls.filter((one) => one === 'claimNext').length;
          if (method === 'claimNext' && claims === 1) return new Promise(() => undefined);
          // Another process was faster. That needs no change, so it says nothing about the database.
          if (method === 'claimNext' && claims === 2) return undefined as T;
          return call();
        };
      },
    });
    await world.pass(25 * SECOND);
    expect(calls.slice(0, 5)).toEqual([
      'claimNext',
      'tryToSave',
      'claimNext',
      'tryToSave',
      'claimNext',
    ]);
    expect(world.handler.started).toEqual(['job-1']);
  });

  it('does not try with a job of somebody it still works for', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({ limits: { jobsAtOnce: 3 } });
    await world.pass(SECOND);
    app.interference = (method, call) =>
      method === 'claimNext' ? new Promise(() => undefined) : call();
    const tries = vi.spyOn(world.repository, 'tryToSave');
    await world.queue('job-2', ben);
    await world.pass(MINUTE);
    expect(tries).toHaveBeenCalled();
    expect(new Set(tries.mock.calls.flat(2))).toEqual(new Set([ann]));
  });

  it.each([
    ['are saved', true],
    ['are not saved', false],
  ])(
    'loses no waiting job in an hour in which changes %s but not answered, when jobs run already',
    async (_what, isSaved) => {
      const world = new World();
      const people = [ann, ben, cleo];
      const all = Array.from({ length: 40 }, (_, i) => `job-${String(i + 1)}`);
      const queue = (from: number, to: number): Promise<unknown> =>
        Promise.all(all.slice(from, to).map((id, i) => world.queue(id, people[i % 3] ?? ann)));
      await queue(0, 30);
      const app = world.startApp({
        handlers: {
          prepare: {
            run: async (job, hold) => {
              const over = new Promise<void>((resolve) => {
                hold.stop.addEventListener('abort', () => {
                  resolve();
                });
              });
              await Promise.race([world.handler.run(job, hold), over]);
              return { outcome: 'done' };
            },
          },
        },
      });
      await world.pass(SECOND);
      expect(world.handler.started).toHaveLength(2);

      const counter = new Counter();
      app.interference = counter.counting(givingUpChanges(world, isSaved));
      await world.pass(HOUR / 2);
      // The queue gets shorter and longer meanwhile.
      await queue(30, 40);
      await world.pass(HOUR / 2);
      expect(world.handler.started).toHaveLength(2);
      expect(counter.most).toBeLessThanOrEqual(3);
      expect(await lostOf(world, all)).toEqual([]);

      app.interference = passOn;
      // What is out has to come back first.
      await world.pass(MINUTE + 5 * SECOND);
      expect(world.handler.started.length).toBeGreaterThan(2);
      const ended = new Set(world.handler.runs.slice(0, 2));
      for (let time = 0; time < 100; time += 1) {
        for (const run of world.handler.runs) if (!ended.has(run)) run.end();
        await world.pass(5 * SECOND);
      }
      await world.pass(5 * MINUTE);
      const { started } = world.handler;
      expect(new Set(started).size).toBe(started.length);
      expect(started).toHaveLength(all.length);
    },
  );

  it('does not lose a job that comes later in the same outage, after the queue was empty', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => (one.interference = givingUpChanges(world)),
    });
    await world.pass(5 * MINUTE);
    expect(await world.state('job-1')).toBe('failed');
    await world.queue('job-2', ben);
    await world.pass(30 * MINUTE);
    expect(await world.state('job-2')).toBe('queued');
    app.interference = passOn;
    await world.pass(75 * SECOND);
    expect(world.handler.started).toEqual(['job-2']);
  });

  it('does not say that all is well while the only waiting job is locked by its own try', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    let isLocked = false;
    world.startApp({
      prepare: (app) => {
        app.interference = async <T>(method: Method, call: () => Promise<T>): Promise<T> => {
          // Postgres skips a job that is locked, and it stays locked until its change is answered.
          if (method === 'tryToSave' && isLocked) return false as T;
          const answer = await call();
          if (method === 'listRunning' || answer === undefined || answer === false) return answer;
          if (method === 'tryToSave') isLocked = true;
          await wait(world, MINUTE);
          if (method === 'tryToSave') isLocked = false;
          throw new Error('no answer in time');
        };
      },
    });
    await world.pass(HOUR);
    expect(await world.state('job-2')).toBe('queued');
    const messages = world.logger.entries.map(({ message }) => message);
    expect(messages).not.toContain('The job queue works again');
  });

  it('says that the queue works again when no job waits after a lost answer', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    let isLost = false;
    world.startApp({
      prepare: (app) => {
        app.interference = async (method, call) => {
          const answer = await call();
          if (method !== 'claimNext' || isLost) return answer;
          isLost = true;
          return new Promise(() => undefined);
        };
      },
    });
    await world.pass(10 * MINUTE);
    expect(world.logger.entries.map(({ message }) => message)).toEqual([
      expect.stringContaining('did not answer a call for the job queue'),
      'The job queue works again',
      expect.stringContaining('A job was cut off'),
    ]);
  });

  it('has no more than 3 calls out when that happens while jobs run', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    await world.queue('job-3', cleo);
    const app = world.startApp();
    await world.pass(MINUTE);
    for (const id of ['job-1', 'job-2']) {
      const run = world.handler.of(id);
      run.stop.addEventListener('abort', () => {
        run.end({ outcome: 'failed' });
      });
    }
    const counter = new Counter();
    const { interference, release } = holdUpChanges();
    app.interference = counter.counting(interference);
    await world.pass(HOUR);
    expect(counter.most).toBeLessThanOrEqual(3);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    expect(await world.state('job-3')).toBe('queued');
    // Both jobs have ended, and only that cannot be saved. A start before it is would lose it.
    const [standsStill] = world.logger.entries.filter(({ level }) => level === 'error');
    expect(standsStill?.message).toContain('Do not start the app again before the database works');
    release();
    await world.pass(MINUTE);
    expect(await world.state('job-1')).toBe('failed');
    expect(await world.state('job-2')).toBe('failed');
    expect(await world.state('job-3')).toBe('running');
  });

  it('sends nothing more when nothing is answered, and says after a while that it stands still', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const counter = new Counter();
    const silent: Interference = () => new Promise(() => undefined);
    world.startApp({ prepare: (app) => (app.interference = counter.counting(silent)) });
    // The first call is given up after 10 seconds, and the 5 minutes count from then.
    await world.pass(5 * MINUTE + 9 * SECOND);
    expect(world.logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
    await world.pass(2 * SECOND);
    expect(world.logger.entries.filter(({ level }) => level === 'error')).toHaveLength(1);
    await world.pass(HOUR);
    expect([...counter.calls.values()].reduce((sum, count) => sum + count, 0)).toBe(3);
    expect(world.logger.entries.filter(({ level }) => level === 'error')).toEqual([
      {
        level: 'error',
        message:
          'For 5 minutes the database has refused calls of the job queue or not answered them. New ' +
          'jobs may not start. If the rest of the app works, start the app again',
        fields: { during: 'starting jobs, finding jobs that were cut off' },
      },
    ]);
  });

  it('does not advise to start the app again while a job is running well', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    app.interference = (method, call) =>
      method === 'claimNext' ? new Promise(() => undefined) : call();
    await world.queue('job-2', ben);
    await world.pass(6 * MINUTE);
    expect(world.handler.of('job-1').stop.aborted).toBe(false);
    expect(world.logger.entries.filter(({ level }) => level === 'error')).toEqual([
      {
        level: 'error',
        message:
          'For 5 minutes the database has refused calls of the job queue or not answered them. New ' +
          'jobs may not start. A job is still running, so let it end. If new jobs do not start ' +
          'after that, start the app again',
        fields: { during: 'starting jobs' },
      },
    ]);
  });

  it('does not say that a job has ended which was told to stop and goes on', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    const { interference, release } = holdUpChanges();
    app.interference = interference;
    await world.pass(10 * MINUTE);
    expect(world.handler.of('job-1').stop.aborted).toBe(true);
    const [, standsStill, ...more] = world.logger.entries.filter(({ level }) => level === 'error');
    expect(standsStill?.message).toMatch(/^For 5 minutes .* If the rest of the app works, start/);
    expect(more).toEqual([]);

    // The job had not done its work, so nothing is lost when the app starts again.
    release();
    world.handler.of('job-1').end({ outcome: 'failed' });
    await world.pass(MINUTE);
    expect(await world.state('job-1')).toBe('failed');
  });

  it('goes back to normal as soon as a job has started after an outage', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const counter = new Counter();
    const { interference, release } = holdUpChanges();
    const app = world.startApp({ prepare: (one) => (one.interference = interference) });
    // The second claim was given up after 30 seconds, so the next one is due only after 50.
    await world.pass(31 * SECOND);
    app.interference = counter.counting(passOn);
    release();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
    // No wait, and no try whether the database saves changes.
    await world.queue('job-2', ben);
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(counter.calls.get('tryToSave')).toBeUndefined();
  });

  it('does not say that it stands still while late jobs run in all places', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    const { interference, release } = holdUpChanges();
    world.startApp({ prepare: (app) => (app.interference = interference) });
    await world.pass(3 * MINUTE);
    release();
    await world.pass(20 * MINUTE);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    expect(world.logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
    expect(world.logger.entries.at(-1)?.message).toBe('The job queue works again');
  });

  it('claims less and less often while changes are answered, but always too late', async () => {
    const world = new World();
    const people = [ann, ben, cleo];
    for (let i = 1; i <= 60; i += 1) await world.queue(`job-${String(i)}`, people[i % 3] ?? ann);
    const counter = new Counter();
    world.startApp({
      prepare: (app) => {
        app.interference = counter.counting(async (method, call) => {
          const answer = await call();
          if (['claimNext', 'beat', 'finish'].includes(method)) await wait(world, 11 * SECOND);
          return answer;
        });
      },
    });
    await world.pass(HOUR);
    expect(world.handler.started).toEqual([]);
    // Each of these is a job that fails without having run.
    expect(counter.calls.get('claimNext')).toBeLessThan(20);
    expect(counter.most).toBeLessThanOrEqual(3);
  });

  it('ends a job at once whose record cannot be read, also when that answer is late', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    let first = true;
    world.startApp({
      prepare: (app) => {
        app.interference = async (method, call) => {
          const answer = await call();
          if (method !== 'claimNext' || !first) return answer;
          first = false;
          await wait(world, 20 * SECOND);
          throw new UnreadableJobError(asJobId('job-1'), undefined, { cause: new RangeError('x') });
        };
      },
    });
    await world.pass(21 * SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.logger.entries).toContainEqual({
      level: 'error',
      message: 'A job did not start: its record in the database could not be read',
      fields: { jobId: 'job-1', error: 'RangeError' },
    });
  });

  /** So it is once a query has a time limit of its own (#270): the connection comes back unused. */
  it('waits longer each time before it claims again, when the connection is closed in the end', async () => {
    const world = new World();
    const counter = new Counter();
    const app = world.startApp({
      prepare: (one) => {
        one.interference = counter.counting(async (method, call) => {
          const answer = await call();
          if (method !== 'claimNext') return answer;
          await wait(world, MINUTE);
          throw new Error('closed');
        });
      },
    });
    await world.pass(HOUR);
    expect(counter.calls.get('claimNext')).toBeLessThan(20);
    app.interference = counter.counting(passOn);
    await world.pass(6 * MINUTE);
    // From here on it is as before: it claims at once, without a question before each claim.
    const looks = (): number => counter.calls.get('listRunning') ?? 0;
    const before = looks();
    await world.pass(MINUTE);
    expect(looks() - before).toBeLessThanOrEqual(5);
    await world.queue('job-1', ann);
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1']);
    world.handler.of('job-1').end();
    await world.queue('job-2', ann);
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });
});

describe('[isolation-rule-4] a job that was cut off', () => {
  /** Lets a call through to the database, and then the process dies before it hears the answer. */
  const crashAfter =
    (app: AppProcess, method: Method): Interference =>
    async (called, call) => {
      const answer = await call();
      if (called === method) app.crash();
      return answer;
    };
  const crashBefore =
    (app: AppProcess, method: Method): Interference =>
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
          isActive: () => Promise.resolve(true),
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
    world.startApp({ prepare: (app) => (app.interference = slow(world, 3 * MINUTE)) });
    await world.pass(SECOND);
    world.startApp();
    await world.pass(10 * MINUTE);
    expect(world.handler.started).toEqual(['job-2']);
    expect(await world.state('job-1')).toBe('failed');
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

describe('[isolation-rule-4] a job that ended', () => {
  it('stays ours until its end is saved, however long that takes', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const app = world.startApp();
    world.startApp();
    await world.pass(MINUTE);
    app.interference = (method, call) =>
      method === 'finish' ? Promise.reject(new Error('disk full')) : call();
    world.handler.of('job-1').end();
    await world.pass(10 * MINUTE);
    expect(await world.state('job-1')).toBe('running');
    expect(world.handler.started).toEqual(['job-1']);
    app.interference = (_method, call) => call();
    await world.pass(5 * SECOND);
    expect(await world.state('job-1')).toBe('done');
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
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

  it.each<[string, (world: World) => void]>([
    ['the right', (world) => (world.rights = new FakeAccessRepository())],
    [
      'the account',
      (world) => {
        world.repository.removeAccount(owner);
      },
    ],
  ])('lets a job go on when %s is taken away while it runs', async (_what, takeAway) => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(MINUTE);
    takeAway(world);
    await world.pass(10 * MINUTE);
    const run = world.handler.of('job-1');
    expect(await run.confirm()).toBe(true);
    run.end();
    await world.pass(0);
    expect(await world.state('job-1')).toBe('done');
  });

  it('does not run a job when the right cannot be checked', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.rights = {
      findOwner: () => Promise.reject(new Error('marker-text')),
      findGrant: () => Promise.resolve({ right: 'manage', permissions: [] }),
      isActive: () => Promise.resolve(true),
    };
    world.startApp();
    await world.pass(3 * SECOND);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    // A refusal is an answer, so it is not tried once more.
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job did not start: the right to manage the person could not be checked',
        fields: { jobId: 'job-1', kind: 'prepare', error: 'Error' },
      },
    ]);
  });
});

describe('[isolation-rule-6] nothing private gets into the record or the log', () => {
  class MailError extends Error {
    readonly code = 'ECONNRESET';
  }

  it('keeps the text of an error out of both', async () => {
    const world = new World();
    await world.queue('job-1', ann, { arguments: { letters: ['req-1a2b3c4d'] } });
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
      arguments: { letters: ['req-1a2b3c4d'] },
      requestedBy: owner,
      createdAt: record?.createdAt,
      startedAt: record?.startedAt,
      finishedAt: record?.finishedAt,
      exitCode: undefined,
      failure: 'other',
    });
    expect(world.logger.contains('req-')).toBe(false);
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

  /** The adapter logs the same two for a job in which it started upstream, and has no job id. */
  it('says why upstream did not do its work, in the words of the app', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    world.startApp();
    await world.pass(0);
    const error = new UpstreamError('disk', 'Upstream cannot save: the disk is full or read-only');
    error.stack = 'marker-stack';
    error.cause = new Error('marker-cause');
    world.handler.of('job-1').fail(error);
    await world.pass(0);
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job failed',
        fields: {
          jobId: 'job-1',
          kind: 'prepare',
          error: 'UpstreamError',
          failure: 'disk',
          reason: 'Upstream cannot save: the disk is full or read-only',
        },
      },
    ]);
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

  it('waits long enough for a job whose upstream has to be killed', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const { runner, timers } = world.startApp();
    await world.pass(MINUTE);
    const run = world.handler.of('job-1');
    run.stop.addEventListener('abort', () => {
      // The MCP client gives upstream 3 seconds to end by itself. The rest is for a slow machine.
      timers.after(6 * SECOND, () => {
        run.end({ outcome: 'failed' });
      });
    });
    let stopped: boolean | undefined;
    void runner.stop().then((result) => (stopped = result));
    await world.pass(6 * SECOND);
    expect(stopped).toBe(true);
    expect(await world.state('job-1')).toBe('failed');
  });

  it('does not wait for ever, and keeps the person until the job has really ended', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ann);
    const { runner } = world.startApp();
    await world.pass(MINUTE);
    let stopped: boolean | undefined;
    void runner.stop().then((result) => (stopped = result));
    // The server has 8 seconds in all, and closes the database in the last one and a half.
    await world.pass(6.5 * SECOND);
    expect(stopped).toBe(false);
    expect(world.logger.entries.at(-1)).toEqual({
      level: 'warn',
      message:
        'A job has not ended in time before the app stops. ' +
        'It counts as failed about 2 minutes after the next start',
      fields: { jobId: 'job-1', kind: 'prepare' },
    });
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
    await world.pass(3 * SECOND);
    expect(await world.state('job-1')).toBe('done');
    expect(world.timers.count).toBe(0);
  });

  it.each([
    ['in time', 0],
    ['late', 20 * SECOND],
  ])('waits for a claim that is still out and answered %s', async (_when, before) => {
    const world = new World();
    await world.queue('job-1', ann);
    let answer: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => (answer = resolve));
    const app = world.startApp({
      prepare: (one) => {
        one.interference = async (method, call) => {
          const result = await call();
          if (method === 'claimNext') await answered;
          return result;
        };
      },
    });
    await world.pass(before);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(5 * SECOND);
    expect(stopped).toBeUndefined();
    answer();
    await world.pass(0);
    expect(stopped).toBe(true);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.logger.entries).toContainEqual({
      level: 'warn',
      message: 'A job did not start: the app is stopping',
      fields: { jobId: 'job-1', kind: 'prepare' },
    });
  });

  it('leaves a job in the queue whose claim was still waiting for its turn', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp();
    await world.pass(MINUTE);
    const run = world.handler.of('job-1');
    run.stop.addEventListener('abort', () => {
      run.end({ outcome: 'failed' });
    });
    // These three questions are all that may be out at once.
    app.interference = slow(world, 4 * SECOND);
    for (let i = 0; i < 3; i += 1) void run.confirm();
    await world.queue('job-2', ben);
    await world.pass(3 * SECOND);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(6.5 * SECOND);
    expect(stopped).toBe(true);
    expect(await world.state('job-1')).toBe('failed');
    expect(await world.state('job-2')).toBe('queued');
    expect(world.logger.contains('job-2')).toBe(false);
  });

  it('says that a job may be marked as running when a claim is not answered before the app stops', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => {
        one.interference = async (method, call) => {
          const answer = await call();
          return method === 'claimNext' ? new Promise(() => undefined) : answer;
        };
      },
    });
    await world.pass(MINUTE);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(7 * SECOND);
    expect(stopped).toBe(false);
    expect(await world.state('job-1')).toBe('running');
    expect(world.logger.entries.at(-1)).toEqual({
      level: 'warn',
      message:
        'The app stops before the database has said whether one more job is marked as running. ' +
        'Such a job counts as failed about 2 minutes after the next start',
      fields: {},
    });
    expect(world.timers.count).toBe(0);
  });

  it('does not start a job whose claim was answered after the runner was told to stop', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const app = world.startApp({
      prepare: (one) => (one.interference = slow(world, SECOND)),
    });
    await world.pass(0);
    let stopped: boolean | undefined;
    void app.runner.stop().then((result) => (stopped = result));
    await world.pass(5 * SECOND);
    expect(stopped).toBe(true);
    expect(world.handler.started).toEqual([]);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.timers.count).toBe(0);
  });
});
