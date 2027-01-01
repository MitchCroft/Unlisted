import {
  UnclearMail,
  asJobId,
  asReplyId,
  asRequestRef,
  whyJobFailed,
  type PersonAnswer,
  type RepliesAnswer,
  type ReplyAnswer,
  type RunAnswer,
} from '@unlisted/core';
import { connect } from '../letters/letters-world.test-helper.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world,
  type World,
} from '../people/people-world.test-helper.js';

const URL = `/api/people/${ZOE}/reply-texts`;
/** Stands for what a company wrote. */
const MARKER = 'made-up-marker';

/** Zoe, with two replies whose texts are kept. */
async function withReplies(): Promise<World> {
  const it = await world();
  await it.addPerson();
  const at = new Date('2026-12-30T12:00:00Z');
  for (const id of ['r1', 'r2']) {
    const content = {
      ...{ sender: `${MARKER}@example.org`, subject: MARKER, text: MARKER },
      ...{ isCut: false, hasAttachments: false },
    };
    const about = { ref: asRequestRef('req-00000001'), kind: 'unclear', content } as const;
    await it.replies.add(ZOE, [
      {
        mailId: `<${id}@example.org>`,
        reply: { id: asReplyId(id), receivedAt: at, storedAt: at, ...about },
      },
    ]);
  }
  return it;
}
const chosen = async (it: World): Promise<string> =>
  (await it.ask(owner, 'GET', `/api/people/${ZOE}`)).json<PersonAnswer>().replyTexts;
const kept = async ({ replies }: World): Promise<readonly string[]> =>
  (await replies.list(ZOE)).replies.map(({ content }) => content);

describe('[reply-text] the three ways for the texts of replies', () => {
  it('are saved, and the page of the person has the choice', async () => {
    const it = await withReplies();
    expect(await chosen(it)).toBe('read-by-the-app');
    const response = await it.ask(owner, 'PUT', URL, { replyTexts: 'pasted' });
    expect([response.statusCode, response.json()]).toEqual([200, { replyTexts: 'pasted' }]);
    expect(await chosen(it)).toBe('pasted');
    expect(await kept(it)).toEqual(['kept', 'kept']);
    expect(it.written()).toMatchObject([
      { action: 'reply-storing-switched', details: { texts: 'pasted', deleted: 0 } },
    ]);
  });

  it('delete the texts with "nothing" only after a yes to how many there are', async () => {
    const it = await withReplies();
    for (const body of [{}, { deletes: 1 }]) {
      const response = await it.ask(owner, 'PUT', URL, { replyTexts: 'nothing', ...body });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        reason: 'confirm-delete-replies',
        details: { texts: 2 },
      });
    }
    expect(await kept(it)).toEqual(['kept', 'kept']);
    expect(it.written()).toEqual([]);

    const yes = await it.ask(owner, 'PUT', URL, { replyTexts: 'nothing', deletes: 2 });
    expect(yes.json()).toEqual({ replyTexts: 'nothing' });
    expect(await kept(it)).toEqual(['switched-off', 'switched-off']);
    expect(it.written()).toMatchObject([{ details: { texts: 'nothing', deleted: 2 } }]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('[isolation-rule-2] are only for the owner', async () => {
    const it = await withReplies();
    for (const [who, status] of [
      [manager, 403],
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      const body = { replyTexts: 'nothing', deletes: 2 };
      expect((await it.ask(who, 'PUT', URL, body)).statusCode).toBe(status);
    }
    expect(await kept(it)).toEqual(['kept', 'kept']);
    expect(await chosen(it)).toBe('read-by-the-app');
  });

  it('[failure-contract] count as "nothing" while the choice is damaged, until it is made again', async () => {
    const it = await withReplies();
    it.replies.damageChoice(ZOE);
    expect(await chosen(it)).toBe('nothing');
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { personId: ZOE, problemCode: 'JOB-08' } },
    ]);
    await it.ask(owner, 'PUT', URL, { replyTexts: 'read-by-the-app' });
    expect(await chosen(it)).toBe('read-by-the-app');
  });

  it.each([{}, { replyTexts: 'on' }, { replyTexts: 'nothing', deletes: -1 }, { replyTexts: null }])(
    'are not changed by %j',
    async (body) => {
      const it = await withReplies();
      expect((await it.ask(owner, 'PUT', URL, body)).statusCode).toBe(400);
      expect(await chosen(it)).toBe('read-by-the-app');
    },
  );
});

describe('[retention] how long the texts of replies are kept', () => {
  const KEPT_FOR = `${URL}/kept-for`;
  const keptFor = async (it: World): Promise<unknown> =>
    (await it.ask(owner, 'GET', `/api/people/${ZOE}`)).json<PersonAnswer>().textsKeptFor;
  /** Zoe, whose two texts came 31 days ago. */
  async function withOld(): Promise<World> {
    const it = await withReplies();
    const now = it.clock.now().getTime();
    it.clock.advanceMs(Date.parse('2026-12-30T12:00:00Z') - now + 31 * 24 * 60 * 60 * 1000);
    return it;
  }

  it('is saved, and the page of the person has it', async () => {
    const it = await withReplies();
    expect(await keptFor(it)).toBe(365);
    const longer = await it.ask(owner, 'PUT', KEPT_FOR, { keep: 'until-deleted' });
    expect([longer.statusCode, longer.json()]).toEqual([
      200,
      { textsKeptFor: 'until-deleted', older: 0 },
    ]);
    expect(await keptFor(it)).toBe('until-deleted');
    const days = await it.ask(owner, 'PUT', KEPT_FOR, { keep: 'for-days', days: 730 });
    expect([days.statusCode, days.json()]).toEqual([200, { textsKeptFor: 730, older: 0 }]);
    expect(await kept(it)).toEqual(['kept', 'kept']);
  });

  it('is shorter only after a yes to how many texts go', async () => {
    const it = await withOld();
    const body = { keep: 'for-days', days: 30 };
    for (const more of [{}, { deletes: 1 }]) {
      const response = await it.ask(owner, 'PUT', KEPT_FOR, { ...body, ...more });
      expect([response.statusCode, response.json()]).toMatchObject([
        409,
        { reason: 'confirm-delete-replies', details: { texts: 2 } },
      ]);
    }
    expect(await keptFor(it)).toBe(365);
    const yes = await it.ask(owner, 'PUT', KEPT_FOR, { ...body, deletes: 2 });
    expect(yes.json()).toEqual({
      ...{ textsKeptFor: 30, older: 2, stayUntil: '2027-02-02T12:00:00.000Z' },
    });
    expect(it.written()).toMatchObject([
      { action: 'reply-texts-time-chosen', details: { keep: 'for-days', days: 30, texts: 2 } },
    ]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('asks again for a longer one when a text that is there is older than that too', async () => {
    const it = await withOld();
    it.clock.advanceMs(169 * 24 * 60 * 60 * 1000);
    await it.ask(owner, 'PUT', KEPT_FOR, { keep: 'for-days', days: 30, deletes: 2 });
    const response = await it.ask(owner, 'PUT', KEPT_FOR, { keep: 'for-days', days: 91 });
    expect([response.statusCode, response.json()]).toMatchObject([
      409,
      { reason: 'confirm-delete-replies', details: { texts: 2 } },
    ]);
    expect(await keptFor(it)).toBe(30);
  });

  it('[isolation-rule-2] is only for the owner', async () => {
    const it = await withOld();
    for (const [who, status] of [
      [manager, 403],
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      const body = { keep: 'for-days', days: 30, deletes: 2 };
      expect((await it.ask(who, 'PUT', KEPT_FOR, body)).statusCode).toBe(status);
    }
    expect(await keptFor(it)).toBe(365);
  });

  it('[failure-contract] is not there while it is damaged, until somebody chooses again', async () => {
    const it = await withReplies();
    it.replies.damageKeptFor(ZOE);
    expect(await keptFor(it)).toBeUndefined();
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { personId: ZOE, problemCode: 'JOB-11' } },
    ]);
    await it.ask(owner, 'PUT', KEPT_FOR, { keep: 'for-days', days: 365 });
    expect(await keptFor(it)).toBe(365);
  });

  it.each([
    {},
    { days: 30 },
    { keep: 'for-days' },
    { keep: 'for-days', days: 6 },
    { keep: 'for-days', days: 0 },
    { keep: 'for-days', days: 36_501 },
    { keep: 'for-days', days: 30.5 },
    { keep: 'for-days', days: '30 days' },
    { keep: 'for-days', days: null },
    { keep: 'until-deleted', days: 30 },
    { keep: 'for-days', days: 30, deletes: -1 },
  ])('is not changed by %j', async (body) => {
    const it = await withOld();
    expect((await it.ask(owner, 'PUT', KEPT_FOR, body)).statusCode).toBe(400);
    expect(await keptFor(it)).toBe(365);
  });
});

const REPLIES = `/api/people/${ZOE}/replies`;
const AT = '2026-12-30T12:00:00.000Z';
const body = async <T>(it: World, who = owner, path = ''): Promise<T> => {
  const response = await it.ask(who, 'GET', `${REPLIES}${path}`);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<T>();
};

describe('[replies] the list of replies', () => {
  it('has the newest first, what each is about, and no text', async () => {
    const it = await withReplies();
    const answer = await body<RepliesAnswer>(it);
    expect(answer).toEqual({
      replies: ['r2', 'r1'].map((id) => ({
        ...{ id, ref: 'req-00000001', company: 'req-00000001', kind: 'unclear', text: 'kept' },
        ...{ receivedAt: AT, isRead: false, waitsToBeRead: true },
      })),
      damagedReplies: 0,
      unclearMail: { count: 0 },
      choiceIsDamaged: false,
    });
    expect(JSON.stringify(answer)).not.toContain(MARKER);
  });

  it('has only those that wait to be read when that is asked', async () => {
    const it = await withReplies();
    expect((await it.ask(manager, 'POST', `${REPLIES}/r1/read`)).statusCode).toBe(204);
    const idsOf = async (path: string) =>
      (await body<RepliesAnswer>(it, viewer, path)).replies.map(({ id }) => id);
    expect(await idsOf('?show=to-read')).toEqual(['r2']);
    expect(await idsOf('')).toEqual(['r2', 'r1']);
    expect((await it.ask(owner, 'GET', `${REPLIES}?show=all`)).statusCode).toBe(400);
  });

  it('says how many cannot be read, and what the last look brought', async () => {
    const it = await withReplies();
    it.replies.damage(asReplyId('r1'));
    const jobId = asJobId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9b01');
    const at = new Date(AT);
    await it.jobRepository.add({
      ...{ id: jobId, personId: ZOE, kind: 'read_replies', arguments: {} },
      ...{ requestedBy: owner.accountId, createdAt: at },
    });
    await it.jobRepository.claimNext({ mark: 'mark', startedAt: at, except: [] });
    const end = { state: 'done', exitCode: 0, finishedAt: at } as const;
    await it.jobRepository.finish({ id: jobId, mark: 'mark' }, end);
    for (const [look, newReplies, outcome] of [
      [jobId, 0, 'There is no new reply.'],
      [jobId, 1, 'There is 1 new reply.'],
      [jobId, 2, 'There are 2 new replies.'],
      [asJobId('another'), 2, 'Unlisted has looked for replies.'],
    ] as const) {
      await it.looks.save(ZOE, {
        ...{ jobId: look, startedAt: at, gotToEnd: true, whyNot: undefined },
        ...{ newReplies, unclearMail: 0, hadMore: false },
      });
      const answer = await body<RepliesAnswer>(it);
      expect(answer).toMatchObject({ damagedReplies: 1, look: { outcome } });
      expect(answer.replies.map(({ id }) => id)).toEqual(['r2']);
    }
  });

  it('says when nobody can tell which way the texts get in', async () => {
    const it = await withReplies();
    it.replies.damageChoice(ZOE);
    expect(await body<RepliesAnswer>(it)).toMatchObject({ choiceIsDamaged: true });
  });

  it('[isolation-rule-6] has the subjects of other mail for the owner only, and their number for all', async () => {
    const subjects = vi.spyOn(UnclearMail.prototype, 'of').mockReturnValue([MARKER]);
    try {
      const it = await withReplies();
      await it.looks.save(ZOE, {
        ...{ jobId: asJobId('look-1'), startedAt: new Date(AT), gotToEnd: true },
        ...{ whyNot: undefined, newReplies: 2, unclearMail: 3, hadMore: false },
      });
      expect((await body<RepliesAnswer>(it)).unclearMail).toEqual({ count: 3, subjects: [MARKER] });
      expect(subjects).toHaveBeenCalledWith(ZOE, 'look-1');
      for (const who of [manager, viewer]) {
        const answer = await body<RepliesAnswer>(it, who);
        expect(answer.unclearMail).toEqual({ count: 3 });
        expect(JSON.stringify(answer)).not.toContain(MARKER);
      }
      expect(it.logger.contains(MARKER)).toBe(false);
    } finally {
      subjects.mockRestore();
    }
  });
});

describe('[replies] one reply', () => {
  it('has its text for whoever may see the person', async () => {
    const it = await withReplies();
    for (const who of [owner, manager, viewer]) {
      expect(await body<ReplyAnswer>(it, who, '/r1')).toMatchObject({
        ...{ id: 'r1', text: 'kept', isRead: false },
        content: { text: MARKER, subject: MARKER },
      });
    }
  });

  it('[isolation-rule-6] has no text for a helper when it can be about anything', async () => {
    const it = await withReplies();
    it.replies.makeForOwnerOnly(asReplyId('r1'));
    // The owner gets why as well: nothing but the text says that it belongs here.
    expect(await body<ReplyAnswer>(it, owner, '/r1')).toMatchObject({
      ...{ text: 'kept', content: { sender: `${MARKER}@example.org`, text: MARKER } },
      namedOnlyInText: true,
    });
    expect(await body<ReplyAnswer>(it, owner, '/r2')).not.toHaveProperty('namedOnlyInText');
    const request = `/api/people/${ZOE}/requests/req-00000001`;
    for (const who of [manager, viewer]) {
      const answers = [
        await body(it, who, '/r1'),
        (await body<RepliesAnswer>(it, who)).replies.find(({ id }) => id === 'r1'),
      ];
      for (const answer of answers) expect(answer).toMatchObject({ text: 'for-owner-only' });
      const marked = await it.ask(who, 'POST', `${REPLIES}/r1/read`);
      expect(marked.body).not.toContain(MARKER);
      expect(JSON.stringify(answers)).not.toContain(MARKER);
      expect((await it.ask(who, 'GET', request)).body).not.toContain(MARKER);
    }
  });

  it('does not say about a pasted text what is true only of a mail', async () => {
    const it = await withReplies();
    it.replies.makeForOwnerOnly(asReplyId('r1'));
    await it.replies.chooseReplyTexts(ZOE, 'nothing', 2);
    await it.replies.chooseReplyTexts(ZOE, 'pasted', 0);
    const pasted = await it.ask(owner, 'PUT', `${REPLIES}/r1/text`, { text: MARKER });
    expect(pasted.statusCode).toBe(200);
    const answer = await body<ReplyAnswer>(it, owner, '/r1');
    expect(answer).toMatchObject({ text: 'pasted', content: { text: MARKER } });
    expect(answer).not.toHaveProperty('namedOnlyInText');
    expect(await body(it, viewer, '/r1')).toMatchObject({ text: 'for-owner-only' });
  });

  it('is not found under another id, or for somebody else', async () => {
    const it = await withReplies();
    for (const [who, id, method, path] of [
      [owner, 'r9', 'GET', ''],
      [owner, 'r9', 'POST', '/read'],
      [stranger, 'r1', 'GET', ''],
      [stranger, 'r1', 'POST', '/read'],
      [admin, 'r1', 'GET', ''],
    ] as const) {
      const response = await it.ask(who, method, `${REPLIES}/${id}${path}`);
      expect(response.statusCode).toBe(404);
      expect(response.body).not.toContain(MARKER);
    }
    expect((await it.ask(viewer, 'POST', `${REPLIES}/r1/read`)).statusCode).toBe(403);
    it.replies.damage(asReplyId('r1'));
    const response = await it.ask(owner, 'GET', `${REPLIES}/r1`);
    expect([response.statusCode, response.json()]).toMatchObject([409, { reason: 'unreadable' }]);
  });
});

describe('[replies] "Check now"', () => {
  const look = (it: World, who = owner) => it.ask(who, 'POST', `${REPLIES}/look`);
  async function ready(): Promise<World> {
    const it = await withReplies();
    await it.people.noteSetUpFinished(ZOE);
    await connect(it);
    return it;
  }

  it('puts one look into the queue, also when it is pressed twice at once', async () => {
    const it = await ready();
    const answers = await Promise.all([look(it), look(it, manager), look(it)]);
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([202, 202, 202]);
    expect(new Set(answers.map((each) => each.json<RunAnswer>().id)).size).toBe(1);
    expect(it.jobRepository.queued).toMatchObject([{ kind: 'read_replies', arguments: {} }]);
    expect(answers[0].json()).toMatchObject({ kind: 'read_replies', state: 'queued' });
    expect((await body<RepliesAnswer>(it)).look).toEqual(answers[0].json());
  });

  it.each([
    ['mailbox-stops-reading', 'RECORD-01'],
    ['server-not-usable', 'MAILBOX-10'],
  ] as const)(
    'gives back the one that is on, and starts another one after %s',
    async (failure, code) => {
      const it = await ready();
      const { id } = (await look(it)).json<RunAnswer>();
      await it.jobRepository.claimNext({ mark: 'mark', startedAt: new Date(AT), except: [] });
      expect((await look(it)).json()).toMatchObject({ id, state: 'running' });
      await it.jobRepository.finish(
        { id: asJobId(id), mark: 'mark' },
        {
          ...{ state: 'failed', failure, exitCode: undefined },
          finishedAt: new Date(AT),
        },
      );
      expect((await body<RepliesAnswer>(it)).look).toMatchObject({
        ...{ id, state: 'failed', problemCode: code },
        outcome: whyJobFailed(failure),
      });
      expect((await look(it)).json<RunAnswer>().id).not.toBe(id);
      expect(it.jobRepository.queued).toHaveLength(2);
    },
  );

  it('[abuse-limits] says how long to wait after too many', async () => {
    const it = await ready();
    for (let count = 0; count < 3; count += 1) {
      expect((await look(it)).statusCode).toBe(202);
      const [job] = it.jobRepository.queued.slice(-1);
      await it.jobRepository.claimNext({ mark: 'mark', startedAt: new Date(AT), except: [] });
      await it.jobRepository.finish(
        { id: job?.id ?? asJobId(''), mark: 'mark' },
        { state: 'done', exitCode: 0, finishedAt: new Date(AT) },
      );
    }
    const response = await look(it);
    expect([response.statusCode, response.headers['retry-after']]).toEqual([429, '1200']);
    expect(response.json()).toMatchObject({ reason: 'wait', details: { seconds: 1200 } });
  });

  it('is refused before the set-up is finished, and without a mailbox that passed its test', async () => {
    const it = await withReplies();
    await connect(it);
    expect((await look(it)).json()).toMatchObject({ reason: 'set-up-not-finished' });
    await it.people.noteSetUpFinished(ZOE);
    await it.credentialRepository.removeMailConnection(ZOE, 'mailbox-1');
    expect((await look(it)).json()).toMatchObject({ reason: 'mailbox-not-ready' });
    await connect(it, { lastTest: undefined });
    const response = await look(it);
    expect([response.statusCode, response.json()]).toMatchObject([
      409,
      { reason: 'mailbox-not-ready' },
    ]);
    it.people.makeUnreadable(ZOE);
    expect((await look(it)).json()).toMatchObject({ reason: 'unreadable' });
    expect(it.jobRepository.queued).toEqual([]);
  });

  it('[isolation-rule-2] is for whoever may manage the person', async () => {
    const it = await ready();
    for (const [who, status] of [
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      expect((await look(it, who)).statusCode).toBe(status);
    }
    expect(it.jobRepository.queued).toEqual([]);
    expect((await look(it, manager)).statusCode).toBe(202);
  });
});
