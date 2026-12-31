import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccessService,
  asAccountId,
  asJobId,
  asPersonId,
  type JobHandler,
  type PersonId,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeKnownPeople,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { createDiskHarness } from '../person-folders/test-support.js';
import { JobQueue } from '../queue/job-queue.js';
import { JobRunner } from './job-runner.js';
import { NodeTimers } from './node-timers.js';

const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
const lost = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a03');
const owner = { accountId: asAccountId('account-owner'), role: 'user' } as const;

describe('[isolation-rule-4] jobs of two people on a real disk', () => {
  it('run at the same time, each only in its own folder, and a missing folder stops one person only', async () => {
    const known = new FakeKnownPeople().add(ann, ben, lost);
    const disk = await createDiskHarness(known);
    const repository = new FakeJobRepository();
    const rights = new FakeAccessRepository();
    const clock = new FakeClock();
    const access = new AccessService(rights);
    const queue = new JobQueue(repository, access, clock, new SequentialIdGenerator());
    const logger = new RecordingLogger();

    await disk.folders.setUp();
    for (const person of [ann, ben, lost]) {
      rights.addPerson(person, owner.accountId);
      await disk.folders.create(person);
    }
    await disk.lose(lost);

    const inside = new Set<PersonId>();
    let bothInside: () => void = () => undefined;
    const together = new Promise<void>((resolve) => (bothInside = resolve));
    // As an adapter does it: the folder is asked for when the job runs, and is all that it touches.
    const writer: JobHandler = {
      run: async ({ personId, id }) => {
        const folder = await disk.folders.open(personId);
        await writeFile(join(folder, 'state.json'), `written by ${id}`);
        inside.add(personId);
        if (inside.size === 2) bothInside();
        await together;
        await writeFile(join(folder, 'state.json'), `finished by ${id}`);
        return { outcome: 'done' };
      },
    };
    const runner = new JobRunner({
      repository,
      access,
      handlers: { prepare: writer },
      events: { raise: () => Promise.resolve() },
      clock,
      timers: new NodeTimers(),
      ids: new SequentialIdGenerator(),
      logger,
      limits: { pollEveryMs: 5 },
    });
    try {
      // Missing first, so that its failure comes before the others start.
      for (const person of [lost, ann, ben]) await queue.add(owner, person, 'prepare');
      runner.start();
      await expect
        .poll(async () =>
          Promise.all(
            (
              [
                [lost, 1],
                [ann, 2],
                [ben, 3],
              ] as const
            ).map(
              async ([person, number]) =>
                (await repository.find(person, asJobId(`id-${String(number)}`)))?.state,
            ),
          ),
        )
        .toEqual(['failed', 'done', 'done']);

      const people = join(disk.dataRoot, 'people');
      expect((await readdir(people)).sort()).toEqual([ann, ben].sort());
      expect(await readdir(join(people, ann))).toEqual(['state.json']);
      expect(await readFile(join(people, ann, 'state.json'), 'utf8')).toBe('finished by id-2');
      expect(await readdir(join(people, ben))).toEqual(['state.json']);
      expect(await readFile(join(people, ben, 'state.json'), 'utf8')).toBe('finished by id-3');
      expect(logger.contains(disk.dataRoot) || logger.contains(lost)).toBe(false);
    } finally {
      expect(await runner.stop()).toBe(true);
      await disk.close();
    }
  });
});
