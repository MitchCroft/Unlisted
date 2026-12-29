import {
  AccessService,
  JobArgumentError,
  asAccountId,
  asJobId,
  asPersonId,
  type Actor,
  type JobRepository,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { JobQueue } from './job-queue.js';

const ann = asPersonId('person-ann');
const anyClaim = { mark: 'mark', startedAt: new Date(), except: [] };
const user = (id: string, role: Actor['role'] = 'user'): Actor => ({
  accountId: asAccountId(id),
  role,
});
const owner = user('account-owner');

function setUp(repository: JobRepository = new FakeJobRepository()): JobQueue {
  const rights = new FakeAccessRepository()
    .addPerson(ann, owner.accountId)
    .grant(ann, asAccountId('account-manager'), 'manage')
    .grant(ann, asAccountId('account-viewer'), 'view');
  return new JobQueue(
    repository,
    new AccessService(rights),
    new FakeClock(),
    new SequentialIdGenerator(),
  );
}

describe('[isolation-rule-2] JobQueue', () => {
  it('queues a job for somebody who may manage the person, and records who asked', async () => {
    const repository = new FakeJobRepository();
    const queue = setUp(repository);
    expect(await queue.add(owner, ann, 'prepare')).toEqual({ queued: true, jobId: 'id-1' });
    const manager = user('account-manager');
    expect(await queue.add(manager, ann, 'act', { letters: ['req-1a2b3c4d'] })).toMatchObject({
      queued: true,
    });
    expect(await repository.find(ann, asJobId('id-2'))).toEqual({
      id: 'id-2',
      personId: ann,
      kind: 'act',
      state: 'queued',
      arguments: { letters: ['req-1a2b3c4d'] },
      requestedBy: 'account-manager',
      createdAt: new Date('2026-12-29T00:00:00Z'),
      startedAt: undefined,
      finishedAt: undefined,
      exitCode: undefined,
    });
  });

  it.each([
    [user('account-viewer'), ann, 'insufficient_right'],
    [user('account-stranger'), ann, 'no_access'],
    [user('account-stranger', 'admin'), ann, 'no_access'],
    [owner, asPersonId('person-nobody'), 'no_such_person'],
  ])('queues nothing for %j', async (actor, person, reason) => {
    const repository = new FakeJobRepository();
    expect(await setUp(repository).add(actor, person, 'prepare')).toEqual({
      queued: false,
      reason,
    });
    expect(await repository.claimNext(anyClaim)).toBeUndefined();
  });
});

describe('[isolation-rule-6] JobQueue', () => {
  it('queues nothing when the arguments hold text', async () => {
    const repository = new FakeJobRepository();
    await expect(
      setUp(repository).add(owner, ann, 'act', { letters: ['Dear marker'] }),
    ).rejects.toThrow(JobArgumentError);
    expect(await repository.claimNext(anyClaim)).toBeUndefined();
  });
});

describe('[job-cycle] JobQueue, when the database fails', () => {
  class Failing extends FakeJobRepository {
    constructor(
      private readonly saves: boolean,
      private readonly findFails = false,
    ) {
      super();
    }

    override async add(...job: Parameters<FakeJobRepository['add']>): Promise<void> {
      if (this.saves) await super.add(...job);
      throw new Error('connection lost');
    }

    override find(
      ...which: Parameters<FakeJobRepository['find']>
    ): ReturnType<JobRepository['find']> {
      return this.findFails ? Promise.reject(new Error('still lost')) : super.find(...which);
    }
  }

  it('says that a job is queued when only the answer was lost, so nobody queues it again', async () => {
    const queue = setUp(new Failing(true));
    expect(await queue.add(owner, ann, 'prepare')).toEqual({ queued: true, jobId: 'id-1' });
  });

  it.each([
    ['nothing was saved', new Failing(false)],
    ['nobody can tell', new Failing(true, true)],
  ])('passes on the failure when %s', async (_what, repository) => {
    await expect(setUp(repository).add(owner, ann, 'prepare')).rejects.toThrow('connection lost');
  });
});
