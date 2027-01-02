import {
  EVERY_BROKER,
  HELD,
  KillSteps,
  NEVER_STOPS,
  sendJobWorld,
  sendingWorld,
  testHash,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAuditEntryId } from '../audit/audit-entry.js';
import { asJobId, asSendId } from '../ids.js';
import type { JobHold } from '../jobs/job-handler.js';
import {
  UpstreamError,
  type SendResult,
  type UpstreamGateway,
  type WaitingLetter,
} from '../ports/upstream.js';
import { storeMailTest } from '../mailbox/mail-test-result.js';
import type { SaidOfEach } from './changes.js';
import { fingerprintOf } from './fingerprints.js';
import { mostThatWent } from './most-that-went.js';
import { NO_CALL_AFTER_MS } from './send-approved.js';

const { MAIL_SETTINGS, MAILBOX_ID, NOW, PASSED, PASSWORD, owner, shown, zoe } = sendingWorld;
const { sendJob } = sendJobWorld;

type SendJob = Awaited<ReturnType<typeof sendJob>>;

const companies = (letters: readonly { readonly brokerName: string }[]): readonly string[] =>
  letters.map(({ brokerName }) => brokerName);
/** Nothing went, and the approval is used up. */
const expectNothingWent = async (it: SendJob, stopped: string): Promise<void> => {
  expect(it.delivered()).toEqual([]);
  expect(it.gateway.calls.map(({ method }) => method)).not.toContain('sendQueued');
  const { beganAt, ended } = await it.last();
  expect({ beganAt, ended }).toMatchObject({
    beganAt: undefined,
    ended: { stopped, mayHaveGone: 'none' },
  });
  expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
};
const NOTHING_SENT = { outcome: 'failed', failure: 'nothing-sent' };

const mailbox = {
  ...{ id: MAILBOX_ID, personId: zoe, kind: 'smtp', preset: undefined, lastTest: PASSED },
  ...{ settings: MAIL_SETTINGS, sealedSecret: 'sealed' },
};
/** The mail server refused the password so often. */
const refusedTimes = (refused: number) => {
  const failed = { state: 'failed', about: 'sending', problem: 'wrong-password' } as const;
  return storeMailTest({ ...failed, refused }, NOW);
};
const saveAnew = (it: SendJob, lastTest = undefined as typeof mailbox.lastTest | undefined) =>
  it.mailboxes.replaceMailConnection({ ...mailbox, lastTest });

describe('[review-approve] the job that sends what was approved', () => {
  it('sends each letter once, word for word as it was shown, and says so', async () => {
    const it = await sendJob({ first: 3, answers: 1 });
    const waiting = await it.waiting();
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toEqual(waiting);
    const { beganAt, ended, tries } = await it.last();
    expect({ beganAt, tries }).toEqual({ beganAt: it.clock.now(), tries: 4 });
    expect(ended).toEqual({ at: it.clock.now(), mayHaveGone: 'none' });
    expect(Object.values(await it.states())).toEqual(['went', 'went', 'went', 'went']);
  });

  it('[sent-log] keeps what went, with the recipient, the time, the subject and the text', async () => {
    const it = await sendJob({ first: 2, answers: 1 });
    const waiting = await it.waiting();
    await it.approved();
    await it.run();
    const { sent = [] } = (await it.requests.load(zoe)) ?? {};
    for (const { byHandOnly: _byHandOnly, ...letter } of waiting) {
      expect(sent).toContainEqual({ ...letter, sentAt: it.clock.now() });
    }
    // With the letter from before the answer. None is there twice, although the record was read again.
    expect(sent).toHaveLength(4);
  });

  it('sends nothing without an approval, also when somebody queued the job directly', async () => {
    const it = await sendJob();
    const job = { personId: zoe, kind: 'send_approved', requestedBy: owner.accountId } as const;
    const approved = testHash.sha256('made up');
    for (const [index, about] of [{}, { approved }].entries()) {
      const id = asJobId(`job-${String(index)}`);
      await it.jobs.add({ ...job, id, arguments: about, createdAt: it.clock.now() });
      expect(await it.run()).toMatchObject(NOTHING_SENT);
    }
    expect(it.delivered()).toEqual([]);
    expect(await it.sendings.findLast(zoe)).toBeUndefined();
    expect(it.gateway.calls.map(({ method }) => method)).not.toContain('sendQueued');
  });

  it('sends nothing when the job names another approval than its own', async () => {
    const it = await sendJob();
    await it.approved();
    const sendings = differing(it.parts().sendings, {
      findByJob: async (...given) => {
        const found = await it.sendings.findByJob(...given);
        return found && { ...found, fingerprint: testHash.sha256('another') };
      },
    });
    expect(await it.run({ parts: { sendings } })).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, 'damaged');
    // The approval is as it was stored, and the job has another one in mind, or only a part of it.
    for (const about of [{ approved: testHash.sha256('another') }, { atMostLetters: 1 }]) {
      const other = await sendJob();
      await other.approved();
      expect(await other.run({ about })).toMatchObject(NOTHING_SENT);
      await expectNothingWent(other, 'damaged');
    }
  });

  it('sends nothing while nobody knows what became of the letters of another send', async () => {
    const it = await sendJob();
    await it.approved();
    const sendings = differing(it.parts().sendings, {
      listInDoubt: () => Promise.resolve([{ sendId: asSendId('another') }] as never),
    });
    expect(await it.run({ parts: { sendings } })).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, 'open-question');
  });

  const settings = { ...MAIL_SETTINGS, username: 'other@example.org' };
  const changes: readonly [string, string, (it: SendJob) => Promise<unknown>][] = [
    ['the agreement was taken back', 'no-consent', (it) => it.takeConsentBack()],
    ['somebody agreed again', 'consent-changed', (it) => it.agreeAgain()],
    ['the details changed', 'no-consent', (it) => it.changeDetails()],
    [
      'the details changed, and the owner agreed',
      'details-changed',
      (it) => it.changeDetails(true),
    ],
    [
      'nobody knows which details the removal tool has',
      'folder-behind',
      (it) => it.folderDetails.noteVersion(zoe, undefined),
    ],
    [
      'the mailbox is another one',
      'mailbox-changed',
      (it) => it.mailboxes.replaceMailConnection({ ...mailbox, settings }),
    ],
    [
      'the mailbox is gone',
      'mailbox-changed',
      (it) => it.mailboxes.removeMailConnection(zoe, MAILBOX_ID),
    ],
    [
      'the password was taken away',
      'mailbox-changed',
      (it) => it.mailboxes.removeMailSecret(zoe, MAILBOX_ID),
    ],
    ['the password was saved anew and not tested yet', 'mailbox-changed', (it) => saveAnew(it)],
    ['the password was refused once', 'mailbox-changed', (it) => saveAnew(it, refusedTimes(1))],
    ['the password was refused twice', 'mailbox-changed', (it) => saveAnew(it, refusedTimes(2))],
    ['the list is another one', 'list-changed', (it) => it.requests.addSent(zoe, [])],
    ['the removal tool has another letter', 'letters-differ', (it) => it.rewriteLetters()],
    ['whoever approved is not the owner any more', 'not-allowed', (it) => it.giveAway()],
    ['an admin disabled the account that approved', 'not-allowed', (it) => it.disableOwner()],
  ];
  it.each(changes)('sends nothing when %s', async (_what, reason, change) => {
    const it = await sendJob();
    await it.approved();
    await change(it);
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, reason);
    expect(Object.values(await it.states())).toEqual(['waits', 'waits', 'waits']);
  });

  it('sends nothing with settings that changed just while the password was opened', async () => {
    const it = await sendJob();
    await it.approved();
    const find = it.mailboxes.findMailConnection.bind(it.mailboxes);
    // Found by the settings that were approved, and saved with others before it is opened.
    it.mailboxes.findMailConnection = async (...given) => {
      await it.mailboxes.replaceMailConnection({ ...mailbox, settings });
      return find(...given);
    };
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, 'mailbox-changed');
  });

  it('sends from the mailbox that was approved, when there is more than one', async () => {
    const it = await sendJob({ first: 1 });
    await it.mailboxes.addMailConnection({ ...mailbox, id: 'mailbox-0', settings });
    await it.approved();
    const used: unknown[] = [];
    const gateway = watching(it, (_personId, login) => used.push(login.settings));
    expect(await it.run({ parts: { gateway } })).toMatchObject({ outcome: 'done' });
    expect(used).toEqual([MAIL_SETTINGS]);
  });

  it('takes only what is approved now to the removal tool', async () => {
    for (const sendAllTheSame of [true, false]) {
      const it = await sendJob({ first: 2 });
      await it.approved({ sendAllTheSame });
      const options: unknown[] = [];
      const gateway = watching(it, (_personId, _login, given) => options.push(given));
      const approved = await it.waiting();
      await it.run({ parts: { gateway } });
      expect(options).toEqual([
        {
          approved,
          chosen: { brokers: 'all', workContacts: false },
          acceptFirstLetterWarning: true,
          sendAllTheSame,
          limit: 2,
        },
      ]);
    }
  });
});

describe('[review-approve] letters that the person set aside', () => {
  const setAsideFirst = async (it: SendJob, count = 1) => {
    const waiting = await it.waiting();
    const setAside = waiting.slice(0, count).map(shown);
    await it.approved({ setAside, letters: waiting.slice(count).map(shown) });
    return waiting;
  };

  it('are left out in the removal tool before anything goes', async () => {
    const it = await sendJob();
    const [first, ...others] = await setAsideFirst(it);
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toEqual(others);
    expect(await it.waiting()).toEqual([]);
    expect(await it.states()).toEqual({
      'Company 1': 'set-aside',
      'Company 2': 'went',
      'Company 3': 'went',
    });
    const methods = it.gateway.calls.map(({ method }) => method);
    expect(methods.indexOf('setAside')).toBeLessThan(methods.indexOf('sendQueued'));
    // [audit-trail] Who left out which request, and nothing of the letter.
    const { entries } = await it.audit.list(zoe);
    const skipped = entries.filter(({ action }) => action === 'letter-skipped');
    expect(skipped).toMatchObject([
      { accountId: owner.accountId, details: { request: first?.ref } },
    ]);
    expect(entries.filter(({ action }) => action === 'batch-approved')).toHaveLength(1);
  });

  it('are left out with the answer before the first letter, as the removal tool wants it', async () => {
    const it = await sendJob({ first: 2, answers: 1 });
    const [waits, first, other] = await it.waiting();
    if (waits === undefined || first === undefined || other === undefined) {
      throw new Error('No letters');
    }
    // Made up: upstream writes an answer only after something went, and then the first letter cannot be left
    // out. The job keeps to this order all the same.
    const answer = { ...waits, ref: first.ref, brokerName: first.brokerName };
    let left: readonly WaitingLetter[] = [first, answer, other];
    const record = await it.gateway.readRecord(zoe);
    it.gateway.readRecord = () => Promise.resolve({ ...record, waiting: left });
    const leftOut: (string | undefined)[] = [];
    it.gateway.setAside = (_personId, letter) => {
      const followUp = 'kind' in letter ? letter.followUp : undefined;
      leftOut.push(followUp);
      left = left.filter((each) => each.ref !== first.ref || each.followUp !== followUp);
      return Promise.resolve();
    };
    await it.readModel.rebuild(zoe);
    await it.approved({ letters: [shown(other)], setAside: [first, answer].map(shown) });
    await it.run();
    expect(leftOut).toEqual(['answer-wants_id', undefined]);
  });

  it('keep everything from going when one of them cannot be left out', async () => {
    const it = await sendJob();
    const waiting = await setAsideFirst(it, 2);
    const setAside: UpstreamGateway['setAside'] = (personId, letter, stop) => {
      if ('kind' in letter && letter.brokerName === 'Company 2') {
        return Promise.reject(new UpstreamError('refused', 'It does not take this'));
      }
      return it.gateway.setAside(personId, letter, stop);
    };
    const gateway = { ...bound(it.gateway), setAside };
    expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, 'not-set-aside');
    expect(await it.waiting()).toEqual(waiting.slice(1));
    // The one that is left out is said, so nobody looks for it in vain.
    expect(await it.states()).toEqual({
      'Company 1': 'set-aside',
      'Company 2': 'waits',
      'Company 3': 'waits',
    });
    const { entries } = await it.audit.list(zoe);
    expect(entries.filter(({ action }) => action === 'letter-skipped')).toHaveLength(1);
  });

  it('stay where they are for a place that this version does not know, and that is the reason', async () => {
    const it = await sendJob();
    const waiting = await setAsideFirst(it);
    const error = new UpstreamError('unknown-place', 'Another version knows it', 'JOB-09');
    const gateway = { ...bound(it.gateway), setAside: () => Promise.reject(error) };
    expect(await it.run({ parts: { gateway } })).toMatchObject({
      outcome: 'failed',
      failure: 'unknown-place',
    });
    await expectNothingWent(it, 'unknown-place');
    expect(await it.waiting()).toEqual(waiting);
    expect(it.logger.entries).toContainEqual(
      expect.objectContaining({
        fields: expect.objectContaining({
          failure: 'unknown-place',
          problemCode: 'JOB-09',
        }) as unknown,
      }),
    );
  });

  it('keep everything from going when the removal tool says yes and still has one', async () => {
    const it = await sendJob();
    await setAsideFirst(it);
    const gateway = { ...bound(it.gateway), setAside: () => Promise.resolve() };
    expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
    await expectNothingWent(it, 'not-set-aside');
  });

  it('count as left out when only the answer of the removal tool was lost, and nothing goes', async () => {
    const it = await sendJob();
    await setAsideFirst(it);
    const setAside: UpstreamGateway['setAside'] = async (...given) => {
      await it.gateway.setAside(...given);
      throw new UpstreamError('not-finished', 'Upstream did not answer');
    };
    await it.run({ parts: { gateway: { ...bound(it.gateway), setAside } } });
    await expectNothingWent(it, 'not-set-aside');
    expect(await it.states()).toMatchObject({ 'Company 1': 'set-aside' });
  });

  it('are looked at again: whatever else changed meanwhile keeps everything from going', async () => {
    const cases: readonly [string, (it: SendJob) => Promise<unknown>][] = [
      ['letters-differ', (it) => it.rewriteLetters()],
      ['no-consent', (it) => it.takeConsentBack()],
      ['mailbox-changed', (it) => it.mailboxes.removeMailConnection(zoe, MAILBOX_ID)],
      ['mailbox-changed', (it) => saveAnew(it)],
      ['not-allowed', (it) => it.giveAway()],
      ['not-allowed', (it) => it.disableOwner()],
    ];
    for (const [reason, change] of cases) {
      const it = await sendJob();
      await setAsideFirst(it);
      const setAside: UpstreamGateway['setAside'] = async (...given) => {
        await it.gateway.setAside(...given);
        await change(it);
      };
      const gateway = { ...bound(it.gateway), setAside };
      expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
      await expectNothingWent(it, reason);
    }
  });

  it('are not touched when the job lost its person', async () => {
    const it = await sendJob();
    const waiting = await setAsideFirst(it);
    const hold: JobHold = { ...HELD, confirm: () => Promise.resolve(false) };
    await it.run({ hold });
    await expectNothingWent(it, 'interrupted');
    expect(await it.waiting()).toEqual(waiting);
  });
});

describe('[review-approve] a reminder that somebody left out', () => {
  const LATE_MS = 40 * 24 * 3_600_000;

  /** Two companies did not answer in time, and a reminder to each waits. */
  async function twoReminders(): Promise<{
    it: SendJob;
    one: WaitingLetter;
    other: WaitingLetter;
  }> {
    const it = await sendJob({ first: 2 });
    await it.approved();
    await it.run();
    it.clock.advanceMs(LATE_MS);
    await written(it);
    const [one, other] = await it.waiting();
    if (one === undefined || other === undefined) throw new Error('Expected two reminders');
    it.gateway.delivered.length = 0;
    return { it, one, other };
  }
  /** As a `prepare` leaves it that ended right after the removal tool wrote them. */
  const written = async (it: SendJob): Promise<void> => {
    await it.gateway.prepare(zoe, EVERY_BROKER, NEVER_STOPS);
    await it.readModel.rebuild(zoe);
  };
  const texts = (it: SendJob) => it.gateway.delivered.map(({ letter }) => letter.ref);

  it('never goes, also when a job ended right after it was written again, and all others go', async () => {
    const { it, one, other } = await twoReminders();
    await it.approved({ letters: [shown(other)], setAside: [shown(one)] });
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(texts(it)).toEqual([other.ref]);

    await written(it);
    it.gateway.brokers = [
      ...it.gateway.brokers,
      { key: 'new', name: 'Company 3', email: 'privacy@company-3.example.org' },
    ];
    await written(it);
    expect((await it.waiting()).map(({ ref }) => ref)).toContain(one.ref);
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(companies(it.gateway.delivered.map(({ letter }) => letter))).toEqual([
      other.brokerName,
      'Company 3',
    ]);
    expect(await it.waiting()).toEqual([]);

    // It is no part of this approval, so neither the result nor the audit trail has it again.
    expect(await it.states()).toEqual({ 'Company 3': 'went' });
    const { entries } = await it.audit.list(zoe);
    expect(entries.filter(({ action }) => action === 'letter-skipped')).toHaveLength(1);
    expect(it.logger.entries).toContainEqual(
      expect.objectContaining({
        message: 'Reminders that must not go still waited, and were set aside',
        fields: { jobId: expect.any(String) as string, letters: 1 },
      }),
    );
  });

  /** The reminder to the first company waits although it was left out, and the other one is approved. */
  async function waitsAgain() {
    const all = await twoReminders();
    const { it, one, other } = all;
    it.requests.keepBack(zoe, [one.ref], it.clock.now());
    await it.approved({ letters: [shown(other)], setAside: [] });
    return all;
  }

  it('keeps everything from going while the removal tool does not set it aside', async () => {
    for (const setAside of [
      () => Promise.reject(new UpstreamError('refused', 'It does not take this')),
      () => Promise.resolve(),
    ]) {
      const { it } = await waitsAgain();
      const gateway = { ...bound(it.gateway), setAside };
      expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
      await expectNothingWentSince(it, 'not-set-aside');
    }
  });

  it('keeps everything from going when it waits again right before the first letter', async () => {
    const { it, one } = await waitsAgain();
    let reads = 0;
    const readRecord: UpstreamGateway['readRecord'] = async (...given) => {
      const record = await it.gateway.readRecord(...given);
      reads += 1;
      // The first read is that of the start, the second that after it was set aside.
      return reads <= 2 ? record : { ...record, waiting: [one, ...record.waiting] };
    };
    const gateway = { ...bound(it.gateway), readRecord };
    expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
    expect(reads).toBe(3);
    await expectNothingWentSince(it, 'letters-differ');
  });

  it('is left alone, and nothing goes, when somebody undid it after the approval', async () => {
    const { it, one, other } = await waitsAgain();
    const entry = {
      id: asAuditEntryId(it.ids.newId()),
      ...{ personId: zoe, accountId: owner.accountId, action: 'reminder-wanted-again' as const },
      details: { request: one.ref },
    };
    await it.requests.letReminderGo(zoe, one.ref, [other.ref], { entry, at: it.clock.now() });
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    await expectNothingWentSince(it, 'letters-differ');
    expect(await it.waiting()).toHaveLength(2);
  });

  it('keeps everything from going while nobody can tell what was left out', async () => {
    const { it } = await waitsAgain();
    const of = () => Promise.reject(new Error('The database does not answer'));
    expect(await it.run({ parts: { keptBackReminders: { of } } })).toMatchObject(NOTHING_SENT);
    await expectNothingWentSince(it, 'interrupted');
  });

  it('is every reminder once what is stored is damaged, also those that were approved before', async () => {
    const { it, one } = await waitsAgain();
    it.requests.damageKeptBack(zoe, one.ref);
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    await expectNothingWentSince(it, 'letters-differ');
    expect(it.logger.entries).toContainEqual({
      level: 'error',
      message: expect.stringContaining('which reminders of a person were set aside') as string,
      fields: {
        personId: zoe,
        problemCode: 'JOB-10',
        places: ['reminder_kept_back.request_ref'],
      },
    });
  });

  const expectNothingWentSince = async (it: SendJob, stopped: string): Promise<void> => {
    expect(it.gateway.delivered).toEqual([]);
    const { beganAt, ended } = await it.last();
    expect({ beganAt, ended }).toMatchObject({
      beganAt: undefined,
      ended: { stopped, mayHaveGone: 'none' },
    });
  };
});

describe('[replies] reminders after a look that failed', () => {
  const look = {
    ...{ jobId: asJobId('job-0'), startedAt: new Date(0), whyNot: undefined, gotToEnd: false },
    ...{ newReplies: 0, unclearMail: 0, hadMore: false },
  };
  const LATE_MS = 40 * 24 * 3_600_000;

  /** One company has not answered in time, so its reminder waits beside nothing else. */
  async function withReminder(): Promise<SendJob> {
    const it = await sendJob({ first: 2 });
    await it.approved();
    await it.run();
    it.clock.advanceMs(LATE_MS);
    await it.gateway.prepare(zoe, EVERY_BROKER, NEVER_STOPS);
    await it.readModel.rebuild(zoe);
    expect((await it.waiting()).map(({ kind }) => kind)).toEqual(['reminder', 'reminder']);
    return it;
  }

  it('do not go when the look failed after the approval, and go once the owner has looked', async () => {
    const it = await withReminder();
    const before = it.delivered().length;
    await it.approved();
    await it.looks.save(zoe, look);
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    expect((await it.last()).ended).toMatchObject({ stopped: 'look-failed' });
    expect(it.delivered()).toHaveLength(before);

    await it.looks.lookedMyself(zoe, look.jobId, it.clock.now());
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toHaveLength(before + 2);
  });

  it('do not go when the look fails while the job is at work', async () => {
    const it = await withReminder();
    const before = it.delivered().length;
    const [first, ...others] = (await it.waiting()).map(shown);
    if (first === undefined) throw new Error('No reminder');
    await it.approved({ setAside: [first], letters: others });
    const setAside: UpstreamGateway['setAside'] = async (...given) => {
      await it.gateway.setAside(...given);
      await it.looks.save(zoe, look);
    };
    const gateway = { ...bound(it.gateway), setAside };
    expect(await it.run({ parts: { gateway } })).toMatchObject(NOTHING_SENT);
    expect((await it.last()).ended).toMatchObject({ stopped: 'look-failed' });
    expect(it.delivered()).toHaveLength(before);
  });

  it('do not keep first letters from going', async () => {
    const it = await sendJob();
    await it.looks.save(zoe, look);
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toHaveLength(3);
  });
});

describe('[abuse-limits] the limit of a day', () => {
  // Midnight is at half past six in the evening in London.
  const daily = { letters: 2, timeZone: 'Asia/Kolkata' };

  it('holds first letters back, which then need another approval', async () => {
    const it = await sendJob({ first: 3 });
    const waiting = await it.waiting();
    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toEqual(waiting.slice(0, 2));
    // Nobody who reads the log takes the third one for sent.
    expect(it.logger.entries.at(-1)).toMatchObject({
      message: 'Sent only some of the approved letters',
      fields: { approved: 3, sent: 2 },
    });
    expect(await it.waiting()).toEqual(waiting.slice(2));
    expect(await it.states()).toMatchObject({ 'Company 3': 'waits' });

    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject(NOTHING_SENT);
    expect((await it.last()).ended).toMatchObject({ stopped: 'daily-limit', mayHaveGone: 'none' });
    expect((await it.last()).beganAt).toBeUndefined();
    expect(it.delivered()).toHaveLength(2);

    // It is noon in London.
    it.clock.advanceMs(6.5 * 60 * 60 * 1000 - 1);
    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject(NOTHING_SENT);
    it.clock.advanceMs(1);
    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toEqual(waiting);
  });

  it('never holds answers back, but for a second first letter above the limit', async () => {
    const it = await sendJob({ first: 2, answers: 2 });
    const [one, two, ...first] = await it.waiting();
    await it.approved();
    await it.run({ parts: { daily } });
    // The tool cannot send answers alone, so one first letter goes along.
    expect(it.delivered()).toEqual([one, two, first[0]]);
    expect((await it.last()).isOneMore).toBe(true);

    for (const ref of [one?.ref, two?.ref]) {
      if (ref !== undefined) it.gateway.receive(zoe, { ref, kind: 'wants_id' });
    }
    await it.gateway.readReplies(zoe, { settings: MAIL_SETTINGS } as never, HELD);
    await it.readModel.rebuild(zoe);
    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject(NOTHING_SENT);
    expect((await it.last()).ended?.stopped).toBe('daily-limit');
    expect(it.delivered()).toHaveLength(3);
  });

  it('gives no limit to the removal tool when only answers wait', async () => {
    const it = await sendJob({ first: 0, answers: 3 });
    const waiting = await it.waiting();
    await it.approved();
    expect(await it.run({ parts: { daily } })).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toEqual(waiting);
  });

  it('counts a send that was cut off with everything that it could have sent', async () => {
    const it = await sendJob({ first: 3 });
    await it.approved();
    const steps = new KillSteps(stepAt(await stepsOf(await sendJob({ first: 3 })), 'sendQueued'));
    await it.run({ parts: { daily }, steps });
    const tries = await it.sendings.listTries(zoe, new Date(0));
    expect(tries).toEqual([
      { beganAt: it.clock.now(), endedAt: undefined, count: 2, isOneMore: false },
    ]);
  });
});

describe('[review-approve] a change while letters go', () => {
  /** A tool that asks before each letter whether it may go on, and lets `change` happen after the first. */
  const oneByOne =
    (it: SendJob, change: () => Promise<unknown>): UpstreamGateway['sendQueued'] =>
    async (personId, login, options, hold) => {
      const sent: SendResult['sent'][number][] = [];
      const nothing = { bounced: [], doubtfulBounces: [], refused: [], heldForConsent: 0 };
      for (const { ref } of options.approved) {
        if (!(await hold.confirm())) {
          return { ...nothing, sent, stopped: 'interrupted', mayHaveGone: 'none' };
        }
        const approved = await it.waiting();
        const one = await it.gateway.sendQueued(
          personId,
          login,
          { ...options, approved, limit: 1 },
          HELD,
        );
        expect(one.sent).toEqual([{ ref }]);
        sent.push(...one.sent);
        if (sent.length === 1) await change();
      }
      return { ...nothing, sent, mayHaveGone: 'none' };
    };

  const changes: readonly [string, string, (it: SendJob) => Promise<unknown>][] = [
    ['taking the agreement back', 'no-consent', (it) => it.takeConsentBack()],
    ['new details with a new agreement', 'details-changed', (it) => it.changeDetails(true)],
    ['a new agreement', 'consent-changed', (it) => it.agreeAgain()],
    [
      'going back to fewer companies',
      'not-chosen',
      (it) => it.choose({ startingSet: 'people-search' }),
    ],
    [
      'removing the mailbox',
      'mailbox-changed',
      (it) => it.mailboxes.removeMailConnection(zoe, MAILBOX_ID),
    ],
    ['a new password that is not tested yet', 'mailbox-changed', (it) => saveAnew(it)],
    ['giving the person away', 'not-allowed', (it) => it.giveAway()],
    ['disabling the account that approved', 'not-allowed', (it) => it.disableOwner()],
    ['another letter', 'letters-differ', (it) => it.rewriteLetters()],
  ];
  it.each(changes)('%s ends the send', async (_what, reason, change) => {
    const it = await sendJob();
    await it.approved();
    const gateway = { ...bound(it.gateway), sendQueued: oneByOne(it, () => change(it)) };
    const result = await it.run({ parts: { gateway } });
    expect(result).toMatchObject({ outcome: 'failed', failure: 'sending-stopped' });
    expect(companies(it.delivered())).toEqual(['Company 1']);
    expect((await it.last()).ended).toMatchObject({ stopped: reason, mayHaveGone: 'none' });
    expect(await it.states()).toEqual({
      'Company 1': 'went',
      'Company 2': 'waits',
      'Company 3': 'waits',
    });
  });

  it('ends the send when the person takes back the choice for work contacts', async () => {
    const it = await sendJob();
    await it.choose({ workContacts: true });
    await it.approved();
    const change = () => it.choose({ workContacts: false });
    const gateway = { ...bound(it.gateway), sendQueued: oneByOne(it, change) };
    expect(await it.run({ parts: { gateway } })).toMatchObject({ failure: 'sending-stopped' });
    expect(it.delivered()).toHaveLength(1);
    expect((await it.last()).ended).toMatchObject({ stopped: 'not-chosen', mayHaveGone: 'none' });
  });

  it('lets no other letter go when the job has lost its person', async () => {
    const it = await sendJob();
    await it.approved();
    let hasPerson = true;
    const hold: JobHold = { ...HELD, confirm: () => Promise.resolve(hasPerson) };
    const reads = () => it.gateway.calls.filter(({ method }) => method === 'readRecord').length;
    let [before, after] = [0, 0];
    const loses = (): Promise<void> => {
      hasPerson = false;
      before = reads();
      return Promise.resolve();
    };
    const sendQueued: UpstreamGateway['sendQueued'] = async (...given) => {
      const result = await oneByOne(it, loses)(...given);
      after = reads();
      return result;
    };
    const gateway = { ...bound(it.gateway), sendQueued };
    await it.run({ hold, parts: { gateway } });
    expect(it.delivered()).toHaveLength(1);
    // Nor does it look into a folder that somebody else may work in by now.
    expect(before).toBeGreaterThan(0);
    expect(after).toBe(before);
    expect((await it.last()).ended).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
  });

  it('lets no other letter go when the job loses its person while the app looks', async () => {
    const it = await sendJob();
    await it.approved();
    const parts = it.parts();
    let [hasPerson, isSending] = [true, false];
    const hold: JobHold = { ...HELD, confirm: () => Promise.resolve(hasPerson) };
    // Another process takes the job over during the look before the second letter.
    const people = {
      find: (...given: Parameters<typeof it.people.find>) => {
        if (isSending) hasPerson = false;
        return parts.people.find(...given);
      },
    };
    const begins = (): Promise<void> => {
      isSending = true;
      return Promise.resolve();
    };
    const gateway = { ...bound(it.gateway), sendQueued: oneByOne(it, begins) };
    await it.run({ hold, parts: { gateway, people } });
    expect(it.delivered()).toHaveLength(1);
    expect((await it.last()).ended).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
  });

  it('lets no other letter go when the time of the job runs out, and leaves nothing in doubt', async () => {
    for (const [passed, count] of [
      [NO_CALL_AFTER_MS - 1, 3],
      [NO_CALL_AFTER_MS, 1],
    ] as const) {
      const it = await sendJob();
      await it.approved();
      const passes = (): Promise<void> => {
        it.clock.advanceMs(passed);
        return Promise.resolve();
      };
      const gateway = { ...bound(it.gateway), sendQueued: oneByOne(it, passes) };
      await it.run({ parts: { gateway } });
      expect(it.delivered()).toHaveLength(count);
      const { ended } = await it.last();
      expect([ended?.stopped, ended?.mayHaveGone]).toEqual([
        count === 3 ? undefined : 'time-limit',
        'none',
      ]);
      expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
      // The rest goes only with another approval.
      if (count === 3) continue;
      expect(await it.waiting()).toHaveLength(2);
      await it.approved();
      expect(await it.run()).toMatchObject({ outcome: 'done' });
      expect(it.delivered()).toHaveLength(3);
    }
  });

  it('gives the removal tool the signal with which the job is told to stop', async () => {
    const it = await sendJob();
    await it.approved();
    const stop = new AbortController().signal;
    const signals: unknown[] = [];
    const gateway = watching(it, (_personId, _login, _options, hold) => signals.push(hold.stop));
    await it.run({ hold: { ...HELD, stop }, parts: { gateway } });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBe(stop);
  });

  it('hides no refused password, which needs a new connection', async () => {
    const it = await sendJob();
    await it.approved();
    const refuses: UpstreamGateway['sendQueued'] = async (_personId, _login, _options, hold) => {
      await it.giveAway();
      expect(await hold.confirm()).toBe(false);
      const none = { sent: [], bounced: [], refused: [], waitingToRetry: [] };
      const nor = { doubtfulBounces: [], heldForConsent: 0 };
      return { ...none, ...nor, mayHaveGone: 'none', stopped: 'wrong-password' };
    };
    const gateway = { ...bound(it.gateway), sendQueued: refuses };
    expect(await it.run({ parts: { gateway } })).toMatchObject({ stopped: 'wrong-password' });
  });

  it('goes on when nothing changed', async () => {
    const it = await sendJob();
    await it.approved();
    const gateway = {
      ...bound(it.gateway),
      sendQueued: oneByOne(it, () => it.choose({ workContacts: true })),
    };
    expect(await it.run({ parts: { gateway } })).toMatchObject({ outcome: 'done' });
    expect(it.delivered()).toHaveLength(3);
  });

  it('ends the send when nobody can tell, because the database fails', async () => {
    const it = await sendJob();
    await it.approved();
    const parts = it.parts();
    let isBroken = false;
    const people = {
      find: (...given: Parameters<typeof it.people.find>) =>
        isBroken ? Promise.reject(new Error('No database')) : parts.people.find(...given),
    };
    const breaks = (): Promise<void> => {
      isBroken = true;
      return Promise.resolve();
    };
    const gateway = { ...bound(it.gateway), sendQueued: oneByOne(it, breaks) };
    await it.run({ parts: { gateway, people } });
    expect(it.delivered()).toHaveLength(1);
    expect((await it.last()).ended).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
  });
});

describe('[failure-contract] a send that does not get to its end', () => {
  it('is not tried again by itself, and the person is asked about the letters', async () => {
    for (const cutOff of ['one', 'any'] as const) {
      const it = await sendJob();
      it.gateway.cutOff = cutOff;
      await it.approved();
      const result = await it.run();
      expect(result).toMatchObject({ outcome: 'failed', failure: 'sending-stopped' });
      expect(await it.jobs.claimNext({ mark: 'm', startedAt: new Date(0), except: [] })).toBe(
        undefined,
      );
      const inDoubt = await it.sendings.listInDoubt(zoe);
      expect(companies(inDoubt)).toEqual(
        cutOff === 'one' ? ['Company 1'] : ['Company 1', 'Company 2', 'Company 3'],
      );
      const again = await it.service.approve(owner, zoe, await it.page());
      expect(again).toEqual({ ok: false, reason: 'open-question' });
    }
  });

  it('says that the mail server refused the password, and nothing went', async () => {
    const it = await sendJob();
    it.gateway.mailProblem = 'wrong-password';
    await it.approved();
    const result = await it.run();
    expect(result).toMatchObject({ outcome: 'failed', stopped: 'wrong-password' });
    // `AfterJobs` puts the word there.
    expect(result?.failure).toBeUndefined();
    expect((await it.last()).ended).toMatchObject({ stopped: 'wrong-password' });
    expect(Object.values(await it.states())).toEqual(['waits', 'waits', 'waits']);
    // Once the password is right, the same letters can be approved again.
    it.gateway.mailProblem = undefined;
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
  });

  it('keeps what came of each letter when the mailbox was full in the middle', async () => {
    const it = await sendJob();
    const [one, two, three] = await it.waiting();
    if (one === undefined || two === undefined || three === undefined)
      throw new Error('No letters');
    await it.approved();
    const sendQueued = (): Promise<SendResult> =>
      Promise.resolve({
        sent: [{ ref: one.ref }],
        bounced: [],
        doubtfulBounces: [],
        refused: [{ ref: two.ref }],
        heldForConsent: 0,
        stopped: 'sending-limit',
        mayHaveGone: 'none',
        stoppedAt: { ref: three.ref },
      });
    const result = await it.run({ parts: { gateway: { ...bound(it.gateway), sendQueued } } });
    expect(result).toMatchObject({ failure: 'sending-stopped', stopped: 'sending-limit' });
    expect(await it.states()).toEqual({
      'Company 1': 'went',
      'Company 2': 'refused',
      'Company 3': 'waits',
    });
    expect((await it.last()).ended).toMatchObject({ stoppedAt: { ref: three.ref } });
  });

  it('sends nothing when the app cannot note first that letters may be on their way', async () => {
    const it = await sendJob();
    await it.approved();
    const sendings = differing(it.parts().sendings, {
      begin: async (...given) => {
        await it.sendings.begin(...given);
        throw new Error('The answer was lost');
      },
    });
    expect(await it.run({ parts: { sendings } })).toMatchObject(NOTHING_SENT);
    expect(it.delivered()).toEqual([]);
    // It is certain that nothing went, so nobody has to be asked.
    expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
    expect((await it.last()).ended).toMatchObject({ stopped: 'interrupted', mayHaveGone: 'none' });
  });

  it('touches nothing of an approval that somebody else has begun', async () => {
    // Whether it says so in the first look, or only when it is to begin.
    for (const isSeen of [true, false]) {
      const it = await sendJob();
      await it.approved();
      let ends = 0;
      const sendings = differing(it.parts().sendings, {
        findByJob: async (...given) => {
          const found = await it.sendings.findByJob(...given);
          return found && isSeen ? { ...found, beganAt: it.clock.now() } : found;
        },
        begin: () => Promise.resolve(false),
        end: () => {
          ends += 1;
          return Promise.resolve(true);
        },
      });
      expect(await it.run({ parts: { sendings } })).toMatchObject(NOTHING_SENT);
      expect(it.delivered()).toEqual([]);
      expect(ends).toBe(0);
    }
  });

  it('sends nothing when what was approved cannot be read', async () => {
    const it = await sendJob();
    it.sendings.damage(await it.approved());
    expect(await it.run()).toMatchObject(NOTHING_SENT);
    expect(it.delivered()).toEqual([]);
  });

  it('knows from the error whether a letter can have gone', async () => {
    const known = new UpstreamError('no-sandbox', 'It cannot start');
    const cases = [
      { error: known, failure: 'system', stopped: 'interrupted', inDoubt: 0 },
      {
        error: new UpstreamError('disk', 'No room'),
        failure: 'system',
        stopped: 'disk-full',
        inDoubt: 0,
      },
      {
        error: new UpstreamError('busy', 'Another one'),
        failure: 'nothing-sent',
        stopped: 'busy',
        inDoubt: 0,
      },
      {
        error: new UpstreamError('unknown-place', 'Another version knows it', 'JOB-09'),
        failure: 'unknown-place',
        stopped: 'unknown-place',
        inDoubt: 0,
      },
      {
        error: new UpstreamError('unknown-law', 'Another version knows it', 'JOB-09'),
        failure: 'unknown-law',
        stopped: 'unknown-law',
        inDoubt: 0,
      },
      // A mistake in the app. Nobody can say what it did before.
      { error: new TypeError('x'), failure: 'sending-stopped', stopped: 'interrupted', inDoubt: 3 },
    ];
    for (const { error, failure, stopped, inDoubt } of cases) {
      const it = await sendJob();
      await it.approved();
      const gateway = { ...bound(it.gateway), sendQueued: () => Promise.reject(error) };
      expect(await it.run({ parts: { gateway } })).toMatchObject({ outcome: 'failed', failure });
      expect((await it.last()).ended).toMatchObject({
        stopped,
        mayHaveGone: inDoubt === 0 ? 'none' : 'any',
      });
      expect(await it.sendings.listInDoubt(zoe)).toHaveLength(inDoubt);
    }
  });

  it('saves the same thing once, however often it is saved', async () => {
    const it = await sendJob();
    await it.approved({
      setAside: (await it.waiting()).slice(0, 1).map(shown),
      letters: (await it.waiting()).slice(1).map(shown),
    });
    const result = await it.run();
    const [entries, sent] = [
      (await it.audit.list(zoe)).entries.length,
      (await it.requests.load(zoe))?.sent.length,
    ];
    await result?.saveFirst?.();
    await result?.saveFirst?.();
    expect((await it.audit.list(zoe)).entries).toHaveLength(entries);
    expect((await it.requests.load(zoe))?.sent).toHaveLength(sent ?? -1);
  });

  it('writes no name, address or password of anybody to the log', async () => {
    const it = await sendJob();
    await it.approved({
      setAside: (await it.waiting()).slice(0, 1).map(shown),
      letters: (await it.waiting()).slice(1).map(shown),
    });
    it.gateway.refusesAddress = (to) => to.includes('company-2');
    await it.run();
    for (const personal of ['example.org', 'Company', 'Zoë', PASSWORD, 'sealed', 'delete']) {
      expect(it.logger.contains(personal)).toBe(false);
    }
    expect(it.logger.entries.length).toBeGreaterThan(0);
  });
});

describe('[failure-contract] an app that is killed while it sends', () => {
  /**
   * At each step: what the mail server got is never said to wait, and no more of those in doubt went than the
   * page says can have gone. Once the person has answered truthfully, in one list, the rest goes with a new
   * approval, and in the end each company has exactly one letter. The same when they cannot tell of any, and then
   * choose in the second list what counts, as it was.
   */
  it.each([
    ['', { first: 2, answers: 1 }, 50, 2],
    [', on a day with room for one first letter', { first: 3, answers: 1 }, 1, 3],
  ])('never lets a letter go twice, wherever that is%s', async (_day, letters, room, approved) => {
    const count = (await stepsOf(await sendJob(letters))).length;
    expect(count).toBeGreaterThan(40);
    const results = new Set<string>();
    const atMost = new Set<number>();
    const unsureAtMost = new Set<number>();
    const parts = { daily: { letters: room, timeZone: 'Etc/UTC' } };
    for (let killAt = 0; killAt < count; killAt += 1) {
      const it = await sendJob(letters);
      const waiting = await it.waiting();
      const setAside = waiting.slice(1, 2);
      const toSend = waiting.filter((each) => !setAside.includes(each));
      await it.approved({ setAside: setAside.map(shown), letters: toSend.map(shown) });
      const steps = new KillSteps(killAt);
      expect(await it.run({ steps, parts })).toBeUndefined();

      // Nobody has looked at the folder yet. What is known to have gone is among these too.
      const isGoneNow = (each: { readonly fingerprint: string }): boolean =>
        it.delivered().some((letter) => fingerprintOf(letter, testHash) === each.fingerprint);
      const isOpen = ({ state }: { readonly state: string }): boolean => state === 'open';
      const compareMost = async (): Promise<void> => {
        const now = await it.last();
        const most = mostThatWent(now) ?? -1;
        expect(most).toBeGreaterThanOrEqual(now.letters.filter(isOpen).filter(isGoneNow).length);
        atMost.add(most);
      };
      await compareMost();

      // The app is back. It starts nothing by itself, and an admin has looked at the folder.
      expect(await it.jobs.claimNext({ mark: 'm', startedAt: new Date(0), except: [] })).toBe(
        undefined,
      );
      await it.readModel.rebuild(zoe);
      const gone = it.delivered().map((each) => fingerprintOf(each, testHash));
      const last = await it.last();
      const inDoubt = await it.sendings.listInDoubt(zoe);
      await compareMost();
      results.add(`${String(gone.length)} went, ${String(inDoubt.length)} in doubt`);
      for (const each of last.letters) {
        const isGone = gone.includes(each.fingerprint);
        if (isGone) expect([steps.taken.at(-1), each.state]).not.toContain('waits');
        else expect([steps.taken.at(-1), each.state]).not.toContain('went');
      }
      const page = await it.page();
      if (inDoubt.length > 0) {
        const early = await it.service.approve(owner, zoe, page);
        expect(early).toEqual({ ok: false, reason: 'open-question' });
        const [went, didNotGo] = [
          inDoubt.filter(isGoneNow),
          inDoubt.filter((each) => !isGoneNow(each)),
        ];
        const answer = async (about: SaidOfEach): Promise<void> => {
          const said = { sendId: last.id, about };
          expect(await it.service.answerList(owner, zoe, said)).toEqual({ ok: true });
        };
        if (killAt % 2 === 0) {
          await answer({ went, 'did-not-go': didNotGo, 'cannot-tell': [] });
        } else {
          await answer({ went: [], 'did-not-go': [], 'cannot-tell': inDoubt });
          expect(await it.service.approve(owner, zoe, await it.page())).toEqual(early);
          const now = await it.last();
          const most = mostThatWent(now, 'cannot-tell') ?? -1;
          expect(most).toBeGreaterThanOrEqual(went.length);
          unsureAtMost.add(most);
          await answer({ 'send-again': didNotGo, 'count-as-sent': went });
        }
      }
      const left = await it.waiting();
      const leftOut = left.filter(({ ref }) => setAside.some((each) => each.ref === ref));
      const rest = left.filter((each) => !leftOut.includes(each));
      if (rest.length > 0 && (await it.sendings.listInDoubt(zoe)).length === 0) {
        await it.approved({ setAside: leftOut.map(shown), letters: rest.map(shown) });
        expect(await it.run()).toMatchObject({ outcome: 'done' });
      }
      const all = it.delivered().map(({ ref }) => ref);
      expect(new Set(all).size).toBe(all.length);
      expect(all.sort()).toEqual(toSend.map(({ ref }) => ref).sort());
    }
    // All of these really came up.
    expect(results).toContain('0 went, 0 in doubt');
    expect(results).toContain(`0 went, ${String(approved)} in doubt`);
    expect([...results].some((each) => each.startsWith('2 went'))).toBe(true);
    // The answer and one first letter.
    expect(Math.max(...atMost)).toBe(2);
    expect(Math.max(...unsureAtMost)).toBe(2);
  });
});

type Stored = ReturnType<SendJob['parts']>['sendings'];
const differing = (sendings: Stored, more: Partial<Stored>): Stored => ({
  findByJob: (...given) => sendings.findByJob(...given),
  begin: (...given) => sendings.begin(...given),
  end: (...given) => sendings.end(...given),
  listInDoubt: (...given) => sendings.listInDoubt(...given),
  listTries: (...given) => sendings.listTries(...given),
  ...more,
});

/** The methods of the fake, for one that differs in some of them. */
function bound(
  gateway: SendJob['gateway'],
): Pick<UpstreamGateway, 'readRecord' | 'setAside' | 'sendQueued' | 'markSent'> {
  return {
    readRecord: (...given) => gateway.readRecord(...given),
    setAside: (...given) => gateway.setAside(...given),
    sendQueued: (...given) => gateway.sendQueued(...given),
    markSent: (...given) => gateway.markSent(...given),
  };
}

function watching(
  it: SendJob,
  look: (...given: Parameters<UpstreamGateway['sendQueued']>) => unknown,
): ReturnType<typeof bound> {
  return {
    ...bound(it.gateway),
    sendQueued: (...given) => {
      look(...given);
      return it.gateway.sendQueued(...given);
    },
  };
}

/** Every step of a send with a letter that is set aside, from start to end. */
async function stepsOf(it: SendJob): Promise<readonly string[]> {
  const waiting = await it.waiting();
  await it.approved({
    setAside: waiting.slice(1, 2).map(shown),
    letters: waiting.filter((_, index) => index !== 1).map(shown),
  });
  const steps = new KillSteps();
  expect(await it.run({ steps })).toMatchObject({ outcome: 'done' });
  return steps.taken;
}

const stepAt = (steps: readonly string[], method: string): number => {
  const index = steps.indexOf(`before gateway.${method}`);
  if (index < 0) throw new Error('There is no such step');
  return index;
};
