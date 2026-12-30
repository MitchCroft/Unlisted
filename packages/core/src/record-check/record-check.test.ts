import {
  FakeClock,
  FakeOpenJobs,
  FakeRequestRepository,
  FakeTimers,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asJobId, asPersonId, type PersonId } from '../ids.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import { PersonFolderError, type KnownPeople } from '../ports/person-folders.js';
import type { RecordMark, RequestRepository, StoredMark } from '../ports/request-repository.js';
import { UpstreamError, type UpstreamRecord } from '../ports/upstream.js';
import { RequestReadModel } from '../requests/read-model.js';
import { draft, record, ref, sent, waits } from '../requests/test-support.js';
import { RecordCheck } from './record-check.js';

const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');
const admin = { accountId: asAccountId('account-admin'), role: 'admin' } as const;
const user = { accountId: asAccountId('account-user'), role: 'user' } as const;
/** Stands for anything personal. */
const MARKER = 'marker-of-something-personal';
const EMPTY: UpstreamRecord = { ...record([]), fingerprint: undefined };

const DRAFTS = record([draft('alpha'), draft('bravo')], [waits('alpha'), waits('bravo')], 'drafts');
const HALF = record([sent('alpha'), draft('bravo')], [waits('bravo')], 'half');
const ALL_SENT = record([sent('alpha'), sent('bravo')], [], 'all-sent');
/** The same letters that went, and another list of who is left out, for example. */
const OTHER = { ...ALL_SENT, fingerprint: 'other' };

const NO_MARK: RecordMark = { kind: 'none' };
const damaged = new UpstreamError('unreadable-record', 'The record is damaged');
const missing = new PersonFolderError('missing', `gone: ${MARKER}`, 'this-person');
const noAnswer = Object.assign(new Error(MARKER), { code: 'ECONNREFUSED' });

/** Two people with folders. What one process of the app remembers is in `app`, and `restart` ends it. */
function world() {
  const repository = new FakeRequestRepository();
  const [clock, timers, logger] = [new FakeClock(), new FakeTimers(), new RecordingLogger()];
  const jobs = new FakeOpenJobs();
  const folders = new Map<PersonId, UpstreamRecord | Error>();
  /** Takes the place of what the database does when it is called. */
  const database: Partial<
    Pick<RequestRepository, 'load' | 'replaceMark'> & Pick<KnownPeople, 'folderStatus'>
  > = {};
  let reads = 0;
  const gateway = {
    readRecord: async (personId: PersonId): Promise<UpstreamRecord> => {
      reads += 1;
      await database.folderStatus?.(personId);
      const found = folders.get(personId) ?? EMPTY;
      if (found instanceof Error) throw found;
      return found;
    },
  };
  const start = () => {
    const connection: Pick<RequestRepository, 'load' | 'save' | 'replaceMark'> = {
      load: (...given) => (database.load ?? repository.load.bind(repository))(...given),
      save: (...given) => repository.save(...given),
      replaceMark: (...given) =>
        (database.replaceMark ?? repository.replaceMark.bind(repository))(...given),
    };
    const readModel = new RequestReadModel({ gateway, repository: connection, clock, logger });
    const parts = { gateway, repository: connection, readModel, jobs, timers, logger };
    return { readModel, check: new RecordCheck(parts) };
  };

  let app = start();
  let number = 0;
  const started: string[] = [];
  /** Runs one job, which does this in the folder. It is done, unless `work` has another result. */
  const run = (work: () => unknown, personId = ann): Promise<JobResult> => {
    number += 1;
    const job = jobOf(`job-${String(number)}`, personId);
    const inner: JobHandler = {
      run: async (given) => {
        started.push(given.id);
        return ((await work()) as JobResult | undefined) ?? { outcome: 'done' };
      },
    };
    const guarded = app.check.guard({ prepare: inner }).prepare;
    if (guarded === undefined) throw new Error('Expected a handler');
    return guarded.run(job, HOLD);
  };
  const put = (folder: UpstreamRecord | Error, personId = ann): void => {
    folders.set(personId, folder);
  };
  return {
    repository,
    timers,
    logger,
    jobs,
    database,
    started,
    put,
    run,
    /** A job that leaves the folder like this. */
    leave: (folder: UpstreamRecord | Error, personId = ann) =>
      run(() => {
        put(folder, personId);
      }, personId),
    /** Whether a job of the person starts now. It changes nothing. */
    starts: async (personId = ann): Promise<boolean> => {
      const before = started.length;
      const { outcome } = await run(() => undefined, personId);
      expect(outcome).toBe(started.length > before ? 'done' : 'failed');
      return started.length > before;
    },
    /** The app stops, whatever it was doing, and starts again. */
    restart: (): void => {
      app = start();
    },
    app: () => app,
    reads: () => reads,
    markOf: async (personId = ann): Promise<StoredMark | undefined> =>
      (await repository.load(personId))?.mark,
  };
}

const jobOf = (id: string, personId: PersonId): Job => ({
  id: asJobId(id),
  personId,
  kind: 'prepare',
  state: 'running',
  arguments: {},
  requestedBy: user.accountId,
  createdAt: new Date(0),
  startedAt: new Date(0),
  finishedAt: undefined,
  exitCode: undefined,
});

const HOLD: JobHold = {
  stop: { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined },
  confirm: () => Promise.resolve(true),
};
/** A job that is still at work when the app is gone. */
const cutOff = (): Promise<undefined> => new Promise(() => undefined);

describe('[isolation-rule-7] a job for a person whose folder is as the last job left it', () => {
  it('runs, whatever the jobs before it did, and nothing is in the log', async () => {
    const it = world();
    expect(await it.leave(EMPTY)).toEqual({ outcome: 'done' });
    expect(await it.leave(DRAFTS)).toEqual({ outcome: 'done' });
    // It fails after it changed something.
    const failed = await it.run(() => {
      it.put(HALF);
      return Promise.resolve({ outcome: 'failed', exitCode: 3 });
    });
    expect(failed).toEqual({ outcome: 'failed', exitCode: 3 });
    const error = new Error('Something is wrong');
    const thrown = it.run(() => {
      it.put(ALL_SENT);
      return Promise.reject(error);
    });
    await expect(thrown).rejects.toBe(error);
    it.restart();
    expect(await it.starts()).toBe(true);
    expect(await it.starts()).toBe(true);
    expect(it.started).toHaveLength(6);
    expect(it.logger.entries).toEqual([]);
    expect(it.timers.count).toBe(0);
  });

  it('gets the job, and what the runner gives it, unchanged', async () => {
    const { app } = world();
    const given: unknown[] = [];
    const handler: JobHandler = {
      run: (...all) => {
        given.push(...all);
        return Promise.resolve({ outcome: 'done', exitCode: 0 });
      },
    };
    const guarded = app().check.guard({ prepare: handler, act: handler });
    expect(Object.keys(guarded)).toEqual(['prepare', 'act']);
    const job = jobOf('job-1', ann);
    expect(await guarded.act?.run(job, HOLD)).toEqual({ outcome: 'done', exitCode: 0 });
    expect(given[0]).toBe(job);
    expect(given[1]).toBe(HOLD);
  });

  it('runs after the read model was rebuilt, inside a job or between two', async () => {
    const it = world();
    await it.run(async () => {
      it.put(HALF);
      await it.app().readModel.rebuild(ann);
      return undefined;
    });
    await it.app().readModel.rebuild(ann);
    expect(await it.starts()).toBe(true);
  });
});

describe('[isolation-rule-7] a job for a person whose folder is another one', () => {
  /** Ann has had two jobs, and the app has read what they did. Ben has had one. */
  async function withHistory() {
    const it = world();
    await it.leave(DRAFTS);
    await it.leave(ALL_SENT);
    await it.app().readModel.rebuild(ann);
    await it.leave(HALF, ben);
    return it;
  }

  it('does not start until the right copy is back, and others are not held up', async () => {
    const it = await withHistory();
    const before = await it.repository.load(ann);
    it.put(HALF);
    expect(await it.starts()).toBe(false);
    expect(await it.starts()).toBe(false);
    expect(await it.starts(ben)).toBe(true);
    expect(await it.repository.load(ann)).toEqual(before);
    it.restart();
    expect(await it.starts()).toBe(false);

    it.put(ALL_SENT);
    expect(await it.starts()).toBe(true);
  });

  it('is in the log once, and again when it happens again', async () => {
    const it = await withHistory();
    for (const folder of [HALF, HALF, DRAFTS, OTHER, HALF, ALL_SENT, HALF, HALF]) {
      it.put(folder);
      await it.starts();
    }
    expect(
      it.logger.entries.map(({ message }) => /is older|another one/.exec(message)?.[0]),
    ).toEqual(['is older', 'another one', 'is older', 'is older']);
  });

  it.each([
    ['lacks a letter that went', HALF, /is older than/],
    ['has the same letters, and something else is different', OTHER, /is another one than/],
    ['is not there any more', EMPTY, /is gone from/],
  ])('says what to check when the record %s', async (_name, folder, words) => {
    const it = await withHistory();
    it.put(folder);
    expect(await it.starts()).toBe(false);
    expect(it.logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringMatching(words) as string,
        fields: { personId: ann },
      },
    ]);
    expect(it.logger.entries[0]?.message).toContain('use what is there');
  });

  it('is told also when the read model was brought up to date with the wrong copy', async () => {
    const it = await withHistory();
    it.put(OTHER);
    expect(await it.app().readModel.rebuild(ann)).toMatchObject({ ok: true });
    expect(await it.starts()).toBe(false);
  });

  it('is told by the record alone when the app has never read what the jobs did', async () => {
    const it = world();
    await it.leave(HALF);
    for (const folder of [DRAFTS, EMPTY]) {
      it.put(folder);
      expect(await it.starts()).toBe(false);
    }
    expect(it.logger.entries.map(({ message }) => /another|gone/.exec(message)?.[0])).toEqual([
      'another',
      'gone',
    ]);
  });

  it('does not start when there is a record that the app knows nothing about', async () => {
    const it = world();
    it.put(ALL_SENT);
    expect(await it.starts()).toBe(false);
    expect(await it.markOf()).toEqual({ kind: 'none' });
    expect(it.logger.entries).toMatchObject([
      { level: 'error', message: expect.stringContaining('knows nothing') as string },
    ]);
  });

  it('does not start when what the app remembers is damaged', async () => {
    const it = await withHistory();
    for (const folder of [ALL_SENT, EMPTY]) {
      it.repository.damageMark(ann);
      it.put(folder);
      expect(await it.starts()).toBe(false);
    }
    expect(it.logger.entries.map(({ message }) => /damaged|gone/.exec(message)?.[0])).toEqual([
      'damaged',
      'gone',
    ]);
  });
});

describe('[isolation-rule-6] what the log says about a person whose jobs are stopped', () => {
  it('holds nothing from the record or the database', async () => {
    const personal = { subject: MARKER, text: MARKER };
    const alpha = { brokerName: MARKER, brokerKey: MARKER, theirRef: MARKER, formText: MARKER };
    const [went, waiting] = [
      sent('alpha', { ...alpha, sentLetter: personal, log: [MARKER, MARKER] }),
      waits('alpha', { ...personal, to: MARKER, brokerName: MARKER }),
    ];
    const newest = record([went], [], 'newest');
    const older = record([draft('alpha', { ...alpha, log: [MARKER] })], [waiting], 'older');
    const changes: readonly ((it: ReturnType<typeof world>) => unknown)[] = [
      (it) => {
        it.put(older);
      },
      (it) => {
        it.put({ ...newest, fingerprint: 'other' });
      },
      (it) => {
        it.put(EMPTY);
      },
      (it) => it.repository.damageMark(ann),
      (it) => it.repository.replaceMark(ann, { kind: 'left', fingerprint: 'newest' }, NO_MARK),
      (it) => {
        void it.run(cutOff);
        return it.timers.advance(0);
      },
    ];
    const messages = new Set<string>();
    for (const change of changes) {
      const it = world();
      await it.leave(newest);
      await it.app().readModel.rebuild(ann);
      await change(it);
      expect(await it.starts()).toBe(false);
      expect(it.logger.entries).toMatchObject([{ level: 'error', fields: { personId: ann } }]);
      expect(it.logger.contains(MARKER)).toBe(false);
      messages.add(it.logger.entries[0]?.message ?? '');
    }
    expect(messages.size).toBe(changes.length);
  });
});

describe('[isolation-rule-7] a job that was cut off', () => {
  it.each([
    ['had changed something', HALF],
    ['had changed nothing yet', DRAFTS],
    ['left no record', EMPTY],
  ])('stops the jobs of that person when it %s', async (_name, folder) => {
    const it = world();
    await it.leave(DRAFTS);
    await it.app().readModel.rebuild(ann);
    void it.run(() => {
      it.put(folder);
      return cutOff();
    });
    await it.timers.advance(0);
    it.restart();
    expect(await it.starts()).toBe(false);
    expect(await it.starts(ben)).toBe(true);
    expect(it.logger.entries).toMatchObject([{ level: 'error', fields: { personId: ann } }]);
    const words = folder === EMPTY ? 'is gone from' : 'was cut off';
    expect(it.logger.entries[0]?.message).toContain(words);
  });

  it('also when it was the first one, and the folder is empty', async () => {
    const it = world();
    void it.run(cutOff);
    await it.timers.advance(0);
    it.restart();
    expect(await it.starts()).toBe(false);
    expect(it.logger.entries[0]?.message).toContain('was cut off');
  });

  it('is not hidden by a copy from right before it, which has the same fingerprint', async () => {
    const it = world();
    await it.leave(DRAFTS);
    void it.run(() => {
      it.put(ALL_SENT);
      return cutOff();
    });
    await it.timers.advance(0);
    it.restart();
    it.put(DRAFTS);
    expect(await it.starts()).toBe(false);
  });
});

describe('[failure-contract] the check of the record when something fails', () => {
  it('starts no job while the record cannot be read, and passes the reason on', async () => {
    const it = world();
    await it.leave(HALF);
    const before = await it.markOf();
    for (const error of [damaged, missing]) {
      it.put(error);
      await expect(it.starts()).rejects.toBe(error);
    }
    expect(it.started).toHaveLength(1);
    expect(await it.markOf()).toEqual(before);
    // The runner logs what is thrown.
    expect(it.logger.entries).toEqual([]);
    it.put(HALF);
    expect(await it.starts()).toBe(true);
  });

  it('starts no job while the database does not answer', async () => {
    const it = world();
    await it.leave(HALF);
    it.database.load = () => Promise.reject(new Error('The database is gone'));
    await expect(it.starts()).rejects.toThrow('The database is gone');
    delete it.database.load;
    expect(await it.starts()).toBe(true);
  });

  it.each([
    ['damaged', damaged, { failure: 'unreadable-record', reason: 'The record is damaged' }],
    ['gone with its folder', missing, { problem: 'missing', affects: 'this-person' }],
    ['gone', EMPTY, {}],
  ])('stops the person when the record is %s after a job', async (_name, folder, fields) => {
    const it = world();
    await it.leave(HALF);
    expect(await it.leave(folder)).toEqual({ outcome: 'done' });
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { personId: ann, ...fields } },
    ]);
    expect(it.logger.contains(MARKER)).toBe(false);
    // Nobody knows what the job did, so also the copy from before it is not the right one.
    for (const other of [HALF, EMPTY]) {
      it.put(other);
      expect(await it.starts()).toBe(false);
    }
  });

  it.each([
    ['is asked for the folder', ['folderStatus']],
    ['has to save it', ['replaceMark']],
    ['is asked for anything', ['folderStatus', 'replaceMark']],
  ] as const)(
    'tries until the database takes what a job left when it is away and %s, and says so once',
    async (_name, calls) => {
      const it = world();
      await it.leave(DRAFTS);
      const away = new Set<string>(calls);
      let tries = 0;
      const refuse = () => {
        tries += 1;
        return Promise.reject(noAnswer);
      };
      let hasEnded = false;
      const running = it
        .run(() => {
          it.put(HALF);
          it.database.folderStatus = () =>
            away.has('folderStatus') ? refuse() : Promise.resolve('made');
          it.database.replaceMark = (...given) =>
            away.has('replaceMark') ? refuse() : it.repository.replaceMark(...given);
          return Promise.resolve({ outcome: 'done', exitCode: 0 });
        })
        .finally(() => {
          hasEnded = true;
        });
      // One after the other comes back, so that each has failed once.
      for (const call of calls) {
        tries = 0;
        await it.timers.advance(60_000);
        expect(tries).toBeGreaterThan(10);
        expect(tries).toBeLessThan(100);
        expect(hasEnded).toBe(false);
        expect(await it.markOf()).toMatchObject({ kind: 'job' });
        away.delete(call);
      }
      await it.timers.advance(10_000);
      expect(await running).toEqual({ outcome: 'done', exitCode: 0 });
      expect(it.timers.count).toBe(0);
      expect(it.logger.entries).toEqual([
        {
          level: 'warn',
          message: expect.stringMatching(/^The database /) as string,
          fields: { personId: ann, error: 'Error', code: 'ECONNREFUSED' },
        },
      ]);
      expect(it.logger.contains(MARKER)).toBe(false);
      expect(await it.starts()).toBe(true);
    },
  );

  it.each([
    ['damaged', damaged, 'cannot be read after a job'],
    ['gone', EMPTY, 'is gone from'],
  ])(
    'stops the person when the record turns out to be %s after the database is back',
    async (_name, folder, words) => {
      const it = world();
      await it.leave(HALF);
      const running = it.run(() => {
        it.put(folder);
        it.database.folderStatus = () => Promise.reject(noAnswer);
      });
      await it.timers.advance(10_000);
      delete it.database.folderStatus;
      await it.timers.advance(10_000);
      expect(await running).toEqual({ outcome: 'done' });
      expect(it.timers.count).toBe(0);
      expect(it.logger.entries).toMatchObject([
        { level: 'warn' },
        { level: 'error', message: expect.stringContaining(words) as string },
      ]);
      it.put(HALF);
      expect(await it.starts()).toBe(false);
    },
  );

  it('keeps what it read after a job, also when another copy is put there before it is saved', async () => {
    const it = world();
    await it.leave(DRAFTS);
    const running = it.run(() => {
      it.put(HALF);
      it.database.replaceMark = () => Promise.reject(noAnswer);
    });
    await it.timers.advance(10_000);
    it.put(DRAFTS);
    delete it.database.replaceMark;
    await it.timers.advance(10_000);
    await running;
    expect(await it.markOf()).toEqual({ kind: 'left', fingerprint: 'half' });
    expect(await it.starts()).toBe(false);
  });

  it('ends a job only when it is saved how it left the folder', async () => {
    const it = world();
    let save: () => void = () => undefined;
    let hasEnded = false;
    const running = it
      .run(() => {
        it.put(HALF);
        it.database.replaceMark = async (...given) => {
          await new Promise<void>((resolve) => {
            save = resolve;
          });
          return it.repository.replaceMark(...given);
        };
      })
      .finally(() => {
        hasEnded = true;
      });
    await it.timers.advance(1_000);
    expect(hasEnded).toBe(false);
    save();
    expect(await running).toEqual({ outcome: 'done' });
    expect(await it.markOf()).toEqual({ kind: 'left', fingerprint: 'half' });
  });

  it('starts no job, and stops nobody, when the answer to its start is lost', async () => {
    const it = world();
    await it.leave(DRAFTS);
    it.database.replaceMark = async (...given) => {
      delete it.database.replaceMark;
      await it.repository.replaceMark(...given);
      throw new Error('No answer');
    };
    await expect(it.starts()).rejects.toThrow('No answer');
    expect(it.started).toHaveLength(1);
    expect(await it.starts()).toBe(true);
  });

  it('starts no job when something else changes the mark in the same moment', async () => {
    const it = world();
    await it.leave(DRAFTS);
    const before = await it.markOf();
    it.database.replaceMark = () => {
      delete it.database.replaceMark;
      // The job that took it is at work in the folder now.
      it.put(damaged);
      return Promise.resolve(false);
    };
    expect(await it.starts()).toBe(false);
    expect(await it.markOf()).toEqual(before);
    expect(it.logger.entries).toMatchObject([{ level: 'warn', fields: { personId: ann } }]);
  });

  it('has nothing to say about somebody who is not there any more', async () => {
    const it = world();
    await it.leave(DRAFTS);
    const deleted = await it.run(() => {
      it.repository.deletePerson(ann);
      it.put(new PersonFolderError('unknown-person', MARKER, 'this-person'));
    });
    expect(deleted).toEqual({ outcome: 'done' });
    expect(await it.starts()).toBe(false);
    expect(it.logger.entries).toEqual([]);
  });
});

describe('[isolation-rule-7] "use what is there"', () => {
  /** Ann had two letters sent, and an older copy with one of them was put back. */
  async function withOlderCopy(folder: UpstreamRecord = HALF) {
    const it = world();
    await it.leave(ALL_SENT);
    await it.app().readModel.rebuild(ann);
    it.put(folder);
    expect(await it.starts()).toBe(false);
    return { ...it, check: it.app().check, before: await it.repository.load(ann) };
  }

  it('lets the jobs run again, and shows the letters that wait there', async () => {
    const it = await withOlderCopy();
    expect(await it.check.look(admin, ann)).toEqual({
      ok: true,
      problem: 'older',
      fingerprint: 'half',
    });
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual({ ok: true });

    expect(await it.check.look(admin, ann)).toEqual({ ok: true, problem: undefined });
    const stored = await it.repository.load(ann);
    expect(stored?.requests).toMatchObject([{ state: 'sent' }, { state: 'draft' }]);
    expect(await it.repository.listWaiting(ann)).toEqual([waits('bravo')]);
    // What went did go, whatever the older copy says.
    expect(stored?.sent.map(({ ref: name }) => name)).toEqual([ref('alpha'), ref('bravo')]);
    expect(await it.starts()).toBe(true);
    it.restart();
    expect(await it.starts()).toBe(true);
    expect(it.logger.entries).toMatchObject([
      { level: 'error' },
      { level: 'info', fields: { personId: ann, problem: 'older' } },
    ]);
  });

  it('also works with an empty folder, and the person is then new', async () => {
    const it = await withOlderCopy(EMPTY);
    expect(await it.check.look(admin, ann)).toEqual({
      ok: true,
      problem: 'lost',
      fingerprint: undefined,
    });
    expect(await it.check.useWhatIsThere(admin, ann, undefined)).toEqual({ ok: true });
    expect(await it.repository.load(ann)).toMatchObject({ mark: { kind: 'none' }, requests: [] });
    expect(await it.starts()).toBe(true);
  });

  it('is for admins only, also when they may manage the person', async () => {
    const it = await withOlderCopy();
    const reads = it.reads();
    const refused = { ok: false, reason: 'only-admins' };
    for (const role of ['user', 'Admin', ''] as const) {
      const actor = { ...user, role: role as 'user' };
      expect(await it.check.look(actor, ann)).toEqual(refused);
      expect(await it.check.useWhatIsThere(actor, ann, 'half')).toEqual(refused);
    }
    expect(it.reads()).toBe(reads);
    expect(await it.repository.load(ann)).toEqual(it.before);
  });

  it('counts for the folder that was shown, and for no other', async () => {
    const it = await withOlderCopy();
    const refused = { ok: false, reason: 'changed-since' };
    for (const folder of [DRAFTS, EMPTY]) {
      it.put(folder);
      expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual(refused);
    }
    it.put(HALF);
    expect(await it.check.useWhatIsThere(admin, ann, undefined)).toEqual(refused);
    // Somebody else has decided in the same moment.
    it.database.replaceMark = () => Promise.resolve(false);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual(refused);
    delete it.database.replaceMark;
    expect(await it.markOf()).toEqual(it.before?.mark);
    expect(await it.starts()).toBe(false);
  });

  it('is refused while a job waits or runs, so no approval from before is left', async () => {
    const it = await withOlderCopy();
    it.jobs.people.add(ann);
    const refused = { ok: false, reason: 'jobs-left' };
    expect(await it.check.look(admin, ann)).toEqual(refused);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual(refused);
    expect(await it.repository.load(ann)).toEqual(it.before);
    it.jobs.people.delete(ann);
    it.jobs.people.add(ben);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual({ ok: true });
  });

  it('is refused when a job starts in the same moment, because the newest copy is back', async () => {
    const it = await withOlderCopy();
    it.database.load = (...given) => {
      delete it.database.load;
      it.jobs.people.add(ann);
      return it.repository.load(...given);
    };
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual({
      ok: false,
      reason: 'jobs-left',
    });
    expect(await it.repository.load(ann)).toEqual(it.before);
  });

  it('does not keep the next older copy out of the log', async () => {
    const it = await withOlderCopy();
    await it.check.useWhatIsThere(admin, ann, 'half');
    it.put(DRAFTS);
    expect(await it.starts()).toBe(false);
    const stops = it.logger.entries.filter(({ level }) => level === 'error');
    expect(stops.map(({ message }) => message.includes('is older than'))).toEqual([true, true]);
  });

  it('throws what the database throws, and does not blame the folder for it', async () => {
    const it = await withOlderCopy();
    const { length } = it.logger.entries;
    it.database.folderStatus = () => Promise.reject(noAnswer);
    await expect(it.check.look(admin, ann)).rejects.toBe(noAnswer);
    await expect(it.check.useWhatIsThere(admin, ann, 'half')).rejects.toBe(noAnswer);
    expect(it.logger.entries).toHaveLength(length);
    expect(await it.repository.load(ann)).toEqual(it.before);
  });

  it('is not needed when the folder is the right one', async () => {
    const { app, leave, jobs, repository } = world();
    await leave(HALF);
    jobs.people.add(ann);
    const before = await repository.load(ann);
    expect(await app().check.look(admin, ann)).toEqual({ ok: true, problem: undefined });
    expect(await app().check.useWhatIsThere(admin, ann, 'half')).toEqual({
      ok: false,
      reason: 'not-stopped',
    });
    expect(await repository.load(ann)).toEqual(before);
  });

  it('is refused when nothing can be read there, with the reason once in the log', async () => {
    const it = await withOlderCopy();
    it.put(missing);
    const refused = { ok: false, reason: 'cannot-read' };
    expect(await it.check.look(admin, ann)).toEqual(refused);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual(refused);
    expect(await it.repository.load(ann)).toEqual(it.before);
    expect(it.logger.entries.slice(1)).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('cannot be read') as string,
        fields: {
          personId: ann,
          error: 'PersonFolderError',
          problem: 'missing',
          affects: 'this-person',
        },
      },
    ]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('changes no mark when the list could not be brought up to date', async () => {
    const it = await withOlderCopy();
    const save = it.repository.save.bind(it.repository);
    it.repository.save = () => Promise.resolve(false);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual({
      ok: false,
      reason: 'busy',
    });
    it.repository.save = save;
    expect(await it.starts()).toBe(false);
    expect(await it.check.useWhatIsThere(admin, ann, 'half')).toEqual({ ok: true });
  });

  it('is refused for somebody who is not there', async () => {
    const it = world();
    it.repository.deletePerson(ann);
    const refused = { ok: false, reason: 'no_such_person' };
    expect(await it.app().check.look(admin, ann)).toEqual(refused);
    expect(await it.app().check.useWhatIsThere(admin, ann, undefined)).toEqual(refused);
  });
});
