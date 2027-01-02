import { sendingWorld, testHash } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId, asRequestRef } from '../ids.js';
import { storeMailTest } from '../mailbox/mail-test-result.js';

const {
  BY_HAND,
  FIRST,
  MAIL_SETTINGS,
  NOW,
  REMINDER,
  SECOND,
  helper,
  letter,
  owner,
  shown,
  stranger,
  world,
  zoe,
} = sendingWorld;

describe('[review-approve] approving what is on the page', () => {
  it('stands for exactly what was shown, for these details and this agreement', async () => {
    const { service, sendings, page, person, jobs, audit } = await world();
    const seen = await page({
      letters: [FIRST, REMINDER].map(shown),
      setAside: [shown(SECOND)],
      sendAllTheSame: true,
    });
    const answer = await service.approve(owner, zoe, seen);
    expect(answer).toMatchObject({ ok: true });

    const stored = await sendings.findLast(zoe);
    expect(stored).toMatchObject({
      listVersion: seen.listVersion,
      profileVersion: (await person()).profileVersion,
      mailbox: seen.mailbox,
      sendAllTheSame: true,
      approvedBy: owner.accountId,
      approvedAt: NOW,
    });
    expect(stored?.letters.map(({ ref, part, fingerprint }) => [ref, part, fingerprint])).toEqual([
      [FIRST.ref, 'send', shown(FIRST).fingerprint],
      [SECOND.ref, 'set-aside', shown(SECOND).fingerprint],
      [REMINDER.ref, 'send', shown(REMINDER).fingerprint],
      [BY_HAND.ref, 'by-hand', shown(BY_HAND).fingerprint],
    ]);
    const jobId = stored?.jobId;
    if (jobId === undefined) throw new Error('Expected a job');
    expect(await jobs.find(zoe, jobId)).toMatchObject({
      kind: 'send_approved',
      arguments: { approved: stored?.fingerprint },
      requestedBy: owner.accountId,
    });
    const { entries } = await audit.list(zoe);
    expect(entries).toMatchObject([
      { action: 'batch-approved', details: { letters: 2 }, accountId: owner.accountId },
    ]);
    // Nothing of a letter, and no company.
    expect(JSON.stringify(entries)).not.toMatch(/Broker|example|req-/);
  });

  it('is not about a reminder that is kept back, which nobody gets to see', async () => {
    const { requests, sendings, service, page } = await world();
    const before = await page();
    requests.keepBack(zoe, [REMINDER.ref], NOW);
    const seen = await page();
    expect(seen.letters).toEqual([FIRST, SECOND].map(shown));
    expect(seen.listVersion).toBe(before.listVersion);
    // A page from before, or one that is made up.
    expect(await service.approve(owner, zoe, before)).toMatchObject({ reason: 'look-again' });
    expect(await service.approve(owner, zoe, seen)).toMatchObject({ ok: true });
    const names = (await sendings.findLast(zoe))?.letters.map(({ ref }) => ref);
    expect(names).toEqual([FIRST, SECOND, BY_HAND].map(({ ref }) => ref));
  });

  it('starts one send when somebody presses twice, and says which one it is', async () => {
    const { service, page } = await world();
    const seen = await page();
    const [first, second] = await Promise.all([
      service.approve(owner, zoe, seen),
      service.approve(owner, zoe, seen),
    ]);
    if (!first.ok) throw new Error('Expected a send');
    expect(second).toEqual({ ok: false, reason: 'on-their-way', sendId: first.sendId });
  });

  it.each([
    ['one letter is left out without a word', { letters: [FIRST, SECOND].map(shown) }],
    ['one is there twice', { letters: [FIRST, FIRST, REMINDER].map(shown) }],
    [
      'one is to go and is set aside',
      { letters: [FIRST, SECOND, REMINDER].map(shown), setAside: [shown(FIRST)] },
    ],
    [
      'one said something else',
      { letters: [FIRST, SECOND, { ...REMINDER, text: 'Something else' }].map(shown) },
    ],
    [
      'one was for another address',
      { letters: [{ ...FIRST, to: 'other@example.org' }, SECOND, REMINDER].map(shown) },
    ],
    ['one is only for sending by hand', { letters: [FIRST, SECOND, REMINDER, BY_HAND].map(shown) }],
    [
      'one is not there',
      { letters: [FIRST, SECOND, { ...REMINDER, ref: asRequestRef('req-00000008') }].map(shown) },
    ],
    ['it was another list', { listVersion: 'list-0' }],
    ['they were other details', { profileVersion: 7 }],
    ['it was another agreement', { consent: testHash.sha256('other') }],
    ['the page says nothing about the agreement', { consent: '' }],
    ['it was another mailbox', { mailbox: testHash.sha256('other') }],
  ])('does not count when %s', async (_name, more) => {
    const { service, sendings, page } = await world();
    expect(await service.approve(owner, zoe, await page(more))).toEqual({
      ok: false,
      reason: 'look-again',
    });
    expect(await sendings.findLast(zoe)).toBeUndefined();
  });

  it('does not count when the person agreed again while the page was open', async () => {
    const { service, people, sendings, page, person } = await world();
    const seen = await page();
    const { consent } = await person();
    if (consent === undefined) throw new Error('Expected a consent');
    // The same words for the same details, a minute later.
    const find = people.find.bind(people);
    people.find = async (id) => {
      const found = await find(id);
      const again = { ...consent, givenAt: new Date(NOW.getTime() + 60_000) };
      return found && { ...found, consent: again };
    };
    expect(await service.approve(owner, zoe, seen)).toEqual({ ok: false, reason: 'look-again' });
    expect(await sendings.findLast(zoe)).toBeUndefined();
    expect(await service.approve(owner, zoe, await page())).toMatchObject({ ok: true });
  });

  it('does not count when another mailbox is connected by then, or none', async () => {
    const { service, mailboxes, sendings, page } = await world();
    const seen = await page();
    const [stored] = await mailboxes.listMailConnections(zoe);
    if (stored === undefined) throw new Error('Expected a mailbox');
    const press = (): Promise<unknown> => service.approve(owner, zoe, seen);
    const lookAgain = { ok: false, reason: 'look-again' };
    const sending = { host: 'other.example.org', port: 465, security: 'ssl' };
    await mailboxes.replaceMailConnection({ ...stored, settings: { ...MAIL_SETTINGS, sending } });
    expect(await press()).toEqual(lookAgain);
    await mailboxes.removeMailConnection(zoe, stored.id);
    expect(await press()).toEqual(lookAgain);
    expect(await sendings.findLast(zoe)).toBeUndefined();
    // The password typed in again is no other mailbox.
    await mailboxes.addMailConnection({ ...stored, sealedSecret: 'sealed again' });
    expect(await press()).toMatchObject({ ok: true });
  });

  it('does not count while the mailbox has not passed its test, and says so', async () => {
    const { service, mailboxes, sendings, page } = await world();
    const seen = await page();
    const [stored] = await mailboxes.listMailConnections(zoe);
    if (stored === undefined) throw new Error('Expected a mailbox');
    const failed = { state: 'failed', about: 'sending', problem: 'wrong-password' } as const;
    const tests = [
      undefined,
      storeMailTest({ state: 'never', refused: 0 }, NOW),
      storeMailTest({ ...failed, refused: 1 }, NOW),
      storeMailTest({ ...failed, refused: 2 }, NOW),
    ];
    for (const lastTest of tests) {
      await mailboxes.replaceMailConnection({ ...stored, lastTest });
      expect(await service.approve(owner, zoe, seen)).toEqual({
        ok: false,
        reason: 'mailbox-not-ready',
      });
    }
    await mailboxes.replaceMailConnection({ ...stored, sealedSecret: undefined });
    expect(await service.approve(owner, zoe, seen)).toMatchObject({ reason: 'mailbox-not-ready' });
    expect(await sendings.findLast(zoe)).toBeUndefined();
    await mailboxes.replaceMailConnection(stored);
    expect(await service.approve(owner, zoe, seen)).toMatchObject({ ok: true });
  });

  it('stores no reminder after a look that failed, unless the owner looked themselves', async () => {
    const { service, looks, sendings, page } = await world();
    const found = { newReplies: 0, unclearMail: 0, hadMore: false, whyNot: undefined };
    const look = { jobId: asJobId('job-0'), startedAt: NOW, ...found };
    await looks.save(zoe, { ...look, gotToEnd: false });
    const refused = { ok: false, reason: 'look-failed' };
    expect(await service.approve(owner, zoe, await page())).toEqual(refused);
    // The page did not say that a reminder is among them. The server knows which letters wait.
    const onlySecond = await page({
      letters: [SECOND, REMINDER].map(shown),
      setAside: [shown(FIRST)],
    });
    expect(await service.approve(owner, zoe, onlySecond)).toEqual(refused);
    expect(await sendings.findLast(zoe)).toBeUndefined();
    expect(await looks.lookedMyself(zoe, asJobId('job-0'), NOW)).toBe(true);
    expect(await service.approve(owner, zoe, await page())).toMatchObject({ ok: true });

    // The others go once the reminder is set aside.
    const again = await world();
    await again.looks.save(zoe, { ...look, gotToEnd: false });
    const without = { letters: [FIRST, SECOND].map(shown), setAside: [shown(REMINDER)] };
    expect(await again.service.approve(owner, zoe, await again.page(without))).toMatchObject({
      ok: true,
    });
  });

  it.each(['', 'mailbox', 'F'.repeat(64), `${'a'.repeat(64)}\n`, undefined, 7])(
    'stores nothing of a page that sends %j instead of a fingerprint',
    async (value) => {
      const { service, mailboxes, sendings, page } = await world();
      const looked: unknown[] = [];
      mailboxes.listMailConnections = (id) => {
        looked.push(id);
        return Promise.resolve([]);
      };
      for (const field of ['mailbox', 'consent']) {
        const seen = await page({ [field]: value });
        expect(await service.approve(owner, zoe, seen)).toEqual({
          ok: false,
          reason: 'look-again',
        });
      }
      expect(looked).toEqual([]);
      expect(await sendings.findLast(zoe)).toBeUndefined();
    },
  );

  it('does not count when a letter in the database is damaged', async () => {
    const { service, requests, page } = await world();
    const seen = await page();
    requests.damage(zoe, 'waiting', BY_HAND.ref);
    expect(await service.approve(owner, zoe, seen)).toEqual({ ok: false, reason: 'look-again' });
  });

  it('needs an agreement, and at least one letter that goes', async () => {
    const { service, people, page } = await world();
    const none = await page({ letters: [], setAside: [FIRST, SECOND, REMINDER].map(shown) });
    expect(await service.approve(owner, zoe, none)).toEqual({
      ok: false,
      reason: 'nothing-to-send',
    });
    await people.takeBackConsent(zoe, { by: owner.accountId, at: NOW });
    expect(await service.approve(owner, zoe, await page())).toEqual({
      ok: false,
      reason: 'no-consent',
    });
  });

  it('[isolation-rule-2] is only for the owner: not for a helper, an admin or anybody else', async () => {
    const { service, sendings, approved, cutOff, page } = await world();
    const seen = await page();
    expect(await service.approve(helper, zoe, seen)).toEqual({
      ok: false,
      reason: 'only-the-owner',
    });
    expect(await service.approve(stranger, zoe, seen)).toEqual({ ok: false, reason: 'no_access' });
    expect(await sendings.findLast(zoe)).toBeUndefined();

    const sendId = await approved();
    await cutOff(sendId);
    const answer = { sendId, letters: [FIRST], said: 'did-not-go' } as const;
    expect(await service.answer(helper, zoe, answer)).toEqual({
      ok: false,
      reason: 'only-the-owner',
    });
    expect(await service.answer(stranger, zoe, answer)).toEqual({ ok: false, reason: 'no_access' });
    expect(await sendings.listInDoubt(zoe)).toHaveLength(3);
  });

  it('says that it counts when only the answer of the database was lost', async () => {
    const { service, sendings, page } = await world();
    const approve = sendings.approve.bind(sendings);
    sendings.approve = async (...given) => {
      await approve(...given);
      throw new Error('The connection broke');
    };
    expect(await service.approve(owner, zoe, await page())).toMatchObject({ ok: true });
    // Nothing was saved.
    const other = await world();
    other.sendings.approve = () => Promise.reject(new Error('The connection broke'));
    await expect(other.service.approve(owner, zoe, await other.page())).rejects.toThrow('broke');
  });
});

describe('[review-approve] saying what became of a letter that nobody knows about', () => {
  it('writes down who said what about how many, and nothing about the letters', async () => {
    const { service, sendings, approved, audit, cutOff } = await world();
    const sendId = await approved();
    await cutOff(sendId);
    const letters = [FIRST, FIRST, SECOND];
    expect(await service.answer(owner, zoe, { sendId, letters, said: 'cannot-tell' })).toEqual({
      ok: true,
    });
    expect((await sendings.listInDoubt(zoe)).map(({ state }) => state)).toEqual([
      'cannot-tell',
      'cannot-tell',
      'open',
    ]);
    const { entries } = await audit.list(zoe);
    expect(entries.find(({ action }) => action !== 'batch-approved')).toMatchObject({
      action: 'letters-in-doubt-answered',
      details: { said: 'cannot-tell', letters: 2 },
      accountId: owner.accountId,
    });
    expect(
      await service.answer(owner, zoe, { sendId, letters: [letter(8)], said: 'went' }),
    ).toEqual({ ok: false, reason: 'look-again' });
  });
});

describe('[review-approve] saying for a whole list what counts when nobody can tell', () => {
  const about = { 'send-again': [SECOND], 'count-as-sent': [FIRST, REMINDER] } as const;
  const unsure = async () => {
    const its = await world();
    const sendId = await its.approved();
    await its.cutOff(sendId);
    const all = { went: [], 'did-not-go': [], 'cannot-tell': [FIRST, SECOND, REMINDER] };
    expect(await its.service.answerList(owner, zoe, { sendId, about: all })).toEqual({ ok: true });
    const before = (await its.audit.list(zoe)).entries.length;
    const notes = async () => {
      const { entries } = await its.audit.list(zoe);
      return entries
        .filter(({ action }) => action === 'letters-in-doubt-answered')
        .filter(({ details }) => details['said'] !== 'cannot-tell');
    };
    return { ...its, sendId, notes, before };
  };

  it('writes down for each of the two how many letters it was about, and who said so', async () => {
    const { service, sendings, sendId, notes } = await unsure();
    expect(await service.answerList(owner, zoe, { sendId, about })).toEqual({ ok: true });
    expect((await sendings.findLast(zoe))?.letters.map(({ said, state }) => [said, state])).toEqual(
      [
        ['count-as-sent', 'to-mark'],
        ['send-again', 'waits'],
        ['count-as-sent', 'to-mark'],
        [undefined, 'waits'],
      ],
    );
    const entries = await notes();
    expect(entries.map(({ details }) => details)).toEqual(
      expect.arrayContaining([
        { said: 'send-again', letters: 1 },
        { said: 'count-as-sent', letters: 2 },
      ]),
    );
    expect(entries).toHaveLength(2);
    for (const { accountId } of entries) expect(accountId).toBe(owner.accountId);
    expect(JSON.stringify(entries)).not.toMatch(/Broker|example|req-/);
  });

  it('writes nothing down for a part without letters, or for the same press once more', async () => {
    const { service, sendId, notes } = await unsure();
    const none = { 'send-again': [], 'count-as-sent': [FIRST, SECOND, REMINDER] };
    expect(await service.answerList(owner, zoe, { sendId, about: none })).toEqual({ ok: true });
    expect(await service.answerList(owner, zoe, { sendId, about: none })).toEqual({
      ok: false,
      reason: 'look-again',
    });
    expect((await notes()).map(({ details }) => details)).toEqual([
      { said: 'count-as-sent', letters: 3 },
    ]);
  });

  it('[isolation-rule-2] is only for the owner, also when others answer at the same moment', async () => {
    const { service, sendings, sendId, notes } = await unsure();
    const all = { 'send-again': [FIRST, SECOND, REMINDER], 'count-as-sent': [] };
    const admin = { ...stranger, role: 'admin' } as const;
    const answers = await Promise.all([
      service.answerList(helper, zoe, { sendId, about: all }),
      service.answerList(admin, zoe, { sendId, about: all }),
      service.answerList(stranger, zoe, { sendId, about: all }),
      service.answerList(owner, zoe, { sendId, about }),
    ]);
    expect(answers).toEqual([
      { ok: false, reason: 'only-the-owner' },
      { ok: false, reason: 'no_access' },
      { ok: false, reason: 'no_access' },
      { ok: true },
    ]);
    expect((await sendings.listInDoubt(zoe)).map(({ state }) => state)).toEqual([
      'to-mark',
      'to-mark',
    ]);
    expect(await notes()).toHaveLength(2);
  });
});

describe('[review-approve] saying for a whole list which letters went', () => {
  const about = {
    went: [FIRST],
    'did-not-go': [REMINDER],
    'cannot-tell': [SECOND],
  } as const;
  const notes = async (audit: Awaited<ReturnType<typeof world>>['audit']) =>
    (await audit.list(zoe)).entries.filter(({ action }) => action !== 'batch-approved');

  it('writes down for each answer how many letters it was about, and who said so', async () => {
    const { service, sendings, approved, audit, cutOff } = await world();
    const sendId = await approved();
    await cutOff(sendId);
    expect(await service.answerList(owner, zoe, { sendId, about })).toEqual({ ok: true });
    expect((await sendings.findLast(zoe))?.letters.map(({ said, state }) => [said, state])).toEqual(
      [
        ['went', 'to-mark'],
        ['cannot-tell', 'cannot-tell'],
        ['did-not-go', 'waits'],
        [undefined, 'waits'],
      ],
    );
    const entries = await notes(audit);
    expect(entries.map(({ details }) => details)).toEqual(
      expect.arrayContaining([
        { said: 'went', letters: 1 },
        { said: 'did-not-go', letters: 1 },
        { said: 'cannot-tell', letters: 1 },
      ]),
    );
    expect(entries).toHaveLength(3);
    for (const { accountId } of entries) expect(accountId).toBe(owner.accountId);
    expect(JSON.stringify(entries)).not.toMatch(/Broker|example|req-/);
  });

  it('writes down nothing for an answer that nobody gave', async () => {
    const { service, approved, audit, cutOff } = await world();
    const sendId = await approved();
    await cutOff(sendId);
    const none = { went: [], 'did-not-go': [FIRST, SECOND, REMINDER], 'cannot-tell': [] };
    expect(await service.answerList(owner, zoe, { sendId, about: none })).toEqual({ ok: true });
    expect((await notes(audit)).map(({ details }) => details)).toEqual([
      { said: 'did-not-go', letters: 3 },
    ]);
    // The same press once more.
    expect(await service.answerList(owner, zoe, { sendId, about: none })).toEqual({
      ok: false,
      reason: 'look-again',
    });
    expect(await notes(audit)).toHaveLength(1);
  });

  it('[isolation-rule-2] is only for the owner, also when others answer at the same moment', async () => {
    const { service, sendings, approved, audit, cutOff } = await world();
    const sendId = await approved();
    await cutOff(sendId);
    const all = { went: [FIRST, SECOND, REMINDER], 'did-not-go': [], 'cannot-tell': [] };
    const admin = { ...stranger, role: 'admin' } as const;
    const [byHelper, byOwner, byAdmin, byStranger] = await Promise.all([
      service.answerList(helper, zoe, { sendId, about: all }),
      service.answerList(owner, zoe, { sendId, about }),
      service.answerList(admin, zoe, { sendId, about: all }),
      service.answerList(stranger, zoe, { sendId, about: all }),
    ]);
    expect(byHelper).toEqual({ ok: false, reason: 'only-the-owner' });
    expect(byAdmin).toEqual({ ok: false, reason: 'no_access' });
    expect(byStranger).toEqual({ ok: false, reason: 'no_access' });
    expect(byOwner).toEqual({ ok: true });
    expect((await sendings.listInDoubt(zoe)).map(({ state }) => state)).toEqual([
      'to-mark',
      'cannot-tell',
    ]);
    expect(await notes(audit)).toHaveLength(3);
  });
});
