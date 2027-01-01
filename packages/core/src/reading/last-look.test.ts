import {
  FakeAccessRepository,
  FakeClock,
  FakeCredentialRepository,
  FakeJobRepository,
  FakeMailboxLookRepository,
  sendingWorld,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService } from '../access/authorise.js';
import { asAccountId, asJobId, asPersonId } from '../ids.js';
import type { WaitingLetter } from '../ports/upstream.js';
import { mustRemindersWait, saysNoAnswerCame } from './last-look.js';
import { MailboxLooks } from './mailbox-looks.js';
import { RemindersWait } from './reminders-wait.js';

const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const nobody = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000003');
const NOW = new Date('2026-12-31T12:00:00Z');
const user = (id: string) => ({ accountId: asAccountId(id), role: 'user' }) as const;
const [olive, manager, viewer, stranger] = [user('o'), user('m'), user('v'), user('s')];
const LOOK = {
  ...{ jobId: asJobId('job-1'), startedAt: NOW, whyNot: undefined },
  ...{ newReplies: 0, unclearMail: 0, hadMore: false },
};

describe('[replies] whether reminders wait', () => {
  it.each([
    ['nobody has looked yet', undefined, false],
    ['the last look got to its end', { gotToEnd: true, lookedMyselfAt: undefined }, false],
    ['the last look failed', { gotToEnd: false, lookedMyselfAt: undefined }, true],
    ['the owner looked themselves since', { gotToEnd: false, lookedMyselfAt: NOW }, false],
  ])('when %s', (_when, look, waits) => {
    expect(mustRemindersWait(look)).toBe(waits);
  });

  it('is about the letters that say that no answer came', () => {
    const kinds = {
      ...{ request: false, correction: false, 'identity-answer': false, clarification: false },
      ...{ reminder: true, 'final-notice': true, other: false },
    };
    for (const [kind, says] of Object.entries(kinds)) {
      expect([kind, saysNoAnswerCame({ kind: kind as WaitingLetter['kind'] })]).toEqual([
        kind,
        says,
      ]);
    }
  });

  it('is no for somebody without a mailbox', async () => {
    const [looks, mailboxes] = [new FakeMailboxLookRepository(), new FakeCredentialRepository()];
    const remindersWait = new RemindersWait({ looks, mailboxes });
    await looks.save(ann, { ...LOOK, gotToEnd: false });
    expect(await remindersWait.of(ann)).toBe(false);
    await mailboxes.addMailConnection({
      ...{ id: sendingWorld.MAILBOX_ID, personId: ann, kind: 'smtp', preset: undefined },
      ...{ settings: sendingWorld.MAIL_SETTINGS, lastTest: undefined, sealedSecret: undefined },
    });
    // Also while its password is missing: the removal tool may still have a reminder.
    expect(await remindersWait.of(ann)).toBe(true);
    await looks.save(ann, { ...LOOK, gotToEnd: true });
    expect(await remindersWait.of(ann)).toBe(false);
  });
});

describe('[isolation-rule-2] "I looked myself, there is no answer"', () => {
  async function world() {
    const repository = new FakeMailboxLookRepository([ann]);
    const access = new FakeAccessRepository()
      .addPerson(ann, olive.accountId)
      .grant(ann, viewer.accountId, 'view')
      .grant(ann, manager.accountId, 'manage');
    await repository.save(ann, { ...LOOK, gotToEnd: false });
    const jobs = new FakeJobRepository();
    const looks = new MailboxLooks({
      ...{ repository, jobs, access: new AccessService(access), clock: new FakeClock(NOW) },
    });
    return { jobs, looks, repository };
  }
  const SEEN = LOOK.jobId;
  const ANOTHER = { ok: false, reason: 'another-look' };

  it('ends the waiting when the owner says it, also twice', async () => {
    const { looks, repository } = await world();
    expect(await looks.lookedMyself(olive, ann, SEEN)).toEqual({ ok: true });
    expect(await repository.find(ann)).toMatchObject({ gotToEnd: false, lookedMyselfAt: NOW });
    expect(await looks.lookedMyself(olive, ann, SEEN)).toEqual({ ok: true });
  });

  it('does not count, and says so, when another look has begun since', async () => {
    const { looks, repository } = await world();
    const jobId = asJobId('another-look');
    for (const gotToEnd of [false, true]) {
      await repository.save(ann, { ...LOOK, jobId, gotToEnd });
      expect(await looks.lookedMyself(olive, ann, SEEN)).toEqual(ANOTHER);
      expect(await repository.find(ann)).toMatchObject({ lookedMyselfAt: undefined });
    }
  });

  it('does not count for a look that is still on, because that one can fail later', async () => {
    const { jobs, looks, repository } = await world();
    await jobs.add({
      ...{ id: SEEN, personId: ann, kind: 'read_replies', arguments: {} },
      ...{ requestedBy: olive.accountId, createdAt: NOW },
    });
    await jobs.claimNext({ mark: 'mark', startedAt: NOW, except: [] });
    expect(await looks.lookedMyself(olive, ann, SEEN)).toEqual(ANOTHER);
    expect(await repository.find(ann)).toMatchObject({ lookedMyselfAt: undefined });

    const end = { state: 'failed', failure: 'cut-off', exitCode: undefined } as const;
    await jobs.finish({ id: SEEN, mark: 'mark' }, { ...end, finishedAt: NOW });
    expect(await looks.lookedMyself(olive, ann, SEEN)).toEqual({ ok: true });
  });

  it('changes nothing when anybody else says it', async () => {
    const { looks, repository } = await world();
    for (const [who, person, reason] of [
      [manager, ann, 'only-the-owner'],
      [viewer, ann, 'insufficient_right'],
      [stranger, ann, 'no_access'],
      [{ ...stranger, role: 'admin' }, ann, 'no_access'],
      [olive, nobody, 'no_such_person'],
    ] as const) {
      expect(await looks.lookedMyself(who, person, SEEN)).toEqual({ ok: false, reason });
    }
    expect(await repository.find(ann)).toMatchObject({ lookedMyselfAt: undefined });
  });
});
