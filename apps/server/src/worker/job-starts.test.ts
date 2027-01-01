import {
  AccessService,
  asAccountId,
  asPersonId,
  type Actor,
  type JobArguments,
} from '@unlisted/core';
import { JobQueue } from '@unlisted/jobs';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { JobStarts, LOOKS, STARTS } from './job-starts.js';

/** All data is synthetic. */
const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const ben = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
const owner: Actor = { accountId: asAccountId('account-owner'), role: 'user' };
const helper: Actor = { accountId: asAccountId('account-helper'), role: 'user' };
const stranger: Actor = { accountId: asAccountId('account-stranger'), role: 'user' };
const MINUTE = 60_000;

function world() {
  const [rights, repository, timers] = [
    new FakeAccessRepository(),
    new FakeJobRepository(),
    new FakeTimers(),
  ];
  for (const person of [ann, ben]) {
    rights.addPerson(person, owner.accountId);
    rights.grant(person, helper.accountId, 'manage');
  }
  const access = new AccessService(rights);
  const queue = new JobQueue(repository, access, new FakeClock(), new SequentialIdGenerator());
  const starts = new JobStarts(queue, access, timers);
  const useUp = async (person = ann, actor = owner): Promise<void> => {
    for (let count = 0; count < STARTS.atOnce; count += 1) {
      expect(await starts.add(actor, person, 'prepare')).toMatchObject({ queued: true });
    }
  };
  return { repository, timers, starts, useUp };
}

describe('[job-cycle] how often a job can be started for a person', () => {
  it('queues the job as it was asked for', async () => {
    const { repository, starts } = world();
    const added = await starts.add(owner, ann, 'prepare', { atMostLetters: 3 });
    if (!added.queued) throw new Error('expected a job');
    expect(await repository.find(ann, added.jobId)).toMatchObject({
      kind: 'prepare',
      arguments: { atMostLetters: 3 },
      requestedBy: owner.accountId,
    });
  });

  it('[replies] counts looks for replies by themselves, because each signs in at the mail server', async () => {
    const { starts, timers, useUp } = world();
    await useUp();
    for (let count = 0; count < LOOKS.atOnce; count += 1) {
      expect(await starts.add(owner, ann, 'read_replies')).toMatchObject({ queued: true });
    }
    const wait = { queued: false, reason: 'too-often', seconds: 20 * 60 };
    expect(await starts.add(helper, ann, 'read_replies')).toEqual(wait);
    expect(await starts.add(owner, ben, 'read_replies')).toMatchObject({ queued: true });
    await timers.advance(20 * MINUTE);
    expect(await starts.add(owner, ann, 'read_replies')).toMatchObject({ queued: true });
    expect(await starts.add(owner, ann, 'read_replies')).toEqual(wait);
  });

  it('says how long to wait after too many, and lets one more through after that', async () => {
    const { timers, starts, useUp } = world();
    await useUp();
    const wait = { queued: false, reason: 'too-often', seconds: 300 };
    expect(await starts.add(owner, ann, 'prepare')).toEqual(wait);
    // Trying on makes nobody wait longer, and another kind is no way around it.
    expect(await starts.add(owner, ann, 'update_profile')).toEqual(wait);
    await timers.advance(5 * MINUTE - 1);
    expect(await starts.add(owner, ann, 'prepare')).toEqual({ ...wait, seconds: 1 });
    await timers.advance(1);
    expect(await starts.add(owner, ann, 'prepare')).toMatchObject({ queued: true });
    expect(await starts.add(owner, ann, 'prepare')).toEqual(wait);
  });

  it('counts for each person alone, and for all who manage that person together', async () => {
    const { starts, useUp } = world();
    await useUp(ann, helper);
    expect(await starts.add(owner, ann, 'prepare')).toMatchObject({ reason: 'too-often' });
    await useUp(ben);
  });

  it('[isolation-rule-2] gives a stranger the same no whether jobs were started or not, and counts nothing', async () => {
    const { starts, useUp } = world();
    const refused = { queued: false, reason: 'no_access' };
    for (let count = 0; count < STARTS.atOnce; count += 1) {
      expect(await starts.add(stranger, ann, 'prepare')).toEqual(refused);
    }
    await useUp();
    expect(await starts.add(stranger, ann, 'prepare')).toEqual(refused);
  });

  it('does not count a job that was not queued', async () => {
    const { repository, starts, useUp } = world();
    const personal = { atMostLetters: 'marker' } as unknown as JobArguments;
    await expect(starts.add(owner, ann, 'prepare', personal)).rejects.toThrow();
    const add = vi.spyOn(repository, 'add').mockRejectedValue(new Error('No answer'));
    await expect(starts.add(owner, ann, 'prepare')).rejects.toThrow('No answer');
    add.mockRestore();
    await useUp();
  });

  it('counts many at the same moment one by one', async () => {
    const { starts } = world();
    const many = Array.from({ length: STARTS.atOnce + 5 }, () => starts.add(owner, ann, 'prepare'));
    const results = await Promise.all(many);
    expect(results.filter(({ queued }) => queued)).toHaveLength(STARTS.atOnce);
  });
});
