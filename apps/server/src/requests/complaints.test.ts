import {
  asReplyId,
  asRequestRef,
  type Actor,
  type KnownRequest,
  type Overview,
  type RequestAnswer,
  type RequestsAnswer,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  NOBODY,
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world,
  type World,
} from '../people/people-world.test-helper.js';

const at = (day: number): Date => new Date(Date.UTC(2026, 10, day, 9));
const COMPANY = asRequestRef('req-0000000a');
const OTHER = asRequestRef('req-0000000b');

/** Its reminder went long ago, and nothing came. */
const noResult = (more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref: COMPANY,
  brokerKey: 'company-a',
  brokerName: 'Company a',
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'uk_gdpr',
  sentAt: at(1),
  answer: 'not_sent',
  reminder: 'sent',
  remindedAt: at(5),
  sendRefused: false,
  byHandOnly: false,
  log: [],
  ...more,
});

async function stored(it: World, ...changed: readonly KnownRequest[]): Promise<void> {
  const version = (await it.requests.load(ZOE))?.version ?? '';
  const changes = { readAt: at(28), readFrom: undefined, removed: 'all', waiting: [] } as const;
  expect(await it.requests.save(ZOE, version, { ...changes, changed, sent: [] })).toBe(true);
}
async function withComplaints(): Promise<World> {
  const it = await world();
  await it.addPerson();
  await stored(it, noResult(), noResult({ ref: OTHER, brokerName: 'Company b', state: 'refused' }));
  return it;
}

/** A reply of the first company, which somebody has read. */
async function reply(
  it: World,
  id: string,
  day: number,
  { isRead = true, content }: { readonly isRead?: boolean; readonly content?: 'later' } = {},
): Promise<void> {
  const about = { ref: COMPANY, kind: 'unclear', receivedAt: at(day), storedAt: at(day), content };
  const line = { place: day, text: `Reply of ${id}` };
  const mail = { mailId: undefined, reply: { id: asReplyId(id), ...about, line } };
  expect(await it.replies.add(ZOE, [mail])).toEqual([id]);
  if (isRead) await it.replies.markRead(ZOE, asReplyId(id), at(25));
}

const url = (path: string, person = ZOE) => `/api/people/${person}/${path}`;
const say = (it: World, who: Actor, isPutAway: boolean, path = COMPANY as string, person = ZOE) =>
  it.ask(who, 'PUT', url(`requests/${path}/complaint`, person), { isPutAway });
const get = async <Answer>(it: World, path: string, who = owner): Promise<Answer> => {
  const answer = await it.ask(who, 'GET', url(path));
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json<Answer>();
};
const toDo = async (it: World, who = owner) =>
  (await get<Overview>(it, 'overview', who)).toDo.map(({ company }) => company);
const one = (it: World, who = owner) => get<RequestAnswer>(it, `requests/${COMPANY}`, who);

describe('[dashboard] a complaint that somebody put away', () => {
  it('is no thing to do any more, and the company stays where it was', async () => {
    const it = await withComplaints();
    const before = await get<Overview>(it, 'overview');
    expect(before.toDo.map(({ company }) => company)).toEqual(['Company a', 'Company b']);
    const answer = await say(it, owner, true);
    expect([answer.statusCode, answer.body]).toEqual([204, '']);

    const after = await get<Overview>(it, 'overview');
    expect(after).toEqual({ ...before, toDo: before.toDo.slice(1) });
    expect(after.counts.needs_escalation).toBe(2);
    const { requests } = await get<RequestsAnswer>(it, 'requests?bucket=needs_escalation');
    expect(
      requests.map(({ company, complaintPutAway }) => [company, complaintPutAway]).sort(),
    ).toEqual([
      ['Company a', true],
      ['Company b', undefined],
    ]);
    const shown = await one(it);
    expect(shown).toMatchObject({ complaintPutAway: true, status: { bucket: 'needs_escalation' } });
    expect(shown.toDo).toBeUndefined();
  });

  it('can be brought back, and both can be said twice', async () => {
    const it = await withComplaints();
    const before = await one(it);
    for (const isPutAway of [true, true, false, false]) {
      expect((await say(it, owner, isPutAway)).statusCode).toBe(204);
    }
    expect(await one(it)).toEqual(before);
    expect(await toDo(it)).toEqual(['Company a', 'Company b']);
  });

  it('stays away when the app reads the same again', async () => {
    const it = await withComplaints();
    await say(it, owner, true);
    await stored(it, noResult({ log: ['Nothing new.'] }));
    expect(await toDo(it)).toEqual([]);
    expect((await one(it)).complaintPutAway).toBe(true);
  });

  it.each<[string, Partial<KnownRequest>]>([
    ['another reminder went', { remindedAt: at(9) }],
    ['the company refused', { state: 'refused' }],
    ['the company was asked anew', { sentAt: at(3) }],
    ['a final notice has its day', { state: 'sent', noticeDueAt: at(20) }],
  ])('shows again when there is something new: %s', async (_case, more) => {
    const it = await withComplaints();
    await say(it, owner, true);
    await stored(it, noResult(more));
    expect(await toDo(it)).toEqual(['Company a']);
    expect(await one(it)).not.toHaveProperty('complaintPutAway');
  });

  it.each([
    ['after the last one', 22],
    // The sender writes the date, and mail can be late.
    ['before the last one', 18],
  ])('shows again after another reply that says it came %s', async (_case, day) => {
    const it = await withComplaints();
    await reply(it, 'reply-1', 20);
    await say(it, owner, true);
    expect((await one(it)).complaintPutAway).toBe(true);
    await reply(it, 'reply-2', day, { isRead: false });
    expect((await one(it)).toDo).toBe('read-reply');
    await it.ask(owner, 'POST', url('replies/reply-2/read'));
    expect((await one(it)).toDo).toBe('complain');
    expect(await toDo(it)).toContain('Company a');
  });

  it('shows again after another reply that cannot be read', async () => {
    const it = await withComplaints();
    await say(it, owner, true);
    await reply(it, 'reply-1', 20);
    it.replies.damage(asReplyId('reply-1'));
    expect((await one(it)).toDo).toBe('complain');
  });

  it('stays away when a reply that was there gets its text, or is damaged', async () => {
    const it = await withComplaints();
    await reply(it, 'reply-1', 20, { content: 'later' });
    await reply(it, 'reply-2', 21);
    await say(it, owner, true);
    // The text brings the date of the mail, in place of when the app looked.
    const content = {
      ...{ sender: 'a@example.org', subject: 'Re: request', text: 'We will see.' },
      ...{ isCut: false, hasAttachments: false },
    };
    const text = { id: asReplyId('reply-1'), receivedAt: at(23), storedAt: at(24), content };
    await it.replies.addTexts(ZOE, { texts: [text], done: [], tried: [], all: [] });
    expect((await it.replies.find(ZOE, asReplyId('reply-1')))?.receivedAt).toEqual(at(23));
    expect((await one(it)).complaintPutAway).toBe(true);
    it.replies.damage(asReplyId('reply-2'));
    expect((await one(it)).complaintPutAway).toBe(true);
    expect(await toDo(it)).toEqual(['Company b']);
  });

  it('stays away when somebody pastes the text of a reply that was there', async () => {
    const it = await withComplaints();
    await reply(it, 'reply-1', 20);
    await say(it, owner, true);
    const text = { text: 'We will see.' };
    const pasted = await it.ask(owner, 'PUT', url('replies/reply-1/text'), text);
    expect(pasted.statusCode).toBe(200);
    expect((await one(it)).complaintPutAway).toBe(true);
  });

  it('is not put away when what is stored about it is damaged', async () => {
    const it = await withComplaints();
    for (const about of ['', '{', 'null', '[]', '{"stands":5}', '{"replies":"marker"}']) {
      await it.requests.putAway(ZOE, COMPANY, about);
      expect((await one(it)).toDo, about).toBe('complain');
      expect(await toDo(it), about).toEqual(['Company a', 'Company b']);
    }
    expect((await say(it, owner, true)).statusCode).toBe(204);
    expect(await toDo(it)).toEqual(['Company b']);
  });

  it('hides nothing else that there is to do', async () => {
    const it = await withComplaints();
    await say(it, owner, true);
    await stored(it, noResult({ state: 'form', via: 'form' }));
    expect((await one(it)).toDo).toBe('fill-in-form');
  });

  it.each<[string, Partial<KnownRequest>]>([
    ['still has time', { remindedAt: new Date('2026-12-20T09:00:00Z') }],
    ['did what was asked', { state: 'done' }],
    ['wants an identity document', { state: 'id_wall', via: 'form' }],
  ])('is none where the company %s', async (_case, more) => {
    const it = await withComplaints();
    await stored(it, noResult(more));
    const answer = await say(it, owner, true);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ reason: 'changed-since' });
    expect((await it.requests.listPutAway(ZOE)).size).toBe(0);
  });

  it('says so when the request cannot be read', async () => {
    const it = await withComplaints();
    it.requests.damage(ZOE, 'request', COMPANY);
    const answer = await say(it, owner, true);
    expect(answer.statusCode).toBe(409);
    expect(answer.json()).toMatchObject({ reason: 'unreadable' });
  });

  it('[isolation-rule-2] is for the owner and for helpers who may manage', async () => {
    const it = await withComplaints();
    for (const [who, status] of [
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      expect((await say(it, who, true)).statusCode).toBe(status);
      expect(await toDo(it)).toContain('Company a');
    }
    expect((await say(it, manager, true)).statusCode).toBe(204);
    // Everybody who may see the person sees the same.
    for (const who of [owner, manager, viewer]) {
      expect(await toDo(it, who)).toEqual(['Company b']);
      expect((await one(it, who)).complaintPutAway).toBe(true);
    }
    for (const who of [viewer, stranger, admin]) await say(it, who, false);
    expect(await toDo(it)).toEqual(['Company b']);
    expect((await say(it, manager, false)).statusCode).toBe(204);
    expect(await toDo(it)).toEqual(['Company a', 'Company b']);
  });

  it('[isolation-rule-2] asks who it is itself, and does not rely on the route', async () => {
    const it = await withComplaints();
    for (const [who, reason] of [
      [viewer, 'insufficient_right'],
      [stranger, 'no_access'],
      [admin, 'no_access'],
    ] as const) {
      const { requestAnswers } = it;
      expect(await requestAnswers.putComplaintAway(who, ZOE, COMPANY, true)).toEqual({
        ok: false,
        reason,
      });
    }
    expect((await it.requests.listPutAway(ZOE)).size).toBe(0);
  });

  it('[isolation-rule-2] is not found where there is no such request or person', async () => {
    const it = await withComplaints();
    for (const isPutAway of [true, false]) {
      expect((await say(it, owner, isPutAway, 'req-000000ff')).statusCode).toBe(404);
      expect((await say(it, owner, isPutAway, 'not%20one')).statusCode).toBe(404);
      expect((await say(it, owner, isPutAway, COMPANY, NOBODY)).statusCode).toBe(404);
    }
  });
});
