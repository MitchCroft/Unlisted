import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccessService,
  RecordCheck,
  RequestReadModel,
  asAccountId,
  asPersonId,
  type JobHandler,
  type JobId,
  type PersonId,
  type Timers,
  type UpstreamRecord,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeKnownPeople,
  FakeOpenJobs,
  FakeRequestRepository,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createDiskHarness } from '../person-folders/test-support.js';
import { JobQueue } from '../queue/job-queue.js';
import { JobRunner } from '../runner/job-runner.js';
import { NodeTimers } from '../runner/node-timers.js';

const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
const owner = { accountId: asAccountId('account-owner'), role: 'user' } as const;
const admin = { accountId: asAccountId('account-admin'), role: 'admin' } as const;

/**
 * Two people with real folders, and a runner whose jobs are guarded. Each job adds a line to the record,
 * as upstream does when a letter goes. One that is asked to fails after that.
 */
async function world() {
  const known = new FakeKnownPeople().add(ann, ben);
  const disk = await createDiskHarness(known);
  const [rights, clock, timers] = [new FakeAccessRepository(), new FakeClock(), new NodeTimers()];
  /** Waits 5 ms where the check waits 2 s. */
  const quick: Timers = { now: () => timers.now(), after: (_ms, then) => timers.after(5, then) };
  const logger = new RecordingLogger();
  const [repository, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  const access = new AccessService(rights);
  const queue = new JobQueue(repository, access, clock, new SequentialIdGenerator());
  await disk.folders.setUp();
  for (const person of [ann, ben]) {
    rights.addPerson(person, owner.accountId);
    await disk.folders.create(person);
  }

  const people = join(disk.dataRoot, 'people');
  const fileOf = (person: PersonId): string => join(people, person, 'state.json');
  const readFileOf = (person: PersonId): Promise<string | undefined> =>
    readFile(fileOf(person), 'utf8').catch(() => undefined);
  const gateway = {
    readRecord: async (person: PersonId): Promise<UpstreamRecord> => {
      await disk.folders.open(person);
      const text = await readFileOf(person);
      const fingerprint =
        text === undefined ? undefined : createHash('sha256').update(text).digest('hex');
      return { fingerprint, requests: [], waiting: [], mailRead: [] };
    },
  };
  const readModel = new RequestReadModel({ gateway, repository: requests, clock, logger });
  const check = new RecordCheck({
    gateway,
    repository: requests,
    readModel,
    jobs: new FakeOpenJobs(),
    timers: quick,
    logger,
  });
  let atEnd: () => void = () => undefined;
  const writer: JobHandler = {
    run: async ({ id, kind, personId }) => {
      const folder = await disk.folders.open(personId);
      const text = (await readFileOf(personId)) ?? '';
      await writeFile(join(folder, 'state.json'), `${text}written by ${id}\n`);
      atEnd();
      return { outcome: kind === 'chase' ? 'failed' : 'done' };
    },
  };
  const runner = new JobRunner({
    repository,
    access,
    handlers: check.guard({ prepare: writer, chase: writer }),
    clock,
    timers,
    ids: new SequentialIdGenerator(),
    logger,
    limits: { pollEveryMs: 2 },
  });
  runner.start();
  onTestFinished(async () => {
    expect(await runner.stop()).toBe(true);
    await disk.close();
  });

  const stateOf = async (person: PersonId, id: JobId): Promise<string | undefined> =>
    (await repository.find(person, id))?.state;
  return {
    disk,
    people,
    known,
    logger,
    check,
    readFileOf,
    /** Is called when a job has done its work, and before the check looks at the folder again. */
    atEnd: (does: () => void) => {
      atEnd = does;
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
    expect((await it.readFileOf(ben))?.split('\n')).toHaveLength(5);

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
    expect((await it.readFileOf(ann))?.split('\n')).toHaveLength(7);
    expect(it.logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
  });

  it('is not stopped when the database is away for a moment as a job ends', async () => {
    const it = await world();
    const folderStatus = it.known.folderStatus.bind(it.known);
    let left = 0;
    it.known.folderStatus = (person) => {
      if (left === 0) return folderStatus(person);
      left -= 1;
      return Promise.reject(Object.assign(new Error('No answer'), { code: 'ECONNREFUSED' }));
    };
    it.atEnd(() => {
      left = 3;
    });
    expect(await it.run('prepare', ann)).toEqual(['done']);
    expect(left).toBe(0);
    expect(await it.run('prepare', ann)).toEqual(['done']);
    expect(it.logger.entries.map(({ level }) => level)).toEqual(['warn', 'warn']);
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
