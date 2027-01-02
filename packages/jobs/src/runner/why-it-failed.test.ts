import {
  PersonFolderError,
  UnreadableJobError,
  UpstreamError,
  asJobId,
  type JobArguments,
  type JobFailure,
  type NewJob,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  TELLING,
  World,
  ann,
  ben,
  everybodyManagedBy,
  helper,
  owner,
  type AppProcess,
  type Interference,
  type Method,
} from './test-support.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Longer than it takes until a job counts as cut off, and until people are told of it. */
const LONG = 5 * MINUTE;

/** Lets everything through except these, for which this happens instead. */
const at =
  (methods: readonly Method[], instead: Interference): Interference =>
  (method, call) =>
    methods.includes(method) ? instead(method, call) : call();
const never: Interference = () => new Promise(() => undefined);
const refused =
  (error: Error): Interference =>
  () =>
    Promise.reject(error);
const lost: Interference = async (_method, call) => {
  await call();
  throw new Error('the connection was lost');
};

/** The app that has the job goes away without a word, and is started again. */
async function crash(world: World, app: AppProcess): Promise<void> {
  app.crash();
  world.startApp();
  await world.pass(LONG);
}

interface Way {
  readonly how: string;
  readonly reason: JobFailure;
  readonly more?: Parameters<World['queue']>[2];
  /** Happens before the app starts. */
  readonly before?: (world: World, app: AppProcess) => void;
  /** Happens when the job had time to start. */
  readonly after?: (world: World, app: AppProcess) => unknown;
  /** Whether its handler ever ran. */
  readonly ran: boolean;
}

const failing = (error: unknown) => (world: World) => {
  world.handler.of('job-1').fail(error);
};
const folderIsGone = new PersonFolderError('missing', 'marker', 'this-person');

const WAYS: readonly Way[] = [
  {
    how: 'its handler says so, and not why',
    reason: 'other',
    after: ({ handler }) => {
      handler.of('job-1').end({ outcome: 'failed', exitCode: 1 });
    },
    ran: true,
  },
  {
    how: 'its handler says why',
    reason: 'folder',
    after: ({ handler }) => {
      handler.of('job-1').end({ outcome: 'failed', failure: 'folder' });
    },
    ran: true,
  },
  {
    how: 'upstream did not do its work',
    reason: 'upstream',
    after: failing(new UpstreamError('not-finished', 'marker')),
    ran: true,
  },
  { how: 'the folder is gone', reason: 'folder', after: failing(folderIsGone), ran: true },
  {
    how: 'the disk is full',
    reason: 'system',
    after: failing(new UpstreamError('disk', 'marker')),
    ran: true,
  },
  { how: 'something else went wrong', reason: 'other', after: failing('marker'), ran: true },
  {
    how: 'it took too long, whatever it says then',
    reason: 'took-too-long',
    after: async (world) => {
      await world.pass(31 * MINUTE);
      world.handler.of('job-1').end({ outcome: 'failed', failure: 'upstream' });
    },
    ran: true,
  },
  {
    how: 'it took too long, and upstream was killed for it',
    reason: 'took-too-long',
    after: async (world) => {
      await world.pass(31 * MINUTE);
      world.handler.of('job-1').fail(new UpstreamError('not-finished', 'marker'));
    },
    ran: true,
  },
  {
    how: 'the app was stopped, and people are told by the next one',
    reason: 'app-stopped',
    after: async (world, app) => {
      const { stop, end } = world.handler.of('job-1');
      stop.addEventListener('abort', () => {
        end({ outcome: 'failed' });
      });
      await app.runner.stop();
      expect(world.raised).toEqual([]);
      world.startApp();
    },
    ran: true,
  },
  {
    how: 'the database heard no sign of life for a minute',
    reason: 'cut-off',
    after: async (world, app) => {
      app.interference = at(['beat'], refused(new Error('away')));
      await world.pass(MINUTE + SECOND);
      app.interference = at([], never);
      world.handler.of('job-1').end();
    },
    ran: true,
  },
  { how: 'its app crashed while it was at work', reason: 'cut-off', after: crash, ran: true },
  {
    how: 'its app crashed after it had ended, before that was saved',
    reason: 'cut-off',
    before: (_world, app) => {
      app.interference = at(['finish'], never);
    },
    after: async (world, app) => {
      world.handler.of('job-1').end();
      await crash(world, app);
    },
    ran: true,
  },
  {
    how: 'its app crashed right after the claim',
    reason: 'not-started',
    before: (_world, app) => {
      app.interference = at(['claimNext'], async (_method, call) => {
        await call();
        return new Promise(() => undefined);
      });
    },
    after: crash,
    ran: false,
  },
  {
    how: 'its app crashed while it asked whether the job may start',
    reason: 'not-started',
    before: (_world, app) => {
      app.interference = at(['findOwner', 'findGrant'], never);
    },
    after: crash,
    ran: false,
  },
  {
    how: 'the database never confirmed that it may start',
    reason: 'not-started',
    before: (_world, app) => {
      app.interference = at(['beat'], refused(new Error('away')));
    },
    ran: false,
  },
  {
    how: 'this version of the app has no handler for it',
    reason: 'not-started',
    more: { kind: 'chase' },
    ran: false,
  },
  {
    how: 'this version of the app does not know what it is about',
    reason: 'not-started',
    before: ({ repository }) => {
      const claimNext = repository.claimNext.bind(repository);
      repository.claimNext = async (claim) => {
        const job = await claimNext(claim);
        return job && { ...job, arguments: { unknown: 1 } as JobArguments };
      };
    },
    ran: false,
  },
  {
    how: 'its record cannot be read',
    reason: 'not-started',
    before: (_world, app) => {
      app.interference = at(['claimNext'], async (_method, call) => {
        if ((await call()) !== undefined) {
          throw new UnreadableJobError(asJobId('job-1'), 'created_at', { cause: 'marker' });
        }
        return call();
      });
    },
    ran: false,
  },
  {
    how: 'the right to manage the person cannot be checked',
    reason: 'not-started',
    before: (_world, app) => {
      app.interference = at(['findOwner'], refused(new Error('marker')));
    },
    ran: false,
  },
  {
    how: 'whoever asked for it may not manage the person',
    reason: 'not-allowed',
    more: { requestedBy: helper },
    ran: false,
  },
  {
    how: 'whoever asked for it has no account any more',
    reason: 'not-allowed',
    before: ({ repository }) => {
      repository.removeAccount(helper);
    },
    more: { requestedBy: helper },
    ran: false,
  },
  {
    how: 'an admin disabled the account of whoever asked for it, after it was queued',
    reason: 'not-allowed',
    before: (world) => {
      world.rights = everybodyManagedBy(owner).setActive(owner, false);
    },
    ran: false,
  },
  {
    how: 'the database lost that it was started before',
    reason: 'cut-off',
    before: ({ repository, handler }) => {
      const bringBack = repository.remember();
      const run = handler.run.bind(handler);
      handler.run = (...given) => {
        bringBack();
        return run(...given);
      };
    },
    after: async (world) => {
      await world.pass(20 * SECOND);
      world.handler.of('job-1').end();
    },
    ran: true,
  },
];

describe('[job-cycle] a job that failed', () => {
  it.each(WAYS)('because $how: $reason', async ({ reason, more, before, after, ran }) => {
    const world = new World();
    await world.queue('job-1', ann, more);
    const app = world.startApp({
      prepare: (one) => {
        before?.(world, one);
      },
    });
    await world.pass(0);
    await after?.(world, app);
    await world.pass(LONG);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.handler.started.includes(asJobId('job-1'))).toBe(ran);
    expect(await world.reasons('job-1')).toEqual({ saved: reason, raised: [reason] });
    // Each of these is worth more than its words, which are in the log at most.
    expect(JSON.stringify([await world.job('job-1'), world.raised])).not.toContain('marker');
  });

  it('is told about once, and one that is done is not', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    world.startApp();
    world.startApp();
    await world.pass(0);
    world.handler.of('job-1').end({ outcome: 'failed' });
    world.handler.of('job-2').end();
    await world.pass(LONG);
    expect(world.raised).toEqual([
      { job: 'job-1', person: ann, happened: { kind: 'job_failed', payload: { reason: 'other' } } },
    ]);
  });
});

describe('[job-cycle] a job that this process has started, and whose start the database has lost', () => {
  /** The database forgets the start of `job-1`, which has ended or still goes on. */
  async function forgotten(): Promise<{ world: World; app: AppProcess }> {
    const world = new World();
    await world.queue('job-1', ann);
    const bringBack = world.repository.remember();
    const app = world.startApp();
    await world.pass(0);
    bringBack();
    return { world, app };
  }

  it('never counts as one that did not start when the app is stopping', async () => {
    const { world, app } = await forgotten();
    world.handler.of('job-1').end();
    let answer: () => void = () => undefined;
    app.interference = at(['claimNext'], async (_method, call) => {
      const claimed = await call();
      await new Promise<void>((resolve) => (answer = resolve));
      return claimed;
    });
    await world.pass(5 * SECOND);
    expect(await world.state('job-1')).toBe('running');
    const stopped = app.runner.stop();
    answer();
    expect(await stopped).toBe(true);
    expect((await world.reasons('job-1')).saved).toBe('cut-off');
    expect(world.handler.started).toEqual(['job-1']);
  });

  it('never counts as one that did not start while an earlier job of the person goes on', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    const bringBack = world.repository.remember();
    const app = world.startApp();
    await world.pass(0);
    world.handler.of('job-1').end();
    await world.pass(SECOND);
    bringBack();
    // The claim is out for so long that another job of the person starts meanwhile.
    let answer: () => void = () => undefined;
    let isFirst = true;
    app.interference = at(['claimNext'], async (_method, call) => {
      if (!isFirst) return call();
      isFirst = false;
      const claimed = await call();
      bringBack();
      world.repository.removePerson(ann);
      await world.queue('job-2', ann);
      await new Promise<void>((resolve) => (answer = resolve));
      return claimed;
    });
    await world.pass(MINUTE);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
    const ends: unknown[] = [];
    const finish = world.repository.finish.bind(world.repository);
    world.repository.finish = (start, end) => {
      ends.push([start.id, end.state === 'failed' ? end.failure : end.state]);
      return finish(start, end);
    };
    answer();
    await world.pass(SECOND);
    expect(ends).toEqual([['job-1', 'cut-off']]);
    expect(world.handler.started).toEqual(['job-1', 'job-2']);
  });

  it('never counts as one that did not start when its record cannot be read', async () => {
    const { world, app } = await forgotten();
    world.handler.of('job-1').end();
    app.interference = at(['claimNext'], async (_method, call) => {
      if ((await call()) === undefined) return call();
      throw new UnreadableJobError(asJobId('job-1'), 'created_at', { cause: 'marker' });
    });
    await world.pass(5 * SECOND);
    expect((await world.reasons('job-1')).saved).toBe('cut-off');
  });
});

describe('[isolation-rule-6] the reason of a failed job', () => {
  it('never has anything of what a handler said or threw', async () => {
    const world = new World();
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    world.startApp();
    await world.pass(0);
    const text = 'marker: Dear Ann, ann@example.org';
    world.handler.of('job-1').end({ outcome: 'failed', failure: text as JobFailure });
    world.handler.of('job-2').fail(Object.assign(new Error(text), { failure: text }));
    await world.pass(LONG);
    for (const id of ['job-1', 'job-2']) {
      expect(await world.reasons(id)).toEqual({ saved: 'other', raised: ['other'] });
    }
    expect(world.logger.contains('marker')).toBe(false);
  });
});

describe('[job-cycle] telling people of a failed job when something goes wrong', () => {
  /** A world with an app in which Ann's job has just failed, and nobody was told yet. */
  async function justFailed(
    telling: Interference,
    more: Partial<NewJob> = {},
  ): Promise<{ world: World; app: AppProcess }> {
    const world = new World();
    await world.queue('job-1', ann, more);
    const app = world.startApp();
    await world.pass(0);
    app.whenTelling = telling;
    world.handler.of('job-1').end({ outcome: 'failed', failure: 'upstream' });
    await world.pass(SECOND);
    expect(await world.state('job-1')).toBe('failed');
    expect(world.raised).toEqual([]);
    return { world, app };
  }
  const about = { saved: 'upstream', raised: ['upstream'] };
  const entriesOf = ({ logger }: World) =>
    logger.entries.filter(({ message }) => message.includes('told'));

  it.each<[Method, string]>([
    ['listUntold', 'The app could not look for failed jobs of which nobody was told yet'],
    ['lastTold', 'Nobody could be told yet that a job failed'],
    ['raise', 'Nobody could be told yet that a job failed'],
  ])('is tried until it works when %s fails, and is in the log once', async (method, what) => {
    const cause = Object.assign(new Error('marker'), { code: 'ECONNREFUSED' });
    const { world, app } = await justFailed(at([method], refused(cause)), {
      origin: 'schedule',
    });
    await world.pass(LONG);
    expect(world.raised).toEqual([]);
    expect(entriesOf(world)).toEqual([
      {
        level: 'warn',
        message: `${what}. Trying again`,
        fields: {
          ...(method === 'listUntold' ? {} : { jobId: 'job-1' }),
          error: 'Error',
          code: 'ECONNREFUSED',
        },
      },
    ]);
    app.whenTelling = at([], never);
    await world.pass(20 * SECOND);
    expect(await world.reasons('job-1')).toEqual(about);
    await world.pass(LONG);
    expect(await world.reasons('job-1')).toEqual(about);
    // The next time is another one.
    app.whenTelling = at([method], refused(cause));
    await world.queue('job-2', ann, { origin: 'schedule' });
    await world.pass(5 * SECOND);
    world.handler.of('job-2').end({ outcome: 'failed' });
    await world.pass(LONG);
    expect(entriesOf(world)).toHaveLength(2);
  });

  /** So many jobs of Ann that have failed, and then one of Ben. Nobody was told of them. */
  async function manyFailed(world: World, ofAnn: number): Promise<void> {
    const people = [...Array.from({ length: ofAnn }, () => ann), ben];
    for (const [index, person] of people.entries()) {
      await world.queue(`job-${String(index + 1)}`, person);
      const mark = `mark-${String(index)}`;
      const finishedAt = world.clock.now();
      const job = await world.repository.claimNext({ mark, startedAt: finishedAt, except: [] });
      if (job === undefined) throw new Error('Expected a job');
      const end = { state: 'failed', exitCode: undefined, finishedAt, failure: 'other' } as const;
      await world.repository.finish({ id: job.id, mark }, end);
      world.clock.advanceMs(1);
    }
  }

  it('ends when the app is told to stop, and the next one tells the rest', async () => {
    const world = new World();
    await manyFailed(world, 1);
    let answer: () => void = () => undefined;
    const app = world.startApp({
      prepare: (one) => {
        one.whenTelling = at(['raise'], async (_method, call) => {
          await new Promise<void>((resolve) => (answer = resolve));
          return call();
        });
      },
    });
    await world.pass(0);
    const stopped = app.runner.stop();
    answer();
    expect(await stopped).toBe(true);
    expect(world.raised.map(({ job }) => job)).toEqual(['job-1']);
    world.startApp();
    await world.pass(0);
    expect(world.raised.map(({ job }) => job)).toEqual(['job-1', 'job-2']);
  });

  it('is done for 100 jobs at a time, and for the rest at the next look', async () => {
    const world = new World();
    await manyFailed(world, 149);
    world.startApp();
    await world.pass(0);
    const numbers = Array.from({ length: 150 }, (_, index) => `job-${String(index + 1)}`);
    expect(world.raised.map(({ job }) => job)).toEqual(numbers.slice(0, 100));
    await world.pass(16 * SECOND);
    expect(world.raised.map(({ job }) => job)).toEqual(numbers);
  });

  it('comes to everybody although more jobs than that go wrong each time', async () => {
    const world = new World();
    await manyFailed(world, 250);
    const { raise } = world.events;
    let tried = 0;
    world.events.raise = (person, ...rest) => {
      if (person !== ann) return raise(person, ...rest);
      tried += 1;
      return Promise.reject(new Error('marker'));
    };
    world.startApp();
    await world.pass(0);
    expect(tried).toBe(100);
    await world.pass(31 * SECOND);
    expect(world.raised.map(({ person }) => person)).toEqual([ben]);
    await world.pass(LONG);
    expect(entriesOf(world)).toHaveLength(1);
    // Those that went wrong take turns, and are not given up.
    world.events.raise = (person, id, all) =>
      id === 'job-200' ? raise(person, id, all) : Promise.reject(new Error('marker'));
    await world.pass(46 * SECOND);
    expect(world.raised.map(({ job }) => job)).toEqual(['job-251', 'job-200']);
    world.events.raise = raise;
    await world.pass(MINUTE);
    expect(new Set(world.raised.map(({ job }) => job)).size).toBe(251);
  });

  it('is done by another process when this one crashes before it', async () => {
    const { world, app } = await justFailed(at([], never));
    app.crash();
    world.startApp();
    await world.pass(0);
    expect(await world.reasons('job-1')).toEqual(about);
  });

  it('says it again only when nobody can know that it was said', async () => {
    const { world, app } = await justFailed(at(['raise'], lost));
    await world.pass(20 * SECOND);
    app.whenTelling = at(['markTold'], lost);
    await world.pass(LONG);
    // The same, which the database joins to the first one. See the tests in `packages/db`.
    expect(await world.reasons('job-1')).toEqual({ ...about, raised: ['upstream', 'upstream'] });
  });

  it('does not keep others from being told when it goes wrong for one person only', async () => {
    const world = new World();
    const { raise } = world.events;
    world.events.raise = (person, ...rest) =>
      person === ann ? Promise.reject(new Error('marker')) : raise(person, ...rest);
    await world.queue('job-1', ann);
    await world.queue('job-2', ben);
    world.startApp();
    await world.pass(0);
    world.handler.of('job-1').end({ outcome: 'failed' });
    await world.pass(SECOND);
    world.handler.of('job-2').end({ outcome: 'failed' });
    await world.pass(LONG);
    expect((await world.reasons('job-1')).raised).toEqual([]);
    expect((await world.reasons('job-2')).raised).toEqual(['other']);
    expect(entriesOf(world)).toHaveLength(1);
  });

  it.each(TELLING)(
    'has one call out at most, and holds up no job, when %s is never answered',
    async (method) => {
      let most = 0;
      let out = 0;
      const { world } = await justFailed(
        at([method], () => {
          out += 1;
          most = Math.max(most, out);
          return new Promise(() => undefined);
        }),
        // So that each of the calls is made.
        { origin: 'schedule' },
      );
      await world.queue('job-2', ann);
      await world.queue('job-3', ben);
      await world.pass(20 * MINUTE);
      for (const id of ['job-2', 'job-3']) {
        expect(world.handler.of(id).stop.aborted).toBe(false);
        world.handler.of(id).end();
      }
      await world.pass(SECOND);
      expect(await world.state('job-2')).toBe('done');
      expect(await world.state('job-3')).toBe('done');
      expect(most).toBe(1);
      expect(world.logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
    },
  );
});
