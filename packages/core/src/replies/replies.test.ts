import {
  FakeAccessRepository,
  FakeAuditRepository,
  FakeClock,
  FakeCredentialRepository,
  FakeReplyRepository,
  RecordingLogger,
  sendingWorld,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService, type Actor } from '../access/authorise.js';
import { asAccountId, asPersonId, asRequestRef, type PersonId } from '../ids.js';
import type { NewReply } from '../ports/reply-repository.js';
import { SequentialUuids } from '../people/test-support.js';
import { Replies } from './replies.js';
import { asReplyId } from './reply.js';

const actor = (id: string, role: Actor['role'] = 'user'): Actor => ({
  accountId: asAccountId(id),
  role,
});
const olive = actor('0c6d3b1e-5f0a-4b7e-9d53-000000000101');
const viewer = actor('account-viewer');
const manager = actor('account-manager');
const stranger = actor('account-stranger');
const admin = actor('account-admin', 'admin');

const ann = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
/** Of somebody else. */
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');
const nobody = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000003');
const START = new Date('2026-12-29T00:00:00Z');
const r1 = asReplyId('r1');

const content = {
  sender: 'privacy@broker.example.org',
  subject: 'Re: Privacy request',
  text: 'We do not understand your letter.',
  isCut: false,
  hasAttachments: false,
};
const reply = (id: string): NewReply => ({
  id: asReplyId(id),
  ref: asRequestRef('alpha'),
  receivedAt: START,
  storedAt: START,
  kind: 'unclear',
  content,
});

async function world() {
  const repository = new FakeReplyRepository([ann, ben]);
  const access = new FakeAccessRepository()
    .addPerson(ann, olive.accountId)
    .addPerson(ben, stranger.accountId)
    .grant(ann, viewer.accountId, 'view')
    .grant(ann, manager.accountId, 'manage');
  const [clock, logger] = [new FakeClock(START), new RecordingLogger()];
  const add = (personId: PersonId, id: string) =>
    repository.add(personId, [{ mailId: `<${id}@example.org>`, reply: reply(id) }]);
  await add(ann, 'r1');
  await add(ben, 'r2');
  const audit = new FakeAuditRepository(clock);
  const mailboxes = new FakeCredentialRepository();
  const replies = new Replies({
    ...{ repository, mailboxes, access: new AccessService(access), audit, clock, logger },
    ids: new SequentialUuids(),
  });
  return { replies, repository, mailboxes, audit, clock, logger, add };
}
type World = Awaited<ReturnType<typeof world>>;

describe('[replies] a reply whose text was not fetched yet', () => {
  it('says that the next look gets it only while there is a mailbox to look into', async () => {
    const { mailboxes, replies, repository } = await world();
    const later = { ...reply('r3'), content: 'later', line: { place: 1, text: 'x' } } as const;
    await repository.add(ann, [{ mailId: undefined, reply: later }]);
    const r3 = asReplyId('r3');
    const says = async () => {
      const [list, one] = [await replies.list(viewer, ann), await replies.find(viewer, ann, r3)];
      if (!list.ok || !one.ok) throw new Error('Not allowed');
      return [list.replies.map(({ content: its }) => its), one.reply.content];
    };
    // Nobody will look for it. The mail may still be in the mailbox, for the person to read.
    expect(await says()).toEqual([['kept', 'not-fetched'], 'not-fetched']);
    await mailboxes.addMailConnection({
      ...{ id: sendingWorld.MAILBOX_ID, personId: ann, kind: 'smtp', preset: undefined },
      ...{ settings: sendingWorld.MAIL_SETTINGS, lastTest: undefined, sealedSecret: 'sealed' },
    });
    expect(await says()).toEqual([['kept', 'not-yet'], 'not-yet']);
    await mailboxes.removeMailConnection(ann, sendingWorld.MAILBOX_ID);
    expect(await says()).toEqual([['kept', 'not-fetched'], 'not-fetched']);
  });
});

describe('[isolation-rule-2] replies', () => {
  const reads: readonly [string, (it: World, who: Actor, person: PersonId) => Promise<unknown>][] =
    [
      ['list', ({ replies }, who, person) => replies.list(who, person)],
      ['find', ({ replies }, who, person) => replies.find(who, person, r1)],
      ['replyTexts', ({ replies }, who, person) => replies.replyTexts(who, person)],
      ['keptFor', ({ replies }, who, person) => replies.keptFor(who, person)],
    ];
  const changes: typeof reads = [
    ['markRead', ({ replies }, who, person) => replies.markRead(who, person, r1)],
  ];

  it.each(reads)('%s is for whoever may see the person', async (_name, call) => {
    const it = await world();
    for (const who of [olive, viewer, manager]) {
      expect(await call(it, who, ann)).toMatchObject({ ok: true });
    }
  });

  it.each(changes)('%s is for whoever may change the person', async (_name, call) => {
    for (const who of [olive, manager]) {
      expect(await call(await world(), who, ann)).toMatchObject({ ok: true });
    }
    const it = await world();
    expect(await call(it, viewer, ann)).toEqual({ ok: false, reason: 'insufficient_right' });
  });

  const ownersOnly: typeof reads = [
    ...(['read-by-the-app', 'pasted', 'nothing'] as const).map((texts): (typeof reads)[number] => [
      `chooseReplyTexts with ${texts}`,
      ({ replies }, who, person) => replies.chooseReplyTexts(who, person, texts, { replies: 9 }),
    ]),
    ...([30, 730, 'until-deleted'] as const).map((keptFor): (typeof reads)[number] => [
      `chooseKeptFor with ${String(keptFor)}`,
      ({ replies }, who, person) => replies.chooseKeptFor(who, person, keptFor, { replies: 9 }),
    ]),
  ];
  it.each(ownersOnly)('%s is only for the owner', async (_name, call) => {
    expect(await call(await world(), olive, ann)).toMatchObject({ ok: true });
    const it = await world();
    expect(await call(it, manager, ann)).toEqual({ ok: false, reason: 'only-the-owner' });
    expect(await call(it, viewer, ann)).toEqual({ ok: false, reason: 'insufficient_right' });
    expect(await it.repository.find(ann, r1)).toMatchObject({ content });
    expect(await it.repository.keptFor(ann)).toBe(365);
    expect((await it.audit.list(ann)).entries).toEqual([]);
  });

  it.each([...reads, ...changes, ...ownersOnly])(
    '%s gives and changes nothing for others',
    async (_name, call) => {
      const it = await world();
      for (const who of [stranger, admin]) {
        expect(await call(it, who, ann)).toEqual({ ok: false, reason: 'no_access' });
      }
      expect(await call(it, olive, nobody)).toEqual({ ok: false, reason: 'no_such_person' });
      expect(await it.repository.find(ann, r1)).toMatchObject({ readAt: undefined, content });
      expect(await it.repository.replyTexts(ann)).toBe('read-by-the-app');
    },
  );

  it('show a text that is only for the owner to nobody else, and say why', async () => {
    const { replies, repository } = await world();
    repository.makeForOwnerOnly(r1);
    expect(await replies.find(olive, ann, r1)).toMatchObject({ reply: { content } });
    expect(await replies.list(olive, ann)).toMatchObject({
      isOwner: true,
      replies: [{ content: 'kept' }],
    });
    for (const who of [viewer, manager]) {
      const hidden = { content: 'for-owner-only' };
      const [one, list] = [await replies.find(who, ann, r1), await replies.list(who, ann)];
      expect(one).toMatchObject({ ok: true, reply: hidden });
      expect(list).toMatchObject({ ok: true, isOwner: false, replies: [hidden] });
      expect(JSON.stringify([one, list])).not.toContain(content.subject);
    }
    const marked = await replies.markRead(manager, ann, r1);
    expect(marked).toMatchObject({ ok: true, reply: { content: 'for-owner-only' } });
  });

  it('are not found under another person, also with the right id', async () => {
    const { replies, repository } = await world();
    const notFound = { ok: false, reason: 'no-such-reply' };
    for (const id of ['r2', 'r3', '']) {
      expect(await replies.find(olive, ann, asReplyId(id))).toEqual(notFound);
      expect(await replies.markRead(olive, ann, asReplyId(id))).toEqual(notFound);
    }
    expect(await repository.find(ben, asReplyId('r2'))).toMatchObject({ readAt: undefined });
  });
});

describe('[reply-text] replies to a person', () => {
  it('are listed without their text, and one of them has all of it', async () => {
    const { replies, add } = await world();
    await add(ann, 'r3');
    const list = await replies.list(olive, ann, asRequestRef('alpha'));
    expect(list).toMatchObject({
      ok: true,
      replies: [{ id: 'r1', content: 'kept' }, { id: 'r3' }],
    });
    expect(JSON.stringify(list)).not.toContain(content.text);
    expect(await replies.list(olive, ann, asRequestRef('bravo'))).toMatchObject({ replies: [] });
    expect(await replies.find(olive, ann, r1)).toMatchObject({ ok: true, reply: { content } });
  });

  it('are read from the moment somebody says so', async () => {
    const { replies, clock } = await world();
    clock.advanceMs(5_000);
    const readAt = clock.now();
    expect(await replies.markRead(manager, ann, r1)).toMatchObject({ ok: true, reply: { readAt } });
    clock.advanceMs(5_000);
    expect(await replies.markRead(olive, ann, r1)).toMatchObject({ ok: true, reply: { readAt } });
  });

  it('are named in the log once while they are damaged, without what they say', async () => {
    const { replies, repository, logger, add } = await world();
    await add(ann, 'r3');
    repository.damage(r1);
    for (let time = 0; time < 2; time += 1) {
      expect(await replies.list(olive, ann)).toMatchObject({
        replies: [{ id: 'r3' }],
        damaged: [{ id: 'r1' }],
      });
      expect(await replies.find(olive, ann, r1)).toEqual({ ok: false, reason: 'unreadable' });
      expect(await replies.markRead(olive, ann, r1)).toEqual({ ok: false, reason: 'unreadable' });
    }
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('cannot be read') as string,
        fields: { personId: ann, replies: 1, column: 'reply.no_content_because' },
      },
      {
        level: 'error',
        message: expect.stringContaining('cannot be read') as string,
        fields: {
          personId: ann,
          error: 'UnreadableReplyError',
          code: 'UNREADABLE_VALUE',
          column: 'reply.no_content_because',
        },
      },
    ]);
  });
});

describe('[reply-text] words that somebody pastes beside a reply', () => {
  const r3 = asReplyId('r3');
  /** As `world`, with a reply of which no text is there. */
  const withoutText = async () => {
    const it = await world();
    const its = { ...reply('r3'), content: undefined };
    await it.repository.add(ann, [{ mailId: '<r3@example.org>', reply: its }]);
    return it;
  };

  it('are kept with it as pasted, can be written again, and are deleted as the others', async () => {
    const it = await withoutText();
    const [first, second] = ['What the letter said', 'What it really said'];
    for (const [text, before] of [
      [first, undefined],
      [second, first],
    ] as const) {
      expect(await it.replies.pasteText(manager, ann, r3, text, before)).toMatchObject({
        ok: true,
        reply: { origin: 'pasted', content: { text, sender: '', subject: '' } },
      });
    }
    await it.replies.chooseReplyTexts(olive, ann, 'nothing', { replies: 2 });
    expect(await it.repository.find(ann, r3)).toMatchObject({ content: 'switched-off' });
    expect(await it.replies.pasteText(olive, ann, r3, 'More')).toEqual({
      ok: false,
      reason: 'texts-off',
    });
    expect(await it.repository.find(ann, r3)).toMatchObject({ content: 'switched-off' });
  });

  it('never take the place of other words than those that were shown, without a word', async () => {
    const it = await withoutText();
    await it.replies.pasteText(manager, ann, r3, 'One');
    for (const before of [undefined, 'Older']) {
      expect(await it.replies.pasteText(olive, ann, r3, 'Two', before)).toEqual({
        ok: false,
        reason: 'text-changed',
      });
    }
    expect(await it.repository.find(ann, r3)).toMatchObject({ content: { text: 'One' } });
  });

  it('never take the place of a text from the mailbox', async () => {
    const it = await world();
    const no = { ok: false, reason: 'has-text' };
    expect(await it.replies.pasteText(olive, ann, r1, 'Another')).toEqual(no);
    expect(await it.repository.find(ann, r1)).toMatchObject({ content, origin: 'mailbox' });
  });

  it('[isolation-rule-2] are for whoever may change the person, and only beside their replies', async () => {
    const it = await withoutText();
    const paste = (who: Actor, person: PersonId, id = r3) =>
      it.replies.pasteText(who, person, id, 'Words');
    expect(await paste(viewer, ann)).toEqual({ ok: false, reason: 'insufficient_right' });
    expect(await paste(stranger, ann)).toMatchObject({ ok: false });
    expect(await paste(olive, ann, asReplyId('r2'))).toEqual({
      ok: false,
      reason: 'no-such-reply',
    });
    it.repository.makeForOwnerOnly(r3);
    expect(await paste(manager, ann)).toEqual({ ok: false, reason: 'only-the-owner' });
    expect(await it.repository.find(ann, r3)).toMatchObject({ content: 'not-fetched' });
    expect(await paste(olive, ann)).toMatchObject({ ok: true });
  });
});

describe('[replies] one answer that came on two ways', () => {
  it('is marked at both, and at no other', async () => {
    const it = await world();
    const text = typeof content === 'object' ? content.text : '';
    const pasted = (id: string, words: string) => ({
      mailId: undefined,
      reply: {
        ...reply(id),
        origin: 'pasted' as const,
        content: { ...content, text: words },
        line: { place: Number(id.slice(1)), text: id },
      },
    });
    await it.repository.add(ann, [pasted('r3', ` ${text.toUpperCase()} `), pasted('r4', 'Other')]);
    const list = await it.replies.list(viewer, ann);
    if (!list.ok) throw new Error('Not allowed');
    const marked = list.replies.filter(({ mayBeTwice }) => mayBeTwice).map(({ id }) => id);
    expect(marked.sort()).toEqual(['r1', 'r3']);
  });

  const pasted = (id: string, text: string, more = {}) => ({
    mailId: undefined,
    reply: {
      ...reply(id),
      origin: 'pasted' as const,
      content: { sender: '', subject: '', text, isCut: false, hasAttachments: false },
      line: { place: Number(id.slice(1)), text: id },
      ...more,
    },
  });
  const markedIn = async (
    it: Awaited<ReturnType<typeof world>>,
    who: Actor = viewer,
  ): Promise<readonly string[]> => {
    const list = await it.replies.list(who, ann);
    if (!list.ok) throw new Error('Not allowed');
    return list.replies
      .filter(({ mayBeTwice }) => mayBeTwice)
      .map(({ id }) => id)
      .sort();
  };

  it('is marked when the words of the mail were pasted beside it', async () => {
    const it = await world();
    const line = { place: 3, text: 'r3' };
    await it.repository.add(ann, [
      { mailId: undefined, reply: { ...reply('r3'), content: undefined, line } },
      pasted('r4', 'The same words'),
    ]);
    expect(await markedIn(it)).toEqual([]);
    const beside = await it.replies.pasteText(olive, ann, asReplyId('r3'), 'the same\nwords');
    expect(beside).toMatchObject({ ok: true });
    expect(await markedIn(it)).toEqual(['r3', 'r4']);
  });

  it('[isolation-rule-6] does not tell a helper that words are those of a text only for the owner', async () => {
    const it = await world();
    const text = typeof content === 'object' ? content.text : '';
    await it.repository.add(ann, [pasted('r3', text)]);
    it.repository.makeForOwnerOnly(r1);
    for (const who of [viewer, manager]) expect(await markedIn(it, who)).toEqual([]);
    expect(await markedIn(it, olive)).toEqual(['r1', 'r3']);
    // What everybody may see is marked as before.
    await it.repository.add(ann, [pasted('r4', text)]);
    expect(await markedIn(it, viewer)).toEqual(['r3', 'r4']);
    expect(await markedIn(it, olive)).toEqual(['r1', 'r3', 'r4']);
  });

  it('is not marked when the same words answer two requests', async () => {
    const it = await world();
    const text = typeof content === 'object' ? content.text : '';
    const ref = asRequestRef('req-0000000f');
    await it.repository.add(ann, [
      ...[pasted('r3', text, { ref }), pasted('r5', 'More', { ref })],
      pasted('r4', 'Other'),
    ]);
    expect(await markedIn(it)).toEqual([]);
  });
});

describe('[reply-text] the choice how the texts get into the app', () => {
  it('asks before "nothing" deletes texts, and says how many', async () => {
    const { replies, repository, audit, add } = await world();
    await add(ann, 'r3');
    const ask = { ok: false, reason: 'confirm-delete-replies', replies: 2 };
    expect(await replies.chooseReplyTexts(olive, ann, 'nothing')).toEqual(ask);
    for (const wrong of [0, 1, -1, 1.5, NaN, Infinity]) {
      const yes = { replies: wrong };
      expect(await replies.chooseReplyTexts(olive, ann, 'nothing', yes)).toEqual(ask);
    }
    expect(await repository.find(ann, r1)).toMatchObject({ content });
    expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
    expect((await audit.list(ann)).entries).toEqual([]);

    const yes = { replies: 2 };
    expect(await replies.chooseReplyTexts(olive, ann, 'nothing', yes)).toEqual({
      ok: true,
      replyTexts: 'nothing',
    });
    expect(await repository.find(ann, r1)).toMatchObject({ content: 'switched-off' });
    expect(await repository.find(ben, asReplyId('r2'))).toMatchObject({ content });
    expect(await replies.replyTexts(viewer, ann)).toEqual({ ok: true, replyTexts: 'nothing' });
  });

  it('asks again when another reply came since', async () => {
    const { replies, add } = await world();
    await add(ann, 'r3');
    expect(await replies.chooseReplyTexts(olive, ann, 'nothing', { replies: 1 })).toMatchObject({
      reason: 'confirm-delete-replies',
      replies: 2,
    });
  });

  it('keeps the texts that are there with "pasted", and asks nothing', async () => {
    const { replies, repository } = await world();
    const answer = await replies.chooseReplyTexts(olive, ann, 'pasted');
    expect(answer).toEqual({ ok: true, replyTexts: 'pasted' });
    expect(await repository.find(ann, r1)).toMatchObject({ content });
  });

  it('[audit] is in the audit trail once each time that something changed', async () => {
    const { replies, audit, logger } = await world();
    await replies.chooseReplyTexts(olive, ann, 'read-by-the-app');
    expect((await audit.list(ann)).entries).toEqual([]);
    await replies.chooseReplyTexts(olive, ann, 'nothing', { replies: 1 });
    await replies.chooseReplyTexts(olive, ann, 'nothing');
    await replies.chooseReplyTexts(olive, ann, 'pasted');
    expect(logger.entries).toEqual([]);
    const by = { personId: ann, accountId: olive.accountId, action: 'reply-storing-switched' };
    expect((await audit.list(ann)).entries.toReversed()).toMatchObject([
      { ...by, details: { texts: 'nothing', deleted: 1 } },
      { ...by, details: { texts: 'pasted', deleted: 0 } },
    ]);
  });

  it('[audit] is saved all the same when the audit trail fails, and the log says so', async () => {
    const { replies, repository, audit, logger } = await world();
    audit.add = () => Promise.reject(new Error('The database does not answer'));
    expect(await replies.chooseReplyTexts(olive, ann, 'pasted')).toMatchObject({ ok: true });
    expect(await repository.replyTexts(ann)).toBe('pasted');
    expect(logger.entries).toMatchObject([
      {
        level: 'error',
        message: 'A change was saved, and the audit trail has no entry about it',
        fields: { action: 'reply-storing-switched', personId: ann, texts: 'pasted', deleted: 0 },
      },
    ]);
  });

  it('has a problem code in the log when it is damaged, and can be made again', async () => {
    const { replies, repository, logger } = await world();
    repository.damageChoice(ann);
    for (let time = 0; time < 2; time += 1) {
      expect(await replies.replyTexts(olive, ann)).toEqual({ ok: false, reason: 'unreadable' });
    }
    expect(logger.entries).toMatchObject([
      {
        level: 'error',
        fields: { personId: ann, problemCode: 'JOB-08', column: 'person.reply_texts' },
      },
    ]);
    await replies.chooseReplyTexts(olive, ann, 'pasted');
    expect(await replies.replyTexts(olive, ann)).toEqual({ ok: true, replyTexts: 'pasted' });
  });

  it('gives an error of the database to the caller', async () => {
    const { replies, repository } = await world();
    const error = new Error('The database does not answer');
    repository.replyTexts = () => Promise.reject(error);
    repository.chooseReplyTexts = () => Promise.reject(error);
    await expect(replies.replyTexts(olive, ann)).rejects.toBe(error);
    await expect(replies.chooseReplyTexts(olive, ann, 'pasted')).rejects.toBe(error);
  });
});

describe('[retention] the choice how long the texts are kept', () => {
  const DAY_MS = 24 * 60 * 60 * 1000;

  it('asks before a shorter time lets texts go, and says how many', async () => {
    const { replies, repository, audit, add, clock } = await world();
    await add(ann, 'r3');
    clock.advanceMs(31 * DAY_MS);
    const ask = { ok: false, reason: 'confirm-delete-replies', replies: 2 };
    expect(await replies.chooseKeptFor(olive, ann, 30)).toEqual(ask);
    for (const wrong of [0, 1, -1, 1.5, NaN, Infinity]) {
      expect(await replies.chooseKeptFor(olive, ann, 30, { replies: wrong })).toEqual(ask);
    }
    expect(await replies.keptFor(olive, ann)).toEqual({ ok: true, keptFor: 365 });
    expect((await audit.list(ann)).entries).toEqual([]);

    const yes = { replies: 2 };
    expect(await replies.chooseKeptFor(olive, ann, 30, yes)).toEqual({
      ...{ ok: true, keptFor: 30, older: 2, stayUntil: new Date(START.getTime() + 34 * DAY_MS) },
    });
    expect(await replies.keptFor(viewer, ann)).toEqual({ ok: true, keptFor: 30 });
    expect(await repository.keptFor(ben)).toBe(365);
    // They are still there, so that a longer time can save them.
    expect(await repository.find(ann, r1)).toMatchObject({ content });
    expect(await repository.removeOld(new Date(START.getTime() + 34 * DAY_MS))).toMatchObject({
      replies: 2,
    });
  });

  it('asks again when one more has become too old since', async () => {
    const { replies, repository, clock } = await world();
    const later = { ...reply('r3'), storedAt: new Date(START.getTime() + DAY_MS) };
    await repository.add(ann, [{ mailId: '<r3@example.org>', reply: later }]);
    clock.advanceMs(30.5 * DAY_MS);
    expect(await replies.chooseKeptFor(olive, ann, 30)).toMatchObject({ replies: 1 });
    clock.advanceMs(DAY_MS);
    expect(await replies.chooseKeptFor(olive, ann, 30, { replies: 1 })).toEqual({
      ...{ ok: false, reason: 'confirm-delete-replies', replies: 2 },
    });
    expect(await repository.keptFor(ann)).toBe(365);
  });

  it('asks nothing when no text is older than that', async () => {
    const { replies, clock } = await world();
    clock.advanceMs(400 * DAY_MS);
    for (const keptFor of [730, 'until-deleted'] as const) {
      expect(await replies.chooseKeptFor(olive, ann, keptFor)).toEqual({
        ...{ ok: true, keptFor, older: 0, stayUntil: undefined },
      });
    }
  });

  it('asks again when it is longer, and not long enough for a text that is there', async () => {
    const { replies, repository, clock } = await world();
    clock.advanceMs(200 * DAY_MS);
    await replies.chooseKeptFor(olive, ann, 30, { replies: 1 });
    clock.advanceMs(DAY_MS);
    expect(await replies.chooseKeptFor(olive, ann, 91)).toEqual({
      ...{ ok: false, reason: 'confirm-delete-replies', replies: 1 },
    });
    expect(await repository.keptFor(ann)).toBe(30);
    const yes = await replies.chooseKeptFor(olive, ann, 91, { replies: 1 });
    const stayUntil = new Date(START.getTime() + 204 * DAY_MS);
    expect(yes).toEqual({ ok: true, keptFor: 91, older: 1, stayUntil });
  });

  it('says that texts are older when nothing changes, and not for how long they stay', async () => {
    const { replies, clock } = await world();
    clock.advanceMs(200 * DAY_MS);
    await replies.chooseKeptFor(olive, ann, 30, { replies: 1 });
    clock.advanceMs(2 * DAY_MS);
    // They can go a day from now, because the time began with the yes.
    expect(await replies.chooseKeptFor(olive, ann, 30)).toEqual({
      ...{ ok: true, keptFor: 30, older: 1, stayUntil: undefined },
    });
  });

  it.each([0, 6, 1.5, NaN, 100_000])('cannot be %d days', async (days) => {
    const { replies, repository } = await world();
    await expect(replies.chooseKeptFor(olive, ann, days)).rejects.toThrow(RangeError);
    expect(await repository.keptFor(ann)).toBe(365);
  });

  it('[audit] is in the audit trail once each time that it changed', async () => {
    const { replies, audit, clock, logger } = await world();
    clock.advanceMs(31 * DAY_MS);
    await replies.chooseKeptFor(olive, ann, 365);
    expect((await audit.list(ann)).entries).toEqual([]);
    await replies.chooseKeptFor(olive, ann, 30, { replies: 1 });
    await replies.chooseKeptFor(olive, ann, 30);
    await replies.chooseKeptFor(olive, ann, 'until-deleted');
    expect(logger.entries).toEqual([]);
    const by = { personId: ann, accountId: olive.accountId, action: 'reply-texts-time-chosen' };
    expect((await audit.list(ann)).entries.toReversed()).toMatchObject([
      { ...by, details: { keep: 'for-days', days: 30, texts: 1 } },
      { ...by, details: { keep: 'until-deleted', days: 0, texts: 0 } },
    ]);
  });

  it('[audit] is saved all the same when the audit trail fails, and the log says so', async () => {
    const { replies, repository, audit, logger } = await world();
    audit.add = () => Promise.reject(new Error('The database does not answer'));
    expect(await replies.chooseKeptFor(olive, ann, 30)).toMatchObject({ ok: true });
    expect(await repository.keptFor(ann)).toBe(30);
    expect(logger.entries).toMatchObject([
      { level: 'error', fields: { action: 'reply-texts-time-chosen', personId: ann, days: 30 } },
    ]);
  });

  it('[failure-contract] has a problem code in the log when it is damaged, and can be made again', async () => {
    const { replies, repository, logger } = await world();
    repository.damageKeptFor(ann);
    for (let time = 0; time < 2; time += 1) {
      expect(await replies.keptFor(olive, ann)).toEqual({ ok: false, reason: 'unreadable' });
    }
    expect(logger.entries).toMatchObject([
      {
        level: 'error',
        fields: { personId: ann, problemCode: 'JOB-11', column: 'person.reply_texts_kept_for' },
      },
    ]);
    await replies.chooseKeptFor(olive, ann, 30);
    expect(await replies.keptFor(olive, ann)).toEqual({ ok: true, keptFor: 30 });
  });
});
