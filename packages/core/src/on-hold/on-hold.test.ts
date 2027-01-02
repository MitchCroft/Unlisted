import { randomUUID } from 'node:crypto';
import {
  FakeFolderDetails,
  FakeOpenJobs,
  FakePersonRepository,
  FakeRequestRepository,
  messagesCast,
  messagesSetup,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { asJobId, type PersonId } from '../ids.js';
import type { JobResult } from '../jobs/job-handler.js';
import type { Job } from '../jobs/job.js';
import type { JobRepository } from '../ports/job-repository.js';
import { PersonFolderError } from '../ports/person-folders.js';
import type { RecordMark } from '../ports/request-repository.js';
import type { UpstreamRecord } from '../ports/upstream.js';
import { RecordCheck } from '../record-check/record-check.js';
import { RunRecords } from '../record-check/run-records.js';
import { RequestReadModel } from '../requests/read-model.js';
import { draft, record, sent } from '../requests/test-support.js';
import { HoldMessages } from './hold-messages.js';
import { PeopleOnHold, type PersonOnHold } from './people-on-hold.js';

/** All data is synthetic. */
const { admin, ann, ben, manager, olive, viewer } = messagesCast;
const EMPTY: UpstreamRecord = { ...record([]), fingerprint: undefined };
const OLD = record([draft('alpha')], [], 'old');
const NEW = record([sent('alpha')], [], 'new');
const OTHER = record([sent('alpha'), draft('bravo')], [], 'other');
const gone = new PersonFolderError('missing', 'It is gone', 'this-person');
const user = { accountId: olive.accountId, role: 'user' } as const;

/** Ann and Ben have both had a job, which left `NEW` in their folders. */
async function world() {
  const told = messagesSetup();
  const { clock, logger, outside, repository: events } = told;
  const send = vi.spyOn(outside, 'send');
  const [requests, jobs, people] = [
    new FakeRequestRepository(),
    new FakeOpenJobs(),
    new FakePersonRepository(),
  ];
  const folders = new Map<PersonId, UpstreamRecord | Error>();
  for (const [id, displayName] of [
    [ann, 'Ann Example'],
    [ben, 'Ben Example'],
  ] as const) {
    people.addWithoutProfile(id, olive.accountId);
    await people.changeSettings(id, { displayName });
    await people.recordFolder(id);
  }
  const gateway = {
    readRecord: (personId: PersonId): Promise<UpstreamRecord> => {
      const found = folders.get(personId) ?? EMPTY;
      return found instanceof Error ? Promise.reject(found) : Promise.resolve(found);
    },
  };
  const ids = { newId: () => randomUUID() };
  const start = () => {
    const runs = new RunRecords();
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
      jobs,
      runs,
      folderDetails: new FakeFolderDetails(),
      holds: new HoldMessages({ repository: events, outside, clock, ids, logger }),
      clock,
      ids,
      logger,
    });
    const onHold = new PeopleOnHold({
      check,
      people,
      folders: { placeOf: (personId) => `/data/people/${personId}` },
      holds: events,
    });
    return { check, onHold, readModel, runs };
  };
  let app = start();
  let number = 0;
  /** One job, which leaves this in the folder. */
  const job = async (personId: PersonId, leaves?: UpstreamRecord): Promise<JobResult> => {
    number += 1;
    const id = asJobId(`job-${String(number)}`);
    const queue = { finish: () => Promise.resolve(true) } as unknown as JobRepository;
    const { handlers, repository } = app.check.guard(
      {
        prepare: {
          run: () => {
            if (leaves !== undefined) {
              folders.set(personId, leaves);
              app.runs.ended(personId, { fingerprint: leaves.fingerprint });
            }
            return Promise.resolve({ outcome: 'done' });
          },
        },
      },
      queue,
    );
    try {
      const its = { id, personId, kind: 'prepare' } as Job;
      return (await handlers.prepare?.run(its, {} as never)) ?? { outcome: 'done' };
    } finally {
      const end = { state: 'done', exitCode: undefined, finishedAt: new Date(0) } as const;
      await repository.finish({ id, mark: 'mark' }, end);
    }
  };
  for (const id of [ann, ben]) {
    await job(id, NEW);
    await app.readModel.rebuild(id);
  }
  return {
    ...told,
    audit: requests.audited,
    events,
    folders,
    job,
    jobs,
    people,
    requests,
    send,
    onHold: () => app.onHold,
    /** What the app remembers of how the last job left the folder. */
    setMark: async (personId: PersonId, mark: RecordMark) => {
      const was = (await requests.load(personId))?.mark;
      if (was === undefined) throw new Error('Expected a mark');
      expect(await requests.replaceMark(personId, was, mark)).toBe(true);
    },
    restart: () => {
      app = start();
    },
    list: async () => {
      const found = await app.onHold.list(admin);
      if (!found.ok) throw new Error('Expected a list');
      return found.people;
    },
  };
}

type World = Awaited<ReturnType<typeof world>>;

describe('[isolation-rule-7] the message to the admins when the work for somebody stops', () => {
  it('comes once for each time that it stops, and not for each job that is refused', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    await its.job(ann);
    // The app remembers nothing over a restart but what is in the database.
    its.restart();
    await its.job(ann);
    expect(await its.inboxOf(admin)).toHaveLength(1);
    expect(its.send).toHaveBeenCalledTimes(1);

    its.folders.set(ann, NEW);
    await its.job(ann);
    expect(await its.inboxOf(admin)).toHaveLength(1);
    its.folders.set(ann, OLD);
    await its.job(ann);
    await its.job(ann);
    expect(await its.inboxOf(admin)).toHaveLength(2);
  });

  it('goes to admins only, also when somebody else manages the person', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    for (const who of [olive, manager, viewer]) {
      expect(await its.inboxOf(who)).toEqual([]);
    }
    const page = await its.messages.list(admin);
    expect(page?.unread).toBe(1);
    // No company, letter or reply.
    expect(page?.messages).toMatchObject([{ kind: 'work_on_hold', personId: ann, payload: {} }]);
    const [message] = page?.messages ?? [];
    if (message === undefined) throw new Error('Expected a message');
    // Whoever is no admin any more does not see it any more, and the menu does not count it.
    const before = { ...admin, role: 'user' } as const;
    expect([await its.messages.unread(admin), await its.messages.unread(before)]).toEqual([1, 0]);
    expect(await its.messages.open(admin, message.id)).toMatchObject({ ok: true });
    expect((await its.messages.list(before))?.messages).toEqual([]);
    expect(await its.messages.open(before, message.id)).toMatchObject({ ok: false });
  });

  it('comes once when two jobs are refused at the same time', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    its.folders.set(ben, OLD);
    await Promise.all([its.job(ann), its.job(ann), its.job(ben)]);
    const page = await its.messages.list(admin);
    expect(page?.messages.map(({ personId }) => personId).sort()).toEqual([ann, ben]);
    expect(its.send).toHaveBeenCalledTimes(2);
  });

  it('does not go outside to somebody who is no admin any more', async () => {
    const its = await world();
    await its.connect(admin, 'phone', { kinds: ['work_on_hold'] });
    its.folders.set(ann, OLD);
    // It was for an admin when the work stopped, and the first try did not get through.
    its.channel.fail('not-reached', 1);
    await its.job(ann);
    await its.timers.advance(0);
    expect(its.channel.tries).toBe(1);
    its.setStatus({ ...admin, role: 'user' }, 'active');
    await its.timers.advance(60_000);
    await its.outside.settled();
    expect(its.channel.tries).toBe(1);
    expect(its.channel.sent).toEqual([]);
  });

  it('goes outside with words that say nothing about anybody', async () => {
    const its = await world();
    await its.connect(admin, 'phone', { kinds: ['work_on_hold'] });
    its.folders.set(ann, OLD);
    await its.job(ann);
    await its.outside.settled();
    expect(its.channel.sent.map(({ message }) => message.text)).toEqual([
      'The work for somebody is on hold.',
    ]);
  });

  it('comes as well when the folder is gone, and when a job is what lost the record', async () => {
    const its = await world();
    its.folders.set(ann, gone);
    await expect(its.job(ann)).rejects.toBe(gone);
    await its.job(ben, EMPTY);
    expect(await its.inboxOf(admin)).toHaveLength(2);
    await its.job(ben);
    expect(await its.inboxOf(admin)).toHaveLength(2);
  });

  it('does not come for what is over with the next job', async () => {
    const its = await world();
    its.folders.set(ann, new PersonFolderError('disk', 'The disk is full', 'this-person'));
    await expect(its.job(ann)).rejects.toThrow();
    expect(await its.inboxOf(admin)).toEqual([]);
  });

  it('is tried again with the next job when it could not be saved, and nobody is said to know', async () => {
    const its = await world();
    const add = vi.spyOn(its.events, 'add').mockRejectedValueOnce(new Error('made up'));
    its.folders.set(ann, OLD);
    expect(await its.job(ann)).toEqual({ outcome: 'failed', failure: 'folder' });
    expect(await its.events.holdOf(ann)).toBeUndefined();
    expect(its.logger.entries).toContainEqual(
      expect.objectContaining({ message: expect.stringMatching(/could not be told/) as unknown }),
    );
    await its.job(ann);
    expect(add).toHaveBeenCalledTimes(2);
    expect(await its.events.holdOf(ann)).toBeDefined();
  });

  it('is in the log when there is no admin, and nobody is said to know', async () => {
    const its = await world();
    vi.spyOn(its.events, 'admins').mockResolvedValue([]);
    its.folders.set(ann, OLD);
    await its.job(ann);
    expect(await its.events.holdOf(ann)).toBeUndefined();
    expect(its.logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        message: expect.stringMatching(/no admin/) as unknown,
        fields: { personId: ann, problemCode: 'RECORD-02' },
      }),
    );
  });
});

describe('[isolation-rule-7] the people whose work is on hold, for an admin', () => {
  it('has each with the reason, since when, where the copy belongs and how old it is', async () => {
    const its = await world();
    expect(await its.list()).toEqual([]);
    its.folders.set(ann, OLD);
    const since = its.clock.now();
    await its.job(ann);
    expect(await its.list()).toEqual([
      {
        id: ann,
        name: 'Ann Example',
        why: 'older',
        since,
        place: `/data/people/${ann}`,
        lastEntryOn: '2026-12-01',
        fingerprint: 'old',
      },
    ]);
  });

  it('has those of whom no job has noticed it yet, and those whose folder cannot be read', async () => {
    const its = await world();
    its.folders.set(ann, EMPTY);
    its.folders.set(ben, gone);
    expect(await its.list()).toMatchObject([
      { id: ann, why: 'lost', since: undefined, fingerprint: undefined, lastEntryOn: undefined },
      { id: ben, why: 'cannot-read', since: undefined, fingerprint: undefined },
    ]);
  });

  it('says so while a job still ends, only for somebody who is on hold', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    its.folders.set(ben, OLD);
    await its.job(ann);
    vi.spyOn(its.jobs, 'hasOpenJobs').mockResolvedValue(true);
    expect(await its.list()).toMatchObject([{ id: ann, why: 'jobs-left' }]);
  });

  it('is for admins only, and reads nothing for anybody else', async () => {
    const its = await world();
    const read = vi.spyOn(its.people, 'listWithFolder');
    expect(await its.onHold().list(user)).toEqual({ ok: false, reason: 'only-admins' });
    expect(read).not.toHaveBeenCalled();
  });

  it('goes on with what is there, writes down who said so, and then the jobs run', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    expect(await its.onHold().useWhatIsThere(user, ann, 'old')).toMatchObject({ ok: false });
    expect(its.audit).toEqual([]);
    expect(await its.onHold().useWhatIsThere(admin, ann, 'old')).toEqual({ ok: true });
    expect(its.audit).toEqual([
      {
        id: expect.any(String) as unknown,
        personId: ann,
        accountId: admin.accountId,
        action: 'used-what-is-there',
        details: { problem: 'older' },
      },
    ]);
    expect(await its.list()).toEqual([]);
    expect(await its.job(ann)).toEqual({ outcome: 'done' });
  });

  it('tells the admins again the next time, also when no job ran after "use what is there"', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    expect(await its.onHold().useWhatIsThere(admin, ann, 'old')).toEqual({ ok: true });
    its.folders.set(ann, EMPTY);
    await its.job(ann);
    expect(await its.inboxOf(admin)).toHaveLength(2);
  });

  it('does it once, however often somebody presses', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    const press = () => its.onHold().useWhatIsThere(admin, ann, 'old');
    const both = await Promise.all([press(), press()]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(await press()).toEqual({ ok: false, reason: 'not-stopped' });
    expect(its.audit).toHaveLength(1);
    expect(await its.job(ann)).toEqual({ outcome: 'done' });
  });

  // What the page and RECORD-02 in the troubleshooting page say about each reason.
  it.each<[PersonOnHold['why'], (its: World) => unknown]>([
    ['older', (its) => its.folders.set(ann, OLD)],
    ['other', (its) => its.folders.set(ann, OTHER)],
    ['lost', (its) => its.folders.set(ann, EMPTY)],
    ['cannot-read', (its) => its.folders.set(ann, gone)],
  ])('lets the work go on by itself once the newest copy is back: %s', async (why, happens) => {
    const its = await world();
    happens(its);
    expect(await its.list()).toMatchObject([{ id: ann, why }]);
    its.folders.set(ann, NEW);
    expect(await its.list()).toEqual([]);
    expect(await its.job(ann)).toEqual({ outcome: 'done' });
  });

  it.each<[PersonOnHold['why'], (its: World) => unknown]>([
    ['cut-off', (its) => its.setMark(ann, { kind: 'job', jobId: asJobId('gone'), before: 'new' })],
    ['unknown', (its) => its.setMark(ann, { kind: 'none' })],
    ['damaged', (its) => its.requests.damageMark(ann)],
  ])('needs an admin also when the newest copy is there: %s', async (why, happens) => {
    const its = await world();
    await happens(its);
    its.folders.set(ann, OTHER);
    await its.job(ann);
    its.folders.set(ann, NEW);
    expect(await its.list()).toMatchObject([{ id: ann, why, fingerprint: 'new' }]);
    expect(await its.job(ann)).toMatchObject({ failure: 'folder' });
    expect(await its.onHold().useWhatIsThere(admin, ann, 'new')).toEqual({ ok: true });
    expect(await its.job(ann)).toEqual({ outcome: 'done' });
  });

  it('needs an admin also when a job lost the record and the newest copy is back', async () => {
    const its = await world();
    await its.job(ann, EMPTY);
    expect(await its.list()).toMatchObject([{ id: ann, why: 'lost' }]);
    its.folders.set(ann, NEW);
    expect(await its.list()).toMatchObject([{ id: ann, why: 'cut-off' }]);
    expect(await its.job(ann)).toMatchObject({ failure: 'folder' });
  });

  it('changes nothing when the folder is another one than the page showed', async () => {
    const its = await world();
    its.folders.set(ann, OLD);
    await its.job(ann);
    its.folders.set(ann, OTHER);
    const said = await its.onHold().useWhatIsThere(admin, ann, 'old');
    expect(said).toEqual({ ok: false, reason: 'changed-since' });
    expect(its.audit).toEqual([]);
    expect(await its.list()).toMatchObject([{ id: ann, why: 'other', fingerprint: 'other' }]);
    expect(await its.job(ann)).toMatchObject({ failure: 'folder' });
  });
});
