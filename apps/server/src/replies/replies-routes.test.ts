import { asReplyId, asRequestRef, type PersonAnswer } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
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
