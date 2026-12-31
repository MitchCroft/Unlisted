import {
  messagesCast,
  messagesSetup as world,
  type MessagesSetup as World,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { Actor } from '../access/authorise.js';
import { asEventId, asJobId } from '../ids.js';
import { UnreadableReplyError } from '../ports/reply-repository.js';

const { START, admin, ann, ben, manager, olive, ref, stranger, viewer } = messagesCast;
const [jobOne, jobTwo] = [asJobId('job-1'), asJobId('job-2')];

const [first, second, third] = ['id-1', 'id-2', 'id-3'].map(asEventId) as [
  ReturnType<typeof asEventId>,
  ReturnType<typeof asEventId>,
  ReturnType<typeof asEventId>,
];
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
        expect(await it.messages.markAll(who, 'read', id)).toEqual(NOT_THERE);
        expect(await it.messages.list(who, { after: id })).toBeUndefined();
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
      after: undefined,
    });
    expect(await it.messages.open(manager, first)).toEqual(NOT_THERE);
    expect(await it.messages.mark(manager, first, 'read')).toEqual(NOT_THERE);
    expect(await it.messages.markAll(manager, 'read', second)).toEqual(NOT_THERE);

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
    expect(await it.messages.markAll(olive, 'read', second)).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual(['id-4']);
    expect(await it.messages.markAll(olive, 'unread', second)).toEqual({ ok: true });
    expect(await unreadOf(it, olive)).toEqual(['id-4', second, first]);
    expect(await unreadOf(it, stranger)).toEqual([third]);
  });
});

describe('[notify-inbox] the list of messages', () => {
  it('comes in pages, each with where the next one begins', async () => {
    const { events, messages, clock } = world();
    for (let number = 1; number <= 45; number += 1) {
      clock.advanceMs(60_000);
      await events.raise(ann, undefined, [{ kind: 'job_failed', payload: {} }]);
    }
    const pages: number[] = [];
    const seen: string[] = [];
    let after: ReturnType<typeof asEventId> | undefined;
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
    expect(await it.messages.markAll(olive, 'read', second)).toEqual({ ok: true });
    expect((await it.messages.list(olive))?.unread).toBe(0);
  });
});
