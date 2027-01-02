import { mailboxWorld } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { asPersonId } from '../ids.js';
import type { MailCheckAnswer } from '../ports/mail-check.js';
import { UpstreamError, type MailProblem } from '../ports/upstream.js';

const { PASSWORD, SETTINGS, mailboxOf, owner, testJob, zoe } = mailboxWorld;

/** All data is synthetic, and nothing here connects to anything. */

let world: mailboxWorld.World;
beforeEach(async () => {
  world = await mailboxWorld.world();
  mailboxOf(await world.service.save(owner, zoe, { settings: SETTINGS, password: PASSWORD }));
});

const found = async () => mailboxOf(await world.service.find(owner, zoe));
const DONE = { outcome: 'done' };
const stopped = (problem: MailProblem): MailCheckAnswer => ({
  outcome: 'stopped',
  problem,
  reason: 'made-up reason',
  code: 535,
  refused: [],
  leftOut: 0,
});
const HOLD = { stop: { aborted: false, addEventListener: () => 0, removeEventListener: () => 0 } };

describe('[mail-connection] the test of a mailbox', () => {
  it('asks for sending with the own address alone, then only signs in to read', async () => {
    expect(await world.runNext()).toEqual(DONE);
    expect(world.mailCheck.asked).toEqual([{ from: 'zoe@example.org', to: ['zoe@example.org'] }]);
    expect(world.reader.signedIn).toBe(1);
    // It looks for no mail, so it loses none either.
    expect(world.reader.asked).toEqual([]);
    expect(await found()).toEqual({
      state: 'saved',
      settings: SETTINGS,
      test: { state: 'passed', at: '2026-12-31T12:00:00.000Z' },
    });
  });

  it.each<[MailProblem, string]>([
    ['wrong-password', 'MAILBOX-02'],
    ['server-unreachable', 'MAILBOX-03'],
    ['bad-certificate', 'MAILBOX-04'],
    ['server-not-usable', 'MAILBOX-10'],
    ['sender-refused', 'MAILBOX-06'],
  ])('says for sending: %s, and does not go on to read', async (problem, problemCode) => {
    world.mailCheck.answer = stopped(problem);
    // The job itself did what it had to, so nobody gets a message that one failed.
    expect(await world.runNext()).toEqual(DONE);
    expect((await found()).test).toEqual({
      state: 'failed',
      at: '2026-12-31T12:00:00.000Z',
      about: 'sending',
      problem,
      problemCode,
    });
    expect(world.reader.signedIn).toBe(0);
    expect(await world.service.isConnected(zoe)).toBe(false);
  });

  it.each<[MailProblem, string]>([
    ['wrong-password', 'MAILBOX-02'],
    ['server-unreachable', 'MAILBOX-03'],
    ['bad-certificate', 'MAILBOX-04'],
  ])('says for reading: %s', async (problem, problemCode) => {
    world.reader.look = { foldersNotFound: [], stopped: { problem, reason: 'made-up reason' } };
    expect(await world.runNext()).toEqual(DONE);
    expect((await found()).test).toMatchObject({ about: 'reading', problem, problemCode });
  });

  it('says which of the named mailboxes are not there', async () => {
    mailboxOf(await world.service.changeMailboxesToRead(owner, zoe, ['INBOX', 'Junk', 'Old']));
    world.reader.look = { foldersNotFound: ['Junk'] };
    await world.runNext();
    await world.runNext();
    expect((await found()).test).toEqual({
      state: 'failed',
      at: expect.any(String) as string,
      about: 'reading',
      problem: 'mailbox-not-read',
      problemCode: 'APP-01',
      mailboxesNotFound: ['Junk'],
    });
  });

  it('did not pass when the mail server was not asked at all', async () => {
    world.mailCheck.answer = { outcome: 'not-asked', reason: 'made-up reason' };
    await world.runNext();
    expect((await found()).test).toMatchObject({
      about: 'sending',
      problem: 'address-not-supported',
    });
  });

  it('leaves an entry in the log for each that fails, with nothing about the person', async () => {
    world.mailCheck.answer = stopped('wrong-password');
    await world.runNext();
    expect(world.logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('test of a mailbox') as string,
        fields: {
          jobId: 'job-1',
          about: 'sending',
          reason: 'made-up reason',
          code: 535,
          problemCode: 'MAILBOX-02',
        },
      },
    ]);
    for (const text of ['marker', 'zoe', 'example.org']) {
      expect(world.logger.contains(text), text).toBe(false);
    }
  });

  it('says only once in the log that a server cannot be used, where it was checked', async () => {
    world.mailCheck.answer = stopped('server-not-usable');
    await world.runNext();
    expect(world.logger.entries).toEqual([]);
  });
});

describe('[mail-connection] a password that is refused', () => {
  const press = async () => {
    mailboxOf(await world.service.test(owner, zoe));
    await world.runNext();
  };

  it('is counted, also when something else goes wrong in between', async () => {
    world.mailCheck.answer = stopped('wrong-password');
    await world.runNext();
    world.mailCheck.answer = stopped('server-unreachable');
    await press();
    expect((await found()).state).toBe('saved');
    world.mailCheck.answer = { outcome: 'taken', refused: [], leftOut: 0 };
    world.reader.look = {
      foldersNotFound: [],
      stopped: { problem: 'wrong-password', reason: 'made-up' },
    };
    await press();
    expect((await found()).state).toBe('reconnect');
  });

  it('counts from the beginning once it has worked', async () => {
    world.mailCheck.answer = stopped('wrong-password');
    await world.runNext();
    world.mailCheck.answer = { outcome: 'taken', refused: [], leftOut: 0 };
    await press();
    world.mailCheck.answer = stopped('wrong-password');
    await press();
    expect((await found()).state).toBe('saved');
  });

  it('is not tried a third time by a test that waited already', async () => {
    world.mailCheck.answer = stopped('wrong-password');
    const about = world.queued[0]?.about ?? {};
    for (let job = 0; job < 4; job += 1) {
      const hold = { ...HOLD, confirm: () => Promise.resolve(true) };
      expect(await world.tests.run(testJob(about), hold)).toEqual(DONE);
    }
    expect(world.mailCheck.asked).toHaveLength(2);
  });
});

describe('[mail-connection] a test that cannot be made', () => {
  const FAILED = { outcome: 'failed' };

  it('asks nobody once the job has lost the person, before each of the two', async () => {
    expect(await world.runNext({ confirm: () => Promise.resolve(false) })).toEqual(FAILED);
    expect(world.mailCheck.asked).toEqual([]);
    mailboxOf(await world.service.test(owner, zoe));
    const answers = [true, false];
    const confirm = () => Promise.resolve(answers.shift() === true);
    expect(await world.runNext({ confirm })).toEqual(FAILED);
    expect(world.mailCheck.asked).toHaveLength(1);
    expect(world.reader.signedIn).toBe(0);
    expect((await found()).test).toEqual({ state: 'never' });
  });

  it('leaves an error of the program to the runner, and records nothing', async () => {
    world.mailCheck.ask = () => Promise.reject(new UpstreamError('no-sandbox', 'made-up'));
    await expect(world.runNext()).rejects.toThrow(UpstreamError);
    expect((await found()).test).toEqual({ state: 'never' });
  });

  it('is done without asking when the mailbox is gone, is of somebody else or does not open', async () => {
    const about = world.queued[0]?.about ?? {};
    const hold = { ...HOLD, confirm: () => Promise.resolve(true) };
    const other = asPersonId('bbbbbbbb-0000-4000-8000-00000000ffff');
    expect(await world.tests.run(testJob(about, other), hold)).toEqual(DONE);
    world.box.isLost = true;
    expect(await world.tests.run(testJob(about), hold)).toEqual(DONE);
    world.box.isLost = false;
    await world.service.remove(owner, zoe);
    expect(await world.runNext()).toEqual(DONE);
    expect(world.mailCheck.asked).toEqual([]);
  });

  it('fails without the id of a mailbox, and without the details of the person', async () => {
    const hold = { ...HOLD, confirm: () => Promise.resolve(true) };
    expect(await world.tests.run(testJob({}), hold)).toEqual(FAILED);
    world.people.find = () => Promise.resolve(undefined);
    expect(await world.runNext()).toEqual({ outcome: 'failed', failure: 'no-details' });
    expect(world.mailCheck.asked).toEqual([]);
    expect(world.logger.entries.map(({ level }) => level)).toEqual(['warn', 'warn']);
  });
});

describe('[mail-connection] a job that found the password refused', () => {
  const at = (time: string) => new Date(`2026-12-31T${time}Z`);
  const refuse = (startedAt: Date | undefined) => world.tests.needsNewConnection(zoe, startedAt);

  it('has the person connect the mailbox again, and nothing uses it before that', async () => {
    await world.runNext();
    await refuse(at('12:30:00'));
    await refuse(at('12:30:00'));
    expect(await found()).toMatchObject({
      state: 'reconnect',
      settings: SETTINGS,
      test: { state: 'failed', problem: 'wrong-password' },
    });
    expect(await world.service.isConnected(zoe)).toBe(false);
    expect(mailboxOf(await world.service.test(owner, zoe)).state).toBe('reconnect');
    expect(world.queued).toEqual([]);
  });

  it('counts also when nobody knows when that job began', async () => {
    await world.runNext();
    await refuse(undefined);
    expect((await found()).state).toBe('reconnect');
  });

  it('changes nothing when the mailbox was connected again since, or is gone', async () => {
    // Saved again, and not tested yet.
    await refuse(at('11:00:00'));
    await refuse(undefined);
    expect((await found()).state).toBe('saved');
    await world.runNext();
    // Tested after that job began.
    await refuse(at('11:00:00'));
    expect(await world.service.isConnected(zoe)).toBe(true);
    await world.service.remove(owner, zoe);
    await refuse(at('12:30:00'));
    expect((await found()).state).toBe('none');
  });
});
