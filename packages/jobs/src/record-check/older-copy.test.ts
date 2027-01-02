import { randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccessService,
  RecordCheck,
  RequestReadModel,
  RunRecords,
  UpstreamError,
  asAccountId,
  asPersonId,
  type JobHandler,
  type JobId,
  type PersonId,
  type StopSignal,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeFolderDetails,
  FakeJobRepository,
  FakeKnownPeople,
  FakeMailCheck,
  FakeOpenJobs,
  FakeRequestRepository,
  FakeTimers,
  peopleWhoAgreed,
  RecordingLogger,
  SequentialIdGenerator,
  nobodyIsTold,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
// By path, not by name: this package does not depend on the other one, only this test does.
import { SubprocessUpstreamGateway } from '../../../upstream-adapter/src/index.js';
import { fixtureText } from '../../../upstream-adapter/src/state/fixtures.test-helper.js';
import { createDiskHarness } from '../person-folders/test-support.js';
import { JobQueue } from '../queue/job-queue.js';
import { JOB_LIMITS } from '../runner/job-limits.js';
import { JobRunner } from '../runner/job-runner.js';
import { NodeTimers } from '../runner/node-timers.js';

const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
const owner = { accountId: asAccountId('account-owner'), role: 'user' } as const;
const admin = {
  accountId: asAccountId('0c6d3b1e-5f0a-4b7e-9d53-0000000000ad'),
  role: 'admin',
} as const;

const PROFILE = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' } as const;
const DATABASE_CALLS = ['folderStatus', 'load', 'replaceMark', 'beat', 'finish'] as const;
type DatabaseCall = (typeof DATABASE_CALLS)[number];
const noAnswer = Object.assign(new Error('No answer'), { code: 'ECONNREFUSED' });

/**
 * Two people with real folders, the real gateway, and a runner whose jobs are guarded. In place of
 * upstream, each job adds a line to the record, as upstream does when a letter goes. One that is asked to
 * fails after that. With `time`, that passes only when a test says so, and everything else is quick.
 */
async function world(time?: FakeTimers) {
  const known = new FakeKnownPeople().add(ann, ben);
  const disk = await createDiskHarness(known);
  const [rights, clock, timers] = [
    new FakeAccessRepository(),
    new FakeClock(),
    time ?? new NodeTimers(),
  ];
  const logger = new RecordingLogger();
  const [repository, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  const access = new AccessService(rights);
  const queue = new JobQueue(repository, access, clock, new SequentialIdGenerator());
  await disk.folders.setUp();
  for (const person of [ann, ben]) {
    rights.addPerson(person, owner.accountId);
    await disk.folders.create(person);
  }

  /** The calls that the database refuses now. */
  const away = new Set<DatabaseCall>();
  const canBeAway = <Name extends DatabaseCall>(
    target: Record<Name, (...given: never[]) => Promise<unknown>>,
    name: Name,
  ): void => {
    const call = target[name].bind(target);
    target[name] = (...given) => (away.has(name) ? Promise.reject(noAnswer) : call(...given));
  };
  canBeAway(known, 'folderStatus');
  canBeAway(requests, 'load');
  canBeAway(requests, 'replaceMark');
  canBeAway(repository, 'beat');
  canBeAway(repository, 'finish');

  const people = join(disk.dataRoot, 'people');
  const fileOf = (person: PersonId): string => join(people, person, 'state.json');
  const readFileOf = (person: PersonId): Promise<string | undefined> =>
    readFile(fileOf(person), 'utf8').catch(() => undefined);
  const runs = new RunRecords();
  const gateway = new SubprocessUpstreamGateway({
    folders: disk.folders,
    client: {
      withSession: async ({ home }, work) =>
        work({
          listTools: () => Promise.resolve([]),
          callTool: async () => {
            const file = join(home, 'state.json');
            const text = await readFile(file, 'utf8').catch(() => fixtureText('v1228').trimEnd());
            await writeFile(file, `${text}\n`);
            return { ok: true, value: {} };
          },
          interrupt: () => false,
        }),
    },
    commands: { output: () => Promise.reject(new Error('This test starts no command')) },
    inherited: {},
    runs,
    logger,
    mailCertificates: '/dev/null',
    // This test has no mailbox.
    mailServers: { check: () => Promise.reject(new Error('no mail server')) },
    mailCheck: new FakeMailCheck(),
    people: peopleWhoAgreed(),
    timers,
  });
  const readModel = new RequestReadModel({
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway,
    repository: requests,
    clock,
    logger,
  });
  const check = new RecordCheck({
    gateway,
    repository: requests,
    readModel,
    jobs: new FakeOpenJobs(),
    runs,
    folderDetails: new FakeFolderDetails(),
    holds: nobodyIsTold,
    clock,
    ids: { newId: randomUUID },
    logger,
  });
  let atEnd: (stop: StopSignal) => unknown = () => undefined;
  const writer: JobHandler = {
    run: async ({ kind, personId }, { stop }) => {
      await gateway.setProfile(personId, PROFILE, stop);
      await atEnd(stop);
      return { outcome: kind === 'chase' ? 'failed' : 'done' };
    },
  };
  const runner = new JobRunner({
    ...check.guard({ prepare: writer, chase: writer }, repository),
    access,
    events: { raise: () => Promise.resolve() },
    clock,
    timers,
    ids: new SequentialIdGenerator(),
    logger,
    ...(time === undefined ? { limits: { pollEveryMs: 2 } } : {}),
  });
  runner.start();
  onTestFinished(async () => {
    const stopped = runner.stop();
    await time?.advance(1);
    expect(await stopped).toBe(true);
    await disk.close();
  });

  const stateOf = async (person: PersonId, id: JobId): Promise<string | undefined> =>
    (await repository.find(person, id))?.state;
  return {
    disk,
    people,
    away,
    logger,
    check,
    readFileOf,
    /** How many jobs have worked on the record that is there. */
    linesFor: async (person: PersonId): Promise<number | undefined> =>
      /\n*$/.exec((await readFileOf(person)) ?? '')?.[0].length,
    /** Is called once, when a job has done its work and has not ended yet. */
    atEnd: (does: (stop: StopSignal) => unknown) => {
      atEnd = (stop) => {
        atEnd = () => undefined;
        return does(stop);
      };
    },
    /** Runs a job for each of these people, and says how each ended. */
    run: async (kind: 'prepare' | 'chase', ...who: PersonId[]) => {
      const jobs = await Promise.all(
        who.map(async (person) => {
          const added = await queue.add(owner, person, kind);
          if (!added.queued) throw new Error('Expected a job');
          return [person, added.jobId] as const;
        }),
      );
      const states = () => Promise.all(jobs.map(([person, id]) => stateOf(person, id)));
      await expect.poll(states).not.toContain('queued');
      await expect.poll(states).not.toContain('running');
      return states();
    },
  };
}

/** Everything in a folder: each name, when it was changed, and what is in it. */
async function everythingIn(folder: string): Promise<unknown> {
  const names = (await readdir(folder, { recursive: true })).sort();
  return Promise.all(
    names.map(async (name) => {
      const { mtimeMs, mode, size } = await stat(join(folder, name));
      return [name, mtimeMs, mode, size, await readFile(join(folder, name)).catch(() => 'folder')];
    }),
  );
}

describe('[isolation-rule-7] a person whose folder is an older copy, on a real disk', () => {
  it('gets no job and keeps the folder as it is, and others go on', async () => {
    const it = await world();
    expect(await it.run('prepare', ann, ben)).toEqual(['done', 'done']);
    const [folder, backup] = [join(it.people, ann), join(it.disk.outside, 'backup')];
    await cp(folder, backup, { recursive: true, preserveTimestamps: true });
    expect(await it.run('prepare', ann, ben)).toEqual(['done', 'done']);
    const newest = join(it.disk.outside, 'newest');
    await cp(folder, newest, { recursive: true });

    await rm(folder, { recursive: true });
    await cp(backup, folder, { recursive: true, preserveTimestamps: true });
    const before = await everythingIn(folder);
    expect(await it.run('prepare', ann, ben)).toEqual(['failed', 'done']);
    expect(await it.run('prepare', ann, ben)).toEqual(['failed', 'done']);
    expect(await everythingIn(folder)).toEqual(before);
    expect(await it.linesFor(ben)).toBe(4);

    const stops = it.logger.entries.filter(({ level }) => level === 'error');
    expect(stops).toMatchObject([{ fields: { personId: ann } }]);
    expect(it.logger.contains(it.disk.dataRoot)).toBe(false);

    await rm(folder, { recursive: true });
    await cp(newest, folder, { recursive: true });
    expect(await it.run('prepare', ann)).toEqual(['done']);
  });

  it('gets jobs again after an admin said "use what is there"', async () => {
    const it = await world();
    await it.run('prepare', ann);
    const older = (await it.readFileOf(ann)) ?? '';
    await it.run('prepare', ann);
    await it.disk.writeLetters(ann, older);
    expect(await it.run('prepare', ann)).toEqual(['failed']);

    const seen = await it.check.look(admin, ann);
    if (!seen.ok || seen.problem === undefined) throw new Error('Expected a problem');
    expect(await it.check.useWhatIsThere(admin, ann, seen.fingerprint)).toEqual({ ok: true });
    expect(await it.readFileOf(ann)).toBe(older);
    expect(await it.run('prepare', ann)).toEqual(['done']);
    expect(await it.run('prepare', ann)).toEqual(['done']);
  });

  it('is never stopped by jobs that follow each other, also when some fail', async () => {
    const it = await world();
    for (const kind of ['chase', 'prepare', 'chase', 'chase', 'prepare', 'prepare'] as const) {
      const state = kind === 'chase' ? 'failed' : 'done';
      expect(await it.run(kind, ann, ben)).toEqual([state, state]);
    }
    expect(await it.linesFor(ann)).toBe(6);
    expect(it.logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
  });

  it('gets no job when the older copy was put there while the database was away as a job ended', async () => {
    const it = await world();
    await it.run('prepare', ann);
    const older = (await it.readFileOf(ann)) ?? '';
    it.atEnd(() => {
      for (const call of DATABASE_CALLS) it.away.add(call);
    });
    const running = it.run('prepare', ann);
    // It has been tried more than once by then.
    await expect
      .poll(() => it.logger.entries.map(({ message }) => message))
      .toContainEqual(expect.stringContaining('note how a job left the folder'));
    const newest = await it.readFileOf(ann);
    expect(newest).toBe(`${older}\n`);
    await it.disk.writeLetters(ann, older);
    it.away.clear();
    expect(await running).toEqual(['done']);

    expect(await it.run('prepare', ann, ben)).toEqual(['failed', 'done']);
    expect(await it.readFileOf(ann)).toBe(older);
    expect(it.logger.entries.filter(({ level }) => level === 'error')).toMatchObject([
      { message: expect.stringContaining('another one than') as string, fields: { personId: ann } },
    ]);
    await it.disk.writeLetters(ann, newest ?? '');
    expect(await it.run('prepare', ann)).toEqual(['done']);
  });

  it('gets no job when it was put there while the job still did something else', async () => {
    const it = await world();
    await it.run('prepare', ann);
    const older = (await it.readFileOf(ann)) ?? '';
    it.atEnd(() => it.disk.writeLetters(ann, older));
    expect(await it.run('prepare', ann)).toEqual(['done']);
    expect(await it.run('prepare', ann)).toEqual(['failed']);
    expect(await it.readFileOf(ann)).toBe(older);
  });

  it('gets no job when the disk is gone, also when empty folders are on the mount point', async () => {
    const it = await world();
    await it.run('prepare', ann);
    await it.disk.unmount();
    expect(await it.run('prepare', ann)).toEqual(['failed']);
    await mkdir(join(it.people, ann), { recursive: true, mode: 0o700 });
    expect(await it.run('prepare', ann)).toEqual(['failed']);
    expect(await readdir(join(it.people, ann))).toEqual([]);
    await it.disk.mount();
    expect(await it.run('prepare', ann)).toEqual(['done']);
  });
});

/** Lets the time pass until this has settled. In small steps, because the disk does not wait for it. */
async function passUntil<T>(time: FakeTimers, work: Promise<T>): Promise<T> {
  const state = { isSettled: false };
  const settled = work.finally(() => {
    state.isSettled = true;
  });
  while (!state.isSettled) await time.advance(10);
  return settled;
}

describe('[isolation-rule-7] a job that upstream does not finish while the app goes on', () => {
  const notFinished = new UpstreamError('not-finished', 'Upstream was cut off');

  it.each(['is told to stop', 'has an upstream that crashes'])(
    'has failed when it %s, and the next one runs',
    async (how) => {
      const time = new FakeTimers();
      const it = await world(time);
      const isAtWork = new Promise<void>((resolve) => {
        it.atEnd((stop) => {
          resolve();
          if (how !== 'is told to stop') throw notFinished;
          return new Promise((_done, fail) => {
            stop.addEventListener('abort', () => {
              fail(notFinished);
            });
          });
        });
      });
      const running = it.run('prepare', ann);
      await passUntil(time, isAtWork);
      await time.advance(JOB_LIMITS.timeoutMs);
      expect(await running).toEqual(['failed']);
      expect(await passUntil(time, it.run('prepare', ann))).toEqual(['done']);
      expect(await it.linesFor(ann)).toBe(2);
      expect(it.logger.contains('No job starts')).toBe(false);
    },
  );
});

describe('[failure-contract] a job that has done its work when the database goes away', () => {
  it('is done as soon as that can be saved, and nobody is told to start the app again', async () => {
    const time = new FakeTimers();
    const it = await world(time);
    const hasWorked = new Promise<void>((resolve) => {
      it.atEnd(() => {
        for (const call of DATABASE_CALLS) it.away.add(call);
        resolve();
      });
    });
    const running = it.run('prepare', ann);
    await passUntil(time, hasWorked);
    await time.advance(10 * 60_000);
    it.away.clear();
    await time.advance(2_000);
    expect(await running).toEqual(['done']);
    // Otherwise the person would be stopped.
    expect(it.logger.entries.filter(({ level }) => level === 'error')).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('Do not start the app again') as string,
        fields: { during: 'saving the end of a job' },
      },
    ]);
    expect(it.logger.entries.filter(({ message }) => message.includes('stop'))).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('If the app stops first') as string,
        fields: { personId: ann },
      },
    ]);
    expect(await passUntil(time, it.run('prepare', ann))).toEqual(['done']);
  });
});
