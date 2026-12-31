import { sendingWorld } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asRequestRef } from '../ids.js';

const {
  BY_HAND,
  FIRST,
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
  ])('does not count when %s', async (_name, more) => {
    const { service, sendings, page } = await world();
    expect(await service.approve(owner, zoe, await page(more))).toEqual({
      ok: false,
      reason: 'look-again',
    });
    expect(await sendings.findLast(zoe)).toBeUndefined();
  });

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
