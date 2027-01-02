import {
  asEventId,
  asJobId,
  asRequestRef,
  newEvent,
  type Actor,
  type ErrorAnswer,
  type EventKind,
  type EventPayload,
  type KnownRequest,
  type MessageAnswer,
  type MessagesAnswer,
} from '@unlisted/core';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world as startWorld,
  type World,
} from '../people/people-world.test-helper.js';

/** All data is synthetic. */

const at = (minute: number): Date => new Date(Date.UTC(2026, 11, 29, 8, minute));
const ref = (digit: string) => asRequestRef(`req-0000000${digit}`);
const id = (number: number): string =>
  `7c1f0000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const request = (digit: string, more: Partial<KnownRequest>): KnownRequest => ({
  ...{ ref: ref(digit), brokerKey: `company-${digit}`, brokerName: `Company ${digit}` },
  ...{ ownPhoneCompany: false, state: 'sent', via: 'email', law: 'uk_gdpr' },
  ...{ sentAt: at(0), dueAt: new Date(Date.UTC(2027, 0, 28)), answer: 'not_sent' },
  ...{ reminder: 'not_written', sendRefused: false, byHandOnly: false, log: [] },
  ...more,
});

let world: World;
beforeEach(async () => {
  world = await startWorld();
  await world.addPerson();
  world.events.addPerson(ZOE);
});

/** An event that these accounts were told of. */
async function tell(
  number: number,
  kind: EventKind,
  payload: EventPayload = {},
  to: readonly Actor[] = [owner],
): Promise<void> {
  const event = newEvent(kind, ZOE, at(number), payload);
  const added = await world.events.add(
    { ...event, id: asEventId(id(number)), jobId: asJobId(`job-${String(number)}`) },
    to.map(({ accountId }) => accountId),
  );
  expect(added?.isNew).toBe(true);
}
const list = async (who: Actor = owner, query = '') =>
  (await world.ask(who, 'GET', `/api/messages${query}`)).json<MessagesAnswer>();
const unread = async (who: Actor = owner) =>
  (await world.ask(who, 'GET', '/api/messages/unread')).json<{ unread: number }>().unread;
const idsOf = ({ messages }: MessagesAnswer): readonly string[] => messages.map((its) => its.id);

describe('[notify-inbox] the message centre over HTTP', () => {
  it('says whom a message is about, which companies, and where something is still to do', async () => {
    const changed = [request('1', { state: 'needs_identity' }), request('2', {})];
    await world.folderDetails.noteVersion(ZOE, 1);
    const version = (await world.requests.load(ZOE))?.version ?? '';
    const changes = { readAt: at(0), readFrom: undefined, removed: [], waiting: [], sent: [] };
    expect(await world.requests.save(ZOE, version, { ...changes, changed })).toBe(true);
    await tell(1, 'action_needed', { identity: [ref('1')], forms: [ref('2'), ref('3')] });
    expect((await list()).messages).toEqual([
      {
        id: id(1),
        personId: ZOE,
        personName: 'Zoe',
        kind: 'action_needed',
        severity: 'warning',
        at: at(1).toISOString(),
        isRead: false,
        requests: expect.arrayContaining([
          { ref: ref('1'), company: 'Company 1', about: 'identity', isOpen: true },
          { ref: ref('2'), company: 'Company 2', about: 'forms', isOpen: false },
        ]) as unknown,
        unnamed: 1,
      },
    ]);
  });

  it('says why a job failed, in the words that the other pages have', async () => {
    await tell(1, 'job_failed', { reason: 'not-allowed' });
    await tell(2, 'job_failed');
    const [without, its] = (await list()).messages;
    expect(its?.why).toMatch(/\.$/);
    expect(without?.why).toMatch(/\.$/);
    expect(its?.why).not.toBe(without?.why);
  });

  it('[schedule] asks nobody to start again what the app began by itself', async () => {
    await tell(1, 'job_failed', { reason: 'cut-off' });
    await tell(2, 'job_failed', { reason: 'cut-off', byItself: true });
    const [round, its] = (await list()).messages;
    expect(its?.why).toContain('Start it again');
    expect(round?.why).toContain('daily round');
    expect(round?.why).not.toContain('Start it again');
  });

  it('comes 20 at a time, newest first, with the number of all that nobody has read', async () => {
    for (let number = 1; number <= 23; number += 1) await tell(number, 'credentials_failed');
    const first = await list();
    expect(idsOf(first)).toEqual(Array.from({ length: 20 }, (_, index) => id(23 - index)));
    expect([first.unread, await unread()]).toEqual([23, 23]);
    expect(first.newest).toEqual({ id: id(23), at: at(23).toISOString() });
    const { after } = first;
    const next = await list(owner, `?after=${after?.id ?? ''}&afterTime=${after?.at ?? ''}`);
    expect(idsOf(next)).toEqual([id(3), id(2), id(1)]);
    expect(next.after).toBeUndefined();
  });

  it('is read once it is opened, and can be unread again, which finishes nothing', async () => {
    await tell(1, 'credentials_failed');
    await tell(2, 'credentials_failed');
    const opened = await world.ask(owner, 'POST', `/api/messages/${id(1)}/open`);
    expect(opened.json<MessageAnswer>()).toMatchObject({ id: id(1), isRead: true });
    expect(idsOf(await list(owner, '?show=unread'))).toEqual([id(2)]);
    const marked = await world.ask(owner, 'PUT', `/api/messages/${id(1)}`, { as: 'unread' });
    expect(marked.statusCode).toBe(204);
    expect(await unread()).toBe(2);
  });

  it('marks all that were on the screen, and not one that came since', async () => {
    await tell(1, 'credentials_failed');
    await tell(2, 'credentials_failed');
    const { newest } = await list();
    await tell(3, 'credentials_failed');
    const all = await world.ask(owner, 'PUT', '/api/messages', { as: 'read', newest });
    expect(all.statusCode).toBe(204);
    expect(idsOf(await list(owner, '?show=unread'))).toEqual([id(3)]);
  });

  it.each([
    ['a place that is not there', `?after=${id(9)}&afterTime=${at(1).toISOString()}`],
    ['a time that is none', `?after=${id(1)}&afterTime=soon`],
  ])('asks to begin again for %s', async (_what, query) => {
    await tell(1, 'credentials_failed');
    const answer = await world.ask(owner, 'GET', `/api/messages${query}`);
    expect([answer.statusCode, answer.json<ErrorAnswer>().reason]).toEqual([409, 'changed-since']);
    const newest = { id: id(9), at: at(1).toISOString() };
    const all = await world.ask(owner, 'PUT', '/api/messages', { as: 'read', newest });
    expect(all.statusCode).toBe(404);
    expect(await unread()).toBe(1);
  });

  it('names whom the work of is on hold for an admin, who sees nothing else of them', async () => {
    await tell(1, 'work_on_hold', {}, [admin]);
    await tell(2, 'credentials_failed', {}, [admin]);
    const { messages, unread: count } = await list(admin);
    expect(messages).toMatchObject([{ kind: 'work_on_hold', personName: 'Zoe', requests: [] }]);
    expect(count).toBe(1);
  });

  it('shows the rest when one cannot be read, and says so for that one', async () => {
    await tell(1, 'credentials_failed');
    await tell(2, 'credentials_failed');
    world.events.damage(asEventId(id(1)));
    const all = await list();
    expect([idsOf(all), all.damaged]).toEqual([[id(2)], 1]);
    const opened = await world.ask(owner, 'POST', `/api/messages/${id(1)}/open`);
    expect([opened.statusCode, opened.json<ErrorAnswer>().reason]).toEqual([409, 'unreadable']);
  });
});

describe('[isolation-rule-2] the messages of an account', () => {
  it('are not there for another one, and cannot be marked by it', async () => {
    await tell(1, 'credentials_failed', {}, [owner, manager]);
    for (const who of [stranger, viewer, admin]) {
      expect(idsOf(await list(who))).toEqual([]);
      const newest = { id: id(1), at: at(1).toISOString() };
      const answers = [
        await world.ask(who, 'POST', `/api/messages/${id(1)}/open`),
        await world.ask(who, 'PUT', `/api/messages/${id(1)}`, { as: 'read' }),
        await world.ask(who, 'PUT', '/api/messages', { as: 'read', newest }),
      ];
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([404, 404, 404]);
    }
    await world.ask(manager, 'POST', `/api/messages/${id(1)}/open`);
    expect([await unread(manager), await unread()]).toEqual([0, 1]);
  });

  it('are gone as soon as the person is not shared any more', async () => {
    await tell(1, 'credentials_failed', {}, [manager]);
    expect(idsOf(await list(manager))).toEqual([id(1)]);
    world.people.revoke(ZOE, manager.accountId);
    expect([idsOf(await list(manager)), await unread(manager)]).toEqual([[], 0]);
  });
});
