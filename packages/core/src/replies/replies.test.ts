import {
  FakeAccessRepository,
  FakeClock,
  FakeReplyRepository,
  RecordingLogger,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { AccessService, type Actor } from '../access/authorise.js';
import { asAccountId, asPersonId, asRequestRef, type PersonId } from '../ids.js';
import { UnreadableReplyError, type NewReply } from '../ports/reply-repository.js';
import { Replies } from './replies.js';
import { asReplyId } from './reply.js';

const actor = (id: string, role: Actor['role'] = 'user'): Actor => ({
  accountId: asAccountId(id),
  role,
});
const olive = actor('account-olive');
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
  const replies = new Replies({ repository, access: new AccessService(access), clock, logger });
  return { replies, repository, clock, logger, add };
}
type World = Awaited<ReturnType<typeof world>>;

describe('[isolation-rule-2] replies', () => {
  const reads: readonly [string, (it: World, who: Actor, person: PersonId) => Promise<unknown>][] =
    [
      ['list', ({ replies }, who, person) => replies.list(who, person)],
      ['find', ({ replies }, who, person) => replies.find(who, person, r1)],
      ['keepsContent', ({ replies }, who, person) => replies.keepsContent(who, person)],
    ];
  const changes: typeof reads = [
    ['markRead', ({ replies }, who, person) => replies.markRead(who, person, r1)],
    ['startKeeping', ({ replies }, who, person) => replies.startKeeping(who, person)],
    ['stopKeeping', ({ replies }, who, person) => replies.stopKeeping(who, person, { replies: 9 })],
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

  it.each([...reads, ...changes])(
    '%s gives and changes nothing for others',
    async (_name, call) => {
      const it = await world();
      for (const who of [stranger, admin]) {
        expect(await call(it, who, ann)).toEqual({ ok: false, reason: 'no_access' });
      }
      expect(await call(it, olive, nobody)).toEqual({ ok: false, reason: 'no_such_person' });
      expect(await it.repository.find(ann, r1)).toMatchObject({ readAt: undefined, content });
      expect(await it.repository.keepsContent(ann)).toBe(true);
    },
  );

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

describe('[reply-text] the switch that ends keeping replies', () => {
  it('asks first when replies would be deleted, and says how many', async () => {
    const { replies, repository, add } = await world();
    await add(ann, 'r3');
    const ask = { ok: false, reason: 'confirm-delete-replies', replies: 2 };
    expect(await replies.stopKeeping(olive, ann)).toEqual(ask);
    for (const wrong of [0, 1, -1, 1.5, NaN, Infinity]) {
      expect(await replies.stopKeeping(olive, ann, { replies: wrong })).toEqual(ask);
    }
    expect(await repository.find(ann, r1)).toMatchObject({ content });
    const yes = await replies.stopKeeping(olive, ann, { replies: 2 });
    expect(yes).toEqual({ ok: true, keepsContent: false });
    expect(await repository.find(ann, r1)).toMatchObject({ content: 'switched-off' });
    expect(await replies.keepsContent(viewer, ann)).toEqual({ ok: true, keepsContent: false });
  });

  it('asks again when another reply came since', async () => {
    const { replies, add } = await world();
    await add(ann, 'r3');
    expect(await replies.stopKeeping(olive, ann, { replies: 1 })).toMatchObject({ replies: 2 });
  });

  it('does not ask when nothing would be deleted', async () => {
    const { replies } = await world();
    await replies.stopKeeping(olive, ann, { replies: 1 });
    expect(await replies.startKeeping(olive, ann)).toEqual({ ok: true, keepsContent: true });
    expect(await replies.stopKeeping(olive, ann)).toEqual({ ok: true, keepsContent: false });
  });

  it('is in the log when it is damaged, and can be set again', async () => {
    const { replies, repository, logger } = await world();
    const keeps = repository.keepsContent.bind(repository);
    repository.keepsContent = () =>
      Promise.reject(new UnreadableReplyError(ann, 'person.keeps_replies'));
    for (let time = 0; time < 2; time += 1) {
      expect(await replies.keepsContent(olive, ann)).toEqual({ ok: false, reason: 'unreadable' });
    }
    expect(logger.entries).toMatchObject([
      { level: 'error', fields: { personId: ann, column: 'person.keeps_replies' } },
    ]);
    repository.keepsContent = keeps;
    expect(await replies.startKeeping(olive, ann)).toEqual({ ok: true, keepsContent: true });
  });

  it('gives an error of the database to the caller', async () => {
    const { replies, repository } = await world();
    const error = new Error('The database does not answer');
    repository.keepsContent = () => Promise.reject(error);
    await expect(replies.keepsContent(olive, ann)).rejects.toBe(error);
  });
});
