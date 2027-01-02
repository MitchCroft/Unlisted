import {
  asAccountId,
  asJobId,
  asPersonId,
  asRequestRef,
  JOB_KINDS,
  KeptBackReminders,
  NOTHING_KEPT_BACK,
  RemindersWait,
  UnreadablePersonError,
  UpstreamError,
  type Job,
  type JobArguments,
  type JobHold,
  type JobKind,
  type LettersWritten,
  type PersonProfile,
  type PrepareOptions,
  type PrepareResult,
  type RemindersToWrite,
  type RequestRef,
} from '@unlisted/core';
import {
  FakeClock,
  FakeFolderDetails,
  FakeMailboxLookRepository,
  FakePersonRepository,
  FakeRequestRepository,
  HELD,
  heldUntil,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { createWritingHandlers } from './job-handlers.js';
import { LettersSoFar } from './letters-so-far.js';

/** All data is synthetic. */
const ann = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a01');
const owner = asAccountId('account-owner');
/** Stands for everything that the app knows about her. */
const MARKER = 'made-up-marker';
const PROFILE = { name: MARKER, email: `${MARKER}@example.org`, place: 'uk' } as const;
const NOW = new Date('2027-03-02T10:00:00Z');
const RESULT: PrepareResult = {
  letters: 3,
  forms: 2,
  reminders: 1,
  takenOut: 4,
  notTakenOut: [],
};

/** Ann, whose details are the first ones, and what upstream is asked, in order. */
async function world() {
  const [people, folderDetails, logger] = [
    new FakePersonRepository(),
    new FakeFolderDetails(),
    new RecordingLogger(),
  ];
  await people.add({
    id: ann,
    owner,
    displayName: MARKER,
    startingSet: 'all',
    workContacts: true,
    reviewMode: 'every_batch',
    profile: PROFILE,
    consent: undefined,
  });
  const asked: (readonly [string, unknown])[] = [];
  /** Called while upstream works. */
  const during: { setProfile?: () => unknown; prepare?: () => unknown } = {};
  const signals: unknown[] = [];
  const gateway = {
    setProfile: async (_id: unknown, profile: PersonProfile, stop: unknown) => {
      asked.push(['setProfile', profile]);
      signals.push(stop);
      await during.setProfile?.();
    },
    prepare: async (
      _id: unknown,
      what: PrepareOptions,
      stop: unknown,
      onWritten?: LettersWritten,
    ) => {
      asked.push(['prepare', what]);
      signals.push(stop);
      onWritten?.(RESULT.letters);
      await during.prepare?.();
      return RESULT;
    },
    writeReminders: (_id: unknown, what: RemindersToWrite, stop: unknown) => {
      asked.push(['writeReminders', what]);
      signals.push(stop);
      return Promise.resolve({ reminders: 2 });
    },
  };
  const inDoubt: RequestRef[] = [];
  const questions = { mayHaveGone: () => Promise.resolve(inDoubt) };
  const looks = new FakeMailboxLookRepository();
  const mailboxes: unknown[] = ['one'];
  const remindersWait = new RemindersWait({
    looks,
    mailboxes: { listMailConnections: () => Promise.resolve(mailboxes) },
  });
  const requests = new FakeRequestRepository();
  const keptBackReminders = new KeptBackReminders({ repository: requests, logger });
  const lettersSoFar = new LettersSoFar();
  /** Who was asked about for a job that nobody asked for, and what the answer is. */
  const byItself = { asked: [] as unknown[], mayRemind: true };
  const mayRemind = {
    of: ({ id }: { readonly id: unknown }) => {
      byItself.asked.push(id);
      return Promise.resolve(byItself.mayRemind);
    },
  };
  const handlers = createWritingHandlers({
    ...{ people, folderDetails, gateway, questions, remindersWait, lettersSoFar, logger },
    ...{ keptBackReminders, mayRemind, clock: new FakeClock(NOW) },
  });
  const run = (
    kind: 'update_profile' | 'prepare' | 'chase',
    hold: JobHold = HELD,
    about: JobArguments = {},
    origin?: 'schedule',
  ) =>
    handlers[kind].run(
      { ...jobOf(kind, about), ...(origin === undefined ? {} : { origin }) },
      hold,
    );
  return {
    ...{ people, folderDetails, logger, asked, signals, during, inDoubt, handlers, run },
    byItself,
    /** She agreed to her details, and the set-up is finished. */
    agree: async () => {
      const given = { givenBy: owner, givenAt: NOW, givenFor: 'self' } as const;
      await people.addConsent(ann, 1, { ...given, wording: 'Yes' });
      await people.noteSetUpFinished(ann);
      await folderDetails.noteVersion(ann, (await people.find(ann))?.profileVersion);
    },
    ...{ lettersSoFar, looks, mailboxes, requests },
  };
}

const jobOf = (kind: JobKind, about: JobArguments): Job => ({
  id: asJobId('job-1'),
  personId: ann,
  kind,
  state: 'running',
  arguments: about,
  requestedBy: owner,
  createdAt: new Date(0),
  startedAt: new Date(0),
  finishedAt: undefined,
  exitCode: undefined,
  failure: undefined,
});

/** Says yes so many times, and then that the job has lost its person. */
const yesTimes = (times: number): JobHold => {
  let left = times;
  return { ...HELD, confirm: () => Promise.resolve((left -= 1) >= 0) };
};

/** What upstream is asked for her when nothing stands against it. */
const EVERYBODY = {
  ...{ brokers: 'all', workContacts: true, mayHaveGone: [] },
  keptBack: NOTHING_KEPT_BACK,
};

const all = ['update_profile', 'prepare', 'chase'] as const;

describe('[job-cycle] the jobs that write', () => {
  it('are only these three: none of them sends a letter or looks into a mailbox', async () => {
    const { handlers } = await world();
    expect(Object.keys(handlers).sort()).toEqual(['chase', 'prepare', 'update_profile']);
    const without = JOB_KINDS.filter((kind) => !Object.hasOwn(handlers, kind));
    // The worker adds the last one, which only signs in: see `MailboxTests`.
    expect(without).toEqual(['send_approved', 'read_replies', 'act', 'test_mailbox']);
  });

  it.each(all)('%s fails for somebody whose details nobody has filled in', async (kind) => {
    const { people, asked, logger, run } = await world();
    people.addWithoutProfile(ann, owner);
    expect(await run(kind)).toEqual({ outcome: 'failed', failure: 'no-details' });
    expect(asked).toEqual([]);
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: 'A job cannot be done: nobody has filled in the details of the person yet',
        fields: { jobId: 'job-1', kind },
      },
    ]);
  });

  it.each(all)('%s fails for somebody who is not there any more', async (kind) => {
    const { people, asked, logger, run } = await world();
    await people.removeWithoutFolder(ann);
    expect(await run(kind)).toEqual({ outcome: 'failed' });
    expect(asked).toEqual([]);
    expect(logger.entries).toMatchObject([
      { message: 'A job cannot be done: the person is not in the app any more' },
    ]);
  });

  it.each(all)('%s passes on that the record of the person is damaged', async (kind) => {
    const { people, asked, run } = await world();
    people.makeUnreadable(ann);
    await expect(run(kind)).rejects.toThrow(UnreadablePersonError);
    expect(asked).toEqual([]);
  });

  it.each(all)('%s gives upstream the signal to stop', async (kind) => {
    const { signals, run } = await world();
    const { signal } = new AbortController();
    await run(kind, heldUntil(signal));
    expect(signals.length).toBeGreaterThan(0);
    for (const given of signals) expect(given).toBe(signal);
  });

  it.each(all)('%s writes nothing about the person into the log', async (kind) => {
    const { logger, run } = await world();
    await run(kind);
    expect(logger.contains(MARKER)).toBe(false);
    expect(logger.contains(ann)).toBe(false);
  });
});

describe('[job-cycle] update_profile', () => {
  it('hands over the details, and then notes which ones the folder has', async () => {
    const { asked, folderDetails, run } = await world();
    expect(await run('update_profile')).toEqual({ outcome: 'done' });
    expect(asked).toEqual([['setProfile', PROFILE]]);
    expect(await folderDetails.versionIn(ann)).toBe(1);
  });

  it('reads the details when it runs, and does it again also when the folder has them', async () => {
    const { people, asked, folderDetails, run } = await world();
    const moved = { ...PROFILE, city: 'Leeds' };
    expect(await people.changeProfile(ann, 1, { profile: moved })).toBe('saved');
    await folderDetails.noteVersion(ann, 2);
    await run('update_profile');
    expect(asked).toEqual([['setProfile', moved]]);
    expect(await folderDetails.versionIn(ann)).toBe(2);
  });

  it('says that nobody knows from before it begins until upstream has said yes', async () => {
    const { during, folderDetails, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    let meanwhile: unknown = 'not asked';
    during.setProfile = async () => {
      meanwhile = await folderDetails.versionIn(ann);
      throw new UpstreamError('not-finished', 'It was cut off');
    };
    await expect(run('update_profile')).rejects.toThrow('It was cut off');
    expect(meanwhile).toBeUndefined();
    expect(await folderDetails.versionIn(ann)).toBeUndefined();
  });

  it('notes the version that it has handed over when there is a newer one by then', async () => {
    const { people, during, folderDetails, run } = await world();
    during.setProfile = () => people.changeProfile(ann, 1, { profile: { ...PROFILE, city: 'X' } });
    expect(await run('update_profile')).toEqual({ outcome: 'done' });
    expect((await people.find(ann))?.profileVersion).toBe(2);
    expect(await folderDetails.versionIn(ann)).toBe(1);
  });

  it('calls nothing once the job has lost its person', async () => {
    const { asked, folderDetails, run } = await world();
    expect(await run('update_profile', yesTimes(0))).toEqual({ outcome: 'failed' });
    expect(asked).toEqual([]);
    // It has done nothing, so at most nobody knows.
    expect(await folderDetails.versionIn(ann)).toBeUndefined();
  });
});

describe('[job-cycle] prepare', () => {
  it('writes to the chosen companies, with the limits of the job', async () => {
    const { asked, folderDetails, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    const about = { atMostLetters: 5, atMostForms: 0 };
    expect(await run('prepare', HELD, about)).toEqual({ outcome: 'done' });
    expect(asked).toEqual([['prepare', { ...EVERYBODY, letters: 5, forms: 0 }]]);
  });

  it('[dashboard] counts the letters while it writes them', async () => {
    const { during, lettersSoFar, run } = await world();
    let meanwhile: unknown;
    during.prepare = () => (meanwhile = lettersSoFar.of(jobOf('prepare', {})));
    await run('prepare');
    expect(meanwhile).toBe(3);
  });

  it('says in the log how much it wrote, and nothing else', async () => {
    const { folderDetails, logger, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    await run('prepare');
    expect(logger.entries).toEqual([
      {
        level: 'info',
        message: 'Wrote letters. They wait until somebody has looked at them',
        fields: { jobId: 'job-1', letters: 3, forms: 2, reminders: 1, takenOut: 4, notTakenOut: 0 },
      },
    ]);
  });

  it('[replies] writes no reminder after a look that failed, and says so in the log', async () => {
    const { asked, folderDetails, logger, looks, mailboxes, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    const look = { jobId: asJobId('job-0'), startedAt: new Date(0), whyNot: undefined };
    const found = { newReplies: 0, unclearMail: 0, hadMore: false };
    const all = EVERYBODY;
    await looks.save(ann, { ...look, ...found, gotToEnd: false });
    expect(await run('prepare')).toEqual({ outcome: 'done' });
    expect(asked.at(-1)).toEqual(['prepare', { ...all, withoutReminders: true }]);
    expect(logger.entries.at(-1)).toMatchObject({ fields: { remindersWait: true } });

    // Nobody without a mailbox waits, and nobody after a look that works.
    mailboxes.pop();
    await run('prepare');
    expect(asked.at(-1)).toEqual(['prepare', all]);
    mailboxes.push('one');
    await looks.save(ann, { ...look, ...found, gotToEnd: true });
    await run('prepare');
    expect(asked.at(-1)).toEqual(['prepare', all]);
    expect(logger.entries.at(-1)?.fields).not.toHaveProperty('remindersWait');
  });

  it('[review-approve] says which reminders somebody left out, and none goes while that is not clear', async () => {
    const { asked, folderDetails, logger, requests, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    const ref = asRequestRef('req-00000001');
    requests.keepBack(ann, [ref], new Date(1));
    await run('prepare');
    const kept = new Map([[ref, { reason: 'left-out', since: new Date(1) }]]);
    expect(asked.at(-1)).toMatchObject(['prepare', { keptBack: { requests: kept, damaged: [] } }]);

    requests.damageKeptBack(ann, ref);
    await run('prepare');
    expect(asked.at(-1)).toMatchObject([
      'prepare',
      { keptBack: { damaged: [expect.any(String)] } },
    ]);
    expect(logger.entries).toContainEqual(
      expect.objectContaining({
        level: 'error',
        fields: expect.objectContaining({ problemCode: 'JOB-10' }) as unknown,
      }),
    );
  });

  it('[review-approve] writes nothing when it cannot read which reminders somebody left out', async () => {
    const { asked, folderDetails, requests, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    requests.listKeptBack = () => Promise.reject(new Error('It is away'));
    await expect(run('prepare')).rejects.toThrow('It is away');
    expect(asked).toEqual([]);
  });

  // A job before it was cut off, or never ran. The letters would have the old name.
  it.each([
    ['unknown', undefined],
    ['older', 1],
    ['higher, which is not newer', 9],
  ])('first hands over the details when those in the folder are %s', async (_what, version) => {
    const { people, asked, folderDetails, run } = await world();
    const moved = { ...PROFILE, city: 'Leeds' };
    await people.changeProfile(ann, 1, { profile: moved });
    await folderDetails.noteVersion(ann, version);
    expect(await run('prepare')).toEqual({ outcome: 'done' });
    expect(asked).toMatchObject([
      ['setProfile', moved],
      ['prepare', {}],
    ]);
    expect(await folderDetails.versionIn(ann)).toBe(2);
  });

  it('[review-approve] says which letters may have gone, and hands over no other details then', async () => {
    const { asked, folderDetails, inDoubt, logger, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    inDoubt.push(asRequestRef('req-00000001'));
    expect(await run('prepare')).toEqual({ outcome: 'done' });
    expect(asked).toMatchObject([['prepare', { mayHaveGone: inDoubt }]]);

    await folderDetails.noteVersion(ann, undefined);
    expect(await run('prepare')).toEqual({ outcome: 'failed', failure: 'letters-in-doubt' });
    expect(asked).toHaveLength(1);
    expect(logger.entries.at(-1)).toEqual({
      level: 'warn',
      message: expect.stringContaining('Letters were not written') as string,
      fields: { jobId: 'job-1', letters: 1 },
    });
  });

  it('writes nothing when upstream does not take the details', async () => {
    const { asked, during, run } = await world();
    during.setProfile = () => {
      throw new UpstreamError('refused', 'Not done');
    };
    await expect(run('prepare')).rejects.toThrow('Not done');
    expect(asked).toHaveLength(1);
  });

  // Handing over the details of somebody with many letters can take minutes.
  it('goes by the choice of companies as it is right before it writes', async () => {
    const { people, asked, during, run } = await world();
    during.setProfile = () =>
      people.changeSettings(ann, { startingSet: 'people-search', workContacts: false });
    await run('prepare');
    expect(asked[1]).toEqual([
      'prepare',
      { ...EVERYBODY, brokers: 'people-search', workContacts: false },
    ]);
  });

  it.each([
    [0, []],
    [1, ['setProfile']],
  ])('asks before each call: after %d yes it has made only these', async (times, calls) => {
    const { asked, run } = await world();
    expect(await run('prepare', yesTimes(times))).toEqual({ outcome: 'failed' });
    expect(asked.map(([name]) => name)).toEqual(calls);
  });
});

describe('[schedule] the reminders that are due', () => {
  it('are written with what somebody left out, and the log says how many', async () => {
    const { asked, folderDetails, logger, requests, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    const ref = asRequestRef('req-00000001');
    requests.keepBack(ann, [ref], new Date(1));
    expect(await run('chase')).toEqual({ outcome: 'done' });
    const kept = new Map([[ref, { reason: 'left-out', since: new Date(1) }]]);
    const what = { keptBack: { requests: kept, damaged: [] }, now: NOW };
    expect(asked).toEqual([['writeReminders', what]]);
    expect(logger.entries).toEqual([
      {
        level: 'info',
        message: 'Wrote reminders. They wait until somebody has looked at them',
        fields: { jobId: 'job-1', reminders: 2 },
      },
    ]);
  });

  it('are not written when the replies were not read, and the job is done', async () => {
    const { agree, asked, byItself, logger, run } = await world();
    await agree();
    byItself.mayRemind = false;
    expect(await run('chase', HELD, {}, 'schedule')).toEqual({ outcome: 'done' });
    expect(asked).toEqual([]);
    expect(logger.entries).toMatchObject([
      { level: 'info', message: expect.stringContaining('No reminders were written') as string },
    ]);
  });

  it('first get the details that the person has now', async () => {
    const { asked, folderDetails, run } = await world();
    await folderDetails.noteVersion(ann, undefined);
    await run('chase');
    expect(asked.map(([name]) => name)).toEqual(['setProfile', 'writeReminders']);
  });

  it('are not written once the job has lost its person', async () => {
    const { asked, folderDetails, run } = await world();
    await folderDetails.noteVersion(ann, 1);
    expect(await run('chase', yesTimes(0))).toEqual({ outcome: 'failed' });
    expect(asked).toEqual([]);
  });
});

describe('[schedule] a job that nobody asked for', () => {
  it.each(['chase', 'prepare'] as const)(
    'writes nothing with %s once the consent is gone, and nobody is told of a failure',
    async (kind) => {
      const { asked, logger, run } = await world();
      expect(await run(kind, HELD, {}, 'schedule')).toEqual({ outcome: 'done' });
      expect(asked).toEqual([]);
      expect(logger.entries).toMatchObject([
        { level: 'info', message: expect.stringContaining('nobody has agreed') as string },
      ]);
      // Somebody who presses the button can still do it.
      await run(kind);
      expect(asked.length).toBeGreaterThan(0);
    },
  );

  it('writes to new companies without reminders when the replies were not read just before that', async () => {
    const { agree, asked, byItself, looks, run } = await world();
    await agree();
    byItself.mayRemind = false;
    await run('prepare', HELD, {}, 'schedule');
    expect(asked.at(-1)).toMatchObject(['prepare', { withoutReminders: true }]);
    byItself.mayRemind = true;
    await run('prepare', HELD, {}, 'schedule');
    expect(asked.at(-1)?.[1]).not.toHaveProperty('withoutReminders');
    expect(byItself.asked).toEqual([ann, ann]);
    // The question for somebody who pressed a button is another one.
    expect(await looks.find(ann)).toBeUndefined();
    await run('prepare');
    expect(byItself.asked).toEqual([ann, ann]);
  });
});
