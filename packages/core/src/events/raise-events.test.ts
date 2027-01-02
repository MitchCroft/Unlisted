import { messagesCast, messagesSetup as world } from '@unlisted/testing';
import { UnreadableReplyError } from '../ports/reply-repository.js';
import { describe, expect, it } from 'vitest';
import { asJobId } from '../ids.js';
import { EVENT_SEVERITY, EventError, type EventKind, type EventPayload } from './events.js';
import type { Happened } from './raise-events.js';

const { ann, ben, manager, nobody, olive, ref, stranger, viewer, admin, MARKER, START } =
  messagesCast;
const [jobOne, jobTwo] = [asJobId('job-1'), asJobId('job-2')];

const replied = (...numbers: number[]) =>
  ({ kind: 'reply_received', payload: { requests: numbers.map(ref) } }) as const;
const damaged = () => new UnreadableReplyError(ann, 'person_access.rights');

describe('[notify-inbox] an event that is raised', () => {
  it('is in the message centre of the owner, unread, with what it is about', async () => {
    const { events, messages } = world();
    await events.raise(ann, jobOne, [replied(1, 2)]);
    expect(await messages.list(olive)).toEqual({
      messages: [
        {
          id: 'id-1',
          personId: ann,
          kind: 'reply_received',
          payload: { requests: [ref(1), ref(2)] },
          occurredAt: START,
          isRead: false,
        },
      ],
      damaged: [],
      unread: 1,
      newest: { id: 'id-1', occurredAt: START },
      after: undefined,
    });
  });

  it('gets there whatever its kind is, and with every channel off or failing', async () => {
    const { events, inboxOf, connect, channel, timers } = world();
    await connect(olive, 'off', { isEnabled: false });
    await connect(olive, 'failing');
    channel.fail('refused');
    const about: Partial<Record<EventKind, EventPayload>> = {
      letters_ready: { firstLetters: [ref(1)] },
      action_needed: { identity: [ref(1)] },
      batch_sent: { firstLetters: [ref(1)] },
      credentials_failed: {},
      job_failed: {},
      weekly_digest: {},
    };
    const isForPeople = (kind: string): kind is Happened['kind'] => kind !== 'work_on_hold';
    const kinds = Object.keys(EVENT_SEVERITY).filter(isForPeople);
    await events.raise(
      ann,
      jobOne,
      kinds.map((kind) => ({ kind, payload: about[kind] ?? { requests: [ref(1)] } })),
    );
    await timers.advance(60_000);
    expect(await inboxOf(olive)).toHaveLength(kinds.length);
  });

  it('does nothing for a person who is not there any more', async () => {
    const { events, inboxOf, logger } = world();
    await events.raise(nobody, jobOne, [replied(1)]);
    expect(await inboxOf(olive)).toEqual([]);
    expect(logger.entries).toEqual([]);
  });

  it('fails with the error of the database when it cannot be saved', async () => {
    const { events, repository } = world();
    const error = new Error('the disk is full');
    repository.add = () => Promise.reject(error);
    await expect(events.raise(ann, jobOne, [replied(1)])).rejects.toBe(error);
  });
});

describe('[notify-routing] who is told of an event', () => {
  it('is the owner and everybody who may manage the person, and nobody else', async () => {
    const { events, inboxOf, connect, channel, outside } = world();
    for (const who of [olive, manager, viewer, stranger, admin]) await connect(who, who.accountId);
    await events.raise(ann, jobOne, [{ kind: 'job_failed', payload: {} }]);
    await outside.settled();
    expect(await inboxOf(olive)).toEqual(['id-1']);
    expect(await inboxOf(manager)).toEqual(['id-1']);
    for (const who of [viewer, stranger, admin]) expect(await inboxOf(who)).toEqual([]);
    expect(channel.sent.map(({ target }) => target.settings['address'])).toEqual([
      'https://account-manager.example.org',
      'https://account-olive.example.org',
    ]);
  });

  it('is told outside only while the account is not disabled, and finds it later', async () => {
    const { events, inboxOf, connect, channel, outside, setStatus } = world();
    await connect(olive, 'one');
    setStatus(olive, 'disabled');
    await events.raise(ann, jobOne, [{ kind: 'job_failed', payload: {} }]);
    await outside.settled();
    expect(channel.sent).toEqual([]);
    expect(await inboxOf(olive)).toEqual([]);
    setStatus(olive, 'active');
    expect(await inboxOf(olive)).toEqual(['id-1']);
  });

  it('loses nothing when nobody can tell whether somebody may see the person', async () => {
    const { events, inboxOf, connect, channel, outside, accessRepository, logger } = world();
    for (const who of [olive, manager, viewer]) await connect(who, who.accountId);
    for (const { accountId } of [manager, viewer]) {
      accessRepository.damage.set(`${ann} ${accountId}`, damaged());
    }
    const failed = { kind: 'job_failed', payload: {} } as const;
    await events.raise(ann, jobOne, [failed]);
    await events.raise(ann, jobTwo, [failed]);
    await outside.settled();
    expect(await inboxOf(olive)).toEqual(['id-2', 'id-1']);
    expect(await inboxOf(manager)).toEqual([]);
    expect(channel.sent).toHaveLength(2);
    const entries = logger.entries.filter(({ message }) => message.includes('who is told'));
    expect(entries).toEqual([
      expect.objectContaining({
        level: 'error',
        fields: expect.objectContaining({
          personId: ann,
          code: 'UNREADABLE_VALUE',
          column: 'person_access.rights',
        }) as unknown,
      }),
    ]);

    // Once it is repaired, the one who may see the person has the messages.
    accessRepository.damage.clear();
    expect(await inboxOf(manager)).toEqual(['id-2', 'id-1']);
    expect(await inboxOf(stranger)).toEqual([]);
  });

  it('says in the log that nobody was told', async () => {
    const { events, repository, logger } = world();
    repository.accountsNear = () => Promise.resolve([]);
    await events.raise(ann, jobOne, [replied(1)]);
    expect(logger.entries).toEqual([
      expect.objectContaining({ level: 'error', fields: { personId: ann } }),
    ]);
  });
});

describe('[notify-dedup] events of one job', () => {
  it('are one message for each kind, however many times it is raised', async () => {
    const { events, messages, inboxOf } = world();
    await events.raise(ann, jobOne, [
      replied(1),
      { kind: 'action_needed', payload: { unclear: [ref(4)] } },
      replied(2, 3),
      { kind: 'action_needed', payload: { identity: [ref(5)] } },
    ]);
    await events.raise(ann, jobOne, [replied(3, 2)]);
    expect(await inboxOf(olive)).toHaveLength(2);
    const list = (await messages.list(olive))?.messages;
    expect(list?.find(({ kind }) => kind === 'reply_received')?.payload).toEqual({
      requests: [ref(1), ref(2), ref(3)],
    });
    expect(list?.find(({ kind }) => kind === 'action_needed')?.payload).toEqual({
      unclear: [ref(4)],
      identity: [ref(5)],
    });
  });

  it('give one message outside, also when a burst is raised one by one', async () => {
    const { events, connect, channel, outside } = world();
    await connect(olive, 'one', { kinds: ['reply_received'] });
    await events.raise(ann, jobOne, [replied(1), replied(2), replied(3)]);
    for (const number of [4, 5, 6]) await events.raise(ann, jobOne, [replied(number)]);
    await outside.settled();
    expect(channel.sent.map(({ message }) => message.text)).toEqual([
      '3 replies came, and they need nothing from you.',
    ]);
    await events.raise(ann, jobTwo, [replied(7)]);
    await outside.settled();
    expect(channel.sent).toHaveLength(2);
  });

  it('are apart for each person and each job, and without a job always', async () => {
    const { events, inboxOf } = world();
    await events.raise(ann, jobOne, [replied(1)]);
    await events.raise(ann, jobTwo, [replied(1)]);
    await events.raise(ben, jobOne, [replied(1)]);
    await events.raise(ann, undefined, [{ kind: 'weekly_digest', payload: {} }]);
    await events.raise(ann, undefined, [{ kind: 'weekly_digest', payload: {} }]);
    expect(await inboxOf(olive)).toHaveLength(4);
    expect(await inboxOf(stranger)).toHaveLength(1);
  });

  it('make the message unread again only when there is more in it', async () => {
    const { events, messages, clock } = world();
    await events.raise(ann, jobOne, [replied(1)]);
    const isRead = async () => (await messages.list(olive))?.messages[0]?.isRead;
    const [id] = (await messages.list(olive))?.messages.map((each) => each.id) ?? [];
    if (id === undefined) throw new Error('Expected a message');
    await messages.open(olive, id);
    clock.advanceMs(60_000);
    await events.raise(ann, jobOne, [replied(1)]);
    expect(await isRead()).toBe(true);
    await events.raise(ann, jobOne, [replied(1, 2)]);
    expect(await isRead()).toBe(false);
    expect((await messages.list(olive))?.messages[0]?.occurredAt).toEqual(clock.now());
  });
});

describe('[notify-routing] a helper who may only look by now', () => {
  it('gets no message from before back as unread', async () => {
    const { events, messages, accessRepository } = world();
    await events.raise(ann, jobOne, [replied(1)]);
    const id = (await messages.list(manager))?.messages[0]?.id;
    if (id === undefined) throw new Error('Expected a message');
    for (const who of [olive, manager]) await messages.open(who, id);
    accessRepository.grant(ann, manager.accountId, 'view');
    await events.raise(ann, jobOne, [replied(2)]);
    expect((await messages.list(manager))?.unread).toBe(0);
    expect((await messages.list(olive))?.unread).toBe(1);
  });
});

describe('[notify-privacy] an event with something personal in it', () => {
  it('is refused before anything is saved, and says nothing of it', async () => {
    const { events, inboxOf, logger, channel, connect } = world();
    await connect(olive, 'one');
    const bad = { kind: 'action_needed', payload: { unclear: [MARKER], text: MARKER } } as unknown;
    const raised = events.raise(ann, jobOne, [replied(1), bad as ReturnType<typeof replied>]);
    await expect(raised).rejects.toBeInstanceOf(EventError);
    await expect(raised).rejects.not.toThrow(MARKER);
    expect(await inboxOf(olive)).toEqual([]);
    expect(channel.sent).toEqual([]);
    expect(logger.contains(MARKER)).toBe(false);
  });
});
