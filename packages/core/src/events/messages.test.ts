import {
  messagesCast,
  messagesSetup as world,
  type MessagesSetup as World,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../access/authorise.js';
import { asEventId, asJobId } from '../ids.js';
import type { MessagePage } from '../ports/event-repository.js';
import { UnreadableReplyError } from '../ports/reply-repository.js';

const { START, admin, ann, ben, manager, olive, ref, stranger, viewer } = messagesCast;
const [jobOne, jobTwo] = [asJobId('job-1'), asJobId('job-2')];

const [first, second, third] = ['id-1', 'id-2', 'id-3'].map(asEventId) as [
  ReturnType<typeof asEventId>,
  ReturnType<typeof asEventId>,
  ReturnType<typeof asEventId>,
];
/** Where a message stood on the screen. The second and the third came an hour after the first. */
const onScreen = (
  id: ReturnType<typeof asEventId>,
  occurredAt = new Date(START.getTime() + (id === first ? 0 : 3_600_000)),
) => ({ id, occurredAt });
const NOT_THERE = { ok: false, reason: 'no-such-message' };
const damaged = (place = 'person.owner_account_id') => new UnreadableReplyError(ann, place);

/** Two about Ann, an hour apart, and one about Ben. */
async function withThree(): Promise<World> {
  const it = world();
  const replied = { kind: 'reply_received', payload: { requests: [ref(1)] } } as const;
  await it.events.raise(ann, jobOne, [replied]);
  it.clock.advanceMs(3_600_000);
  await it.events.raise(ann, jobTwo, [replied]);
  await it.events.raise(ben, jobOne, [replied]);
  return it;
}

const unreadOf = async ({ messages }: World, who: Actor): Promise<readonly string[]> =>
  ((await messages.list(who, { onlyUnread: true }))?.messages ?? []).map(({ id }) => id);

describe('[isolation-rule-2] messages', () => {
  it('are only for the accounts that were told', async () => {
    const it = await withThree();
    expect(await it.inboxOf(olive)).toEqual([second, first]);
    expect(await it.inboxOf(manager)).toEqual([second, first]);
    expect(await it.inboxOf(stranger)).toEqual([third]);
    for (const who of [viewer, admin]) expect(await it.inboxOf(who)).toEqual([]);
  });

  it('are the same as none for everybody else', async () => {
    const it = await withThree();
    for (const who of [viewer, admin, stranger]) {
      for (const id of [first, asEventId('never-was'), asEventId('')]) {
        expect(await it.messages.open(who, id)).toEqual(NOT_THERE);
        expect(await it.messages.mark(who, id, 'read')).toEqual(NOT_THERE);
        expect(await it.messages.markAll(who, 'read', onScreen(id))).toEqual(NOT_THERE);
        expect(await it.messages.list(who, { after: onScreen(id) })).toBeUndefined();
      }
    }
    expect(await unreadOf(it, olive)).toEqual([second, first]);
    expect(await unreadOf(it, manager)).toEqual([second, first]);
  });

  it('are gone as soon as the access is taken back, and are not counted', async () => {
    const it = await withThree();
    it.accessRepository.revoke(ann, manager.accountId);
    expect(await it.messages.list(manager)).toEqual({
      messages: [],
      damaged: [],
      unread: 0,
      newest: undefined,
      after: undefined,
    });
    expect(await it.messages.open(manager, first)).toEqual(NOT_THERE);
    expect(await it.messages.mark(manager, first, 'read')).toEqual(NOT_THERE);
    expect(await it.messages.markAll(manager, 'read', onScreen(second))).toEqual(NOT_THERE);

    // Nothing was marked meanwhile, and whoever may see the person again has them again.
    it.accessRepository.grant(ann, manager.accountId, 'view');
    expect(await unreadOf(it, manager)).toEqual([second, first]);
    expect(await it.messages.open(manager, first)).toMatchObject({ ok: true });
  });

  it('of others stay when nobody can tell who may see one person', async () => {
    const it = await withThree();
    it.accessRepository.grant(ben, olive.accountId, 'manage');
    await it.events.raise(ben, jobTwo, [{ kind: 'job_failed', payload: {} }]);
    it.accessRepository.damage.set(ann, damaged());
    for (let time = 0; time < 2; time += 1) {
      expect(await it.inboxOf(olive)).toEqual(['id-4']);
      expect(await it.messages.open(olive, first)).toEqual(NOT_THERE);
    }
    expect(it.logger.entries).toEqual([
      expect.objectContaining({
        level: 'error',
        fields: {
          personId: ann,
          error: 'UnreadableAccessError',
          code: 'UNREADABLE_VALUE',
          column: 'person.owner_account_id',
        },
      }),
    ]);
    it.accessRepository.damage.clear();
    expect(await it.inboxOf(olive)).toEqual(['id-4', second, first]);
    it.accessRepository.damage.set(ann, damaged());
    await it.inboxOf(olive);
    expect(it.logger.entries).toHaveLength(2);
  });

  it('are not hidden by an error that is no damage', async () => {
    const it = await withThree();
    const error = new Error('the database is away');
    it.accessRepository.damage.set(ann, error);
    await expect(it.messages.list(olive)).rejects.toBe(error);
    await expect(it.messages.open(olive, first)).rejects.toBe(error);
  });
});

describe('[notify-inbox] read and unread', () => {
  it('are counted for an account alone, without what it may not see any more', async () => {
    const it = await withThree();
    const counted = (who: Actor) => it.messages.unread(who);
    expect([await counted(olive), await counted(stranger), await counted(viewer)]).toEqual([
      2, 1, 0,
    ]);
    await it.messages.open(olive, first);
    expect([await counted(olive), await counted(manager)]).toEqual([1, 2]);
    it.accessRepository.revoke(ann, manager.accountId);
    expect(await counted(manager)).toBe(0);
  });

  it('changes when a message is opened, for that account alone', async () => {
    const it = await withThree();
    expect(await it.messages.open(olive, first)).toEqual({
      ok: true,
      message: {
        id: first,
        personId: ann,
        kind: 'reply_received',
        payload: { requests: [ref(1)] },
        occurredAt: START,
        isRead: true,
      },
    });
    expect(await unreadOf(it, olive)).toEqual([second]);
    expect(await unreadOf(it, manager)).toEqual([second, first]);
  });

  it('changes for one message at a time, in both directions', async () => {
    const it = await withThree();
    expect(await it.messages.mark(olive, second, 'read')).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual([first]);
    expect(await it.messages.mark(olive, second, 'unread')).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual([second, first]);
    expect((await it.messages.list(olive))?.unread).toBe(2);
  });

  it('changes for all at once, and not for what came after the list was shown', async () => {
    const it = await withThree();
    await it.events.raise(ann, undefined, [{ kind: 'job_failed', payload: {} }]);
    expect(await it.messages.markAll(olive, 'read', onScreen(second))).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual(['id-4']);
    expect(await it.messages.markAll(olive, 'unread', onScreen(second))).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual(['id-4', second, first]);
    expect(await unreadOf(it, stranger)).toEqual([third]);
  });
});

describe('[notify-inbox] a message to which something is added while the list is on the screen', () => {
  const HOUR = 3_600_000;
  const about = (...numbers: number[]) =>
    ({ kind: 'reply_received', payload: { requests: numbers.map(ref) } }) as const;

  it('stays unread when all are marked, and so does all that came since', async () => {
    const it = await withThree();
    const newest = (await it.messages.list(olive))?.newest;
    if (newest === undefined) throw new Error('Expected a message');
    expect(newest).toEqual(onScreen(second));
    it.clock.advanceMs(HOUR);
    await it.events.raise(ann, undefined, [{ kind: 'credentials_failed', payload: {} }]);
    it.clock.advanceMs(HOUR);
    await it.events.raise(ann, jobTwo, [about(2)]);
    expect(await it.messages.markAll(olive, 'read', newest)).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual([second, 'id-4']);
  });

  it('does not make the next page begin at the top again', async () => {
    const it = world();
    for (let number = 1; number <= 25; number += 1) {
      it.clock.advanceMs(60_000);
      await it.events.raise(ann, asJobId(`job-${String(number)}`), [about(1)]);
    }
    const page = await it.messages.list(olive);
    if (page?.after === undefined) throw new Error('Expected another page');
    expect(page.after.id).toBe('id-6');
    it.clock.advanceMs(60_000);
    await it.events.raise(ann, asJobId('job-6'), [about(2)]);
    const next = await it.messages.list(olive, { after: page.after });
    expect(next?.messages.map(({ id }) => id)).toEqual(['id-5', 'id-4', 'id-3', 'id-2', 'id-1']);
  });
});

describe('[isolation-rule-2] marking all messages', () => {
  it('leaves out older ones about a person whom the account may not see at the moment', async () => {
    const it = await withThree();
    it.accessRepository.grant(ben, olive.accountId, 'manage');
    await it.events.raise(ben, jobTwo, [{ kind: 'job_failed', payload: {} }]);
    it.clock.advanceMs(60_000);
    await it.events.raise(ann, undefined, [{ kind: 'job_failed', payload: {} }]);
    it.accessRepository.revoke(ben, olive.accountId);
    const newest = (await it.messages.list(olive))?.newest;
    if (newest === undefined) throw new Error('Expected a message');
    expect(await it.messages.markAll(olive, 'read', newest)).toEqual({ ok: true });
    it.accessRepository.grant(ben, olive.accountId, 'view');
    expect(await unreadOf(it, olive)).toEqual(['id-4']);
  });
});

describe('[notify-inbox] the list of messages', () => {
  it.each([new Date(NaN), new Date(8.64e15), new Date(-1)])(
    'takes no place at a time that no message can have (%#)',
    async (time) => {
      const it = await withThree();
      expect(await it.messages.list(olive, { after: onScreen(first, time) })).toBeUndefined();
      const marked = await it.messages.markAll(olive, 'read', onScreen(first, time));
      expect(marked).toEqual(NOT_THERE);
      expect(await unreadOf(it, olive)).toEqual([second, first]);
    },
  );

  it('comes in pages, each with where the next one begins', async () => {
    const { events, messages, clock } = world();
    for (let number = 1; number <= 45; number += 1) {
      clock.advanceMs(60_000);
      await events.raise(ann, undefined, [{ kind: 'job_failed', payload: {} }]);
    }
    const pages: number[] = [];
    const seen: string[] = [];
    let after: MessagePage['after'];
    do {
      const page = await messages.list(olive, after === undefined ? {} : { after });
      expect(page?.unread).toBe(45);
      pages.push(page?.messages.length ?? 0);
      seen.push(...(page?.messages ?? []).map(({ id }) => id));
      after = page?.after;
    } while (after !== undefined);
    expect(pages).toEqual([20, 20, 5]);
    expect(seen).toEqual(Array.from({ length: 45 }, (_, index) => `id-${String(45 - index)}`));
  });

  it('leaves out one that is damaged, says so, and keeps the others', async () => {
    const it = await withThree();
    it.repository.damage(second);
    const place = 'event.payload';
    for (let time = 0; time < 2; time += 1) {
      const list = await it.messages.list(olive);
      expect(list?.messages.map(({ id }) => id)).toEqual([first]);
      expect(list?.damaged).toEqual([{ id: second, place }]);
      expect(await it.messages.open(olive, second)).toEqual({ ok: false, reason: 'unreadable' });
    }
    expect(it.logger.entries.map(({ level, fields }) => [level, fields])).toEqual([
      ['error', { messages: 1, column: place }],
      ['error', { error: 'UnreadableMessageError', code: 'UNREADABLE_VALUE', column: place }],
    ]);
    // It can still be put away.
    expect(await it.messages.markAll(olive, 'read', onScreen(second))).toEqual({ ok: true });
    expect((await it.messages.list(olive))?.unread).toBe(0);
  });
});
