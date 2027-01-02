import { createHash } from 'node:crypto';
import {
  DatabaseError,
  UNREADABLE_VALUE,
  asAccountId,
  asAuditEntryId,
  asPersonId,
  asRequestRef,
  type Actor,
  type NewAuditEntry,
  type PersonId,
  type RefusedSignInsAnswer,
  type TrailAnswer,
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
import { AuditAnswers } from './audit-answers.js';

const YAN = asPersonId('0b7f0c52-9d38-4c3f-8f51-3f1f0d5c9a02');
const DAY_MS = 24 * 60 * 60 * 1000;
const trailOf = (personId: PersonId, after?: string) =>
  `/api/people/${personId}/trail${query(after)}`;
const own = (after?: string) => `/api/account/trail${query(after)}`;
/** The same random-looking id each time for an entry with this name. */
const idOf = (name: string) =>
  asAuditEntryId(
    createHash('sha256')
      .update(name)
      .digest('hex')
      .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5'),
  );
const idOfAccount = (name: string) => asAccountId(idOf(name));
const query = (after?: string) =>
  after === undefined ? '' : `?${new URLSearchParams({ after }).toString()}`;

type Entry = NewAuditEntry extends infer One
  ? One extends unknown
    ? Omit<One, 'id'>
    : never
  : never;

/** Adds an entry, each a second after the one before. */
async function add(it: World, name: string, entry: Entry): Promise<void> {
  it.clock.advanceMs(1_000);
  await it.audit.add({ id: idOf(name), ...entry });
}
const skipped = (personId: PersonId, ref = 'req-00000001'): Entry => ({
  ...{ personId, accountId: owner.accountId },
  ...{ action: 'letter-skipped', details: { request: ref } },
});
const login = (who: Actor): Entry => ({
  ...{ personId: undefined, accountId: who.accountId },
  ...{ action: 'login', details: {} },
});
const refusedTo = (who: Actor, times = 2, minutes = 5): Entry => ({
  ...{ personId: undefined, accountId: undefined, action: 'login-refused-to-account' },
  details: { account: who.accountId, why: 'wrong-password', times, minutes },
});
const refusedToNobody = (times: number): Entry => ({
  ...{ personId: undefined, accountId: undefined, action: 'login-refused' },
  details: { why: 'unknown-address', times, minutes: 5 },
});

async function get<Answer = TrailAnswer>(it: World, url: string, who = owner): Promise<Answer> {
  const response = await it.ask(who, 'GET', url);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Answer>();
}
const whats = ({ lines }: TrailAnswer) => lines.map(({ what }) => what?.action);

async function withPeople(): Promise<World> {
  const it = await world();
  await it.addPerson(ZOE);
  await it.addPerson(YAN, { owner: stranger.accountId });
  return it;
}

describe('[audit-trail] GET /api/people/:personId/trail', () => {
  it('says who did what, with names and without any id', async () => {
    const it = await withPeople();
    const version = (await it.requests.load(ZOE))?.version ?? '';
    await it.requests.save(ZOE, version, {
      ...{ readAt: it.clock.now(), readFrom: undefined, removed: [], waiting: [], sent: [] },
      changed: [
        {
          ...{ ref: asRequestRef('req-00000001'), brokerKey: 'lists', brokerName: 'Example Lists' },
          ...{ ownPhoneCompany: false, state: 'sent', via: 'email', answer: 'not_sent' },
          ...{ reminder: 'none', sendRefused: false, byHandOnly: false, log: [] },
        },
      ],
    });
    await add(it, 'e1', skipped(ZOE));
    await add(it, 'e2', skipped(ZOE, 'req-0000dead'));
    const sharing = { personId: ZOE, action: 'sharing-granted' } as const;
    await add(it, 'e3', {
      ...sharing,
      accountId: owner.accountId,
      details: { account: manager.accountId },
    });
    await add(it, 'e4', {
      personId: ZOE,
      accountId: manager.accountId,
      ...{ action: 'batch-approved', details: { letters: 12 } },
    });
    // The viewer has no account in this world, so it is as if it was deleted.
    await add(it, 'e5', {
      ...sharing,
      accountId: undefined,
      details: { account: viewer.accountId },
    });

    const response = await it.ask(owner, 'GET', trailOf(ZOE));
    const seconds = (ago: number) => new Date(it.clock.now().getTime() - ago * 1_000).toISOString();
    expect(response.json()).toEqual({
      lines: [
        {
          at: seconds(0),
          what: { action: 'sharing-granted', details: { account: { is: 'deleted' } } },
        },
        {
          at: seconds(1),
          by: { is: 'somebody', name: 'Max Example' },
          what: { action: 'batch-approved', details: { letters: 12 } },
        },
        {
          at: seconds(2),
          by: { is: 'you' },
          what: {
            action: 'sharing-granted',
            details: { account: { is: 'somebody', name: 'Max Example' } },
          },
        },
        {
          at: seconds(3),
          by: { is: 'you' },
          what: { action: 'letter-skipped', details: { request: {} } },
        },
        {
          at: seconds(4),
          by: { is: 'you' },
          what: { action: 'letter-skipped', details: { request: { company: 'Example Lists' } } },
        },
      ],
    });
    for (const id of [
      idOf('e1'),
      'req-',
      ZOE,
      owner.accountId,
      manager.accountId,
      viewer.accountId,
    ]) {
      expect(response.body).not.toContain(id);
    }
  });

  it('has no address of anybody, and no name of an admin', async () => {
    const it = await withPeople();
    for (const [who, displayName] of [
      [viewer, 'vic@example.org'],
      [admin, 'Ada Example'],
    ] as const) {
      await it.accounts.addLocal(
        {
          ...{ id: who.accountId, role: who.role, displayName, passwordHash: 'made-up' },
          ...{ email: 'vic@example.org', loginName: `${displayName}@example.org` },
          addressKnownBy: 'admin',
        },
        { id: idOf(displayName), ...login(who) },
      );
    }
    await add(it, 'e1', {
      ...{ personId: ZOE, accountId: viewer.accountId },
      ...{ action: 'sharing-revoked', details: { account: viewer.accountId } },
    });
    await add(it, 'e2', {
      ...{ personId: ZOE, accountId: admin.accountId },
      ...{ action: 'used-what-is-there', details: { problem: 'lost' } },
    });
    await add(it, 'e3', {
      ...{ personId: ZOE, accountId: idOfAccount('an admin who is gone') },
      ...{ action: 'used-what-is-there', details: { problem: 'lost' } },
    });
    const { lines } = await get(it, trailOf(ZOE));
    expect(lines.map(({ by }) => by)).toEqual(Array(3).fill({ is: 'somebody' }));
    expect(JSON.stringify(lines)).not.toMatch(/@|Ada/);
  });

  it('has 50 on a page, and each once over all pages', async () => {
    const it = await withPeople();
    for (let each = 0; each < 120; each += 1) await add(it, `e${String(each)}`, skipped(ZOE));
    const first = await get(it, trailOf(ZOE));
    await add(it, 'new', skipped(ZOE));
    const second = await get(it, trailOf(ZOE, first.next));
    const third = await get(it, trailOf(ZOE, second.next));
    expect([first, second, third].map(({ lines }) => lines.length)).toEqual([50, 50, 20]);
    expect(third.next).toBeUndefined();
    const times = [first, second, third].flatMap(({ lines }) => lines.map(({ at }) => at));
    expect(new Set(times).size).toBe(120);
    expect(times).toEqual(times.toSorted().reverse());
  });

  it('hides nothing because of one that is damaged or from another version, and logs it once', async () => {
    const it = await withPeople();
    for (const id of ['e1', 'e2', 'e3']) await add(it, id, skipped(ZOE));
    it.audit.damage(idOf('e2'));
    const at = (ago: number) => new Date(it.clock.now().getTime() - ago * 1_000).toISOString();
    for (const _ of [1, 2]) {
      const { lines } = await get(it, trailOf(ZOE));
      expect(lines).toHaveLength(3);
      expect(lines[1]).toEqual({ at: at(1) });
    }
    const logged = it.logger.entries.filter(({ message }) => message.includes('audit trail'));
    expect(logged).toMatchObject([
      { level: 'warn', fields: { entryId: idOf('e2'), column: 'audit_event.details' } },
    ]);
    expect(JSON.stringify(logged)).not.toContain('req-');
  });

  it('is there when an account in it is damaged, and not when the database does not answer', async () => {
    const it = await withPeople();
    await add(it, 'e1', { ...skipped(ZOE), accountId: manager.accountId });
    class Damaged extends DatabaseError {
      readonly code = UNREADABLE_VALUE;
      readonly place = 'account.status';
    }
    it.accounts.find = () => Promise.reject(new Damaged('made up'));
    expect((await get(it, trailOf(ZOE))).lines[0]?.by).toEqual({ is: 'somebody' });
    const logged = it.logger.entries.filter(({ message }) => message.includes('audit trail'));
    expect(logged).toMatchObject([{ fields: { entryId: idOf('e1'), column: 'account' } }]);
    it.accounts.find = () => Promise.reject(new Error('made up'));
    expect((await it.ask(owner, 'GET', trailOf(ZOE))).statusCode).toBe(500);
  });
});

describe('[isolation-rule-2] who sees the audit trail of a person', () => {
  it('is only the owner', async () => {
    const it = await withPeople();
    await add(it, 'zoe', skipped(ZOE));
    for (const helper of [manager, viewer]) {
      for (const after of [undefined, idOf('zoe'), 'made-up']) {
        const response = await it.ask(helper, 'GET', trailOf(ZOE, after));
        expect(response.statusCode).toBe(403);
        expect(response.json()).toMatchObject({ reason: 'only-the-owner' });
        expect(response.body).not.toContain('letter-skipped');
      }
    }
    const nobody = (await it.ask(stranger, 'GET', trailOf(NOBODY))).body;
    for (const who of [stranger, admin]) {
      for (const after of [undefined, idOf('zoe'), 'made-up']) {
        const response = await it.ask(who, 'GET', trailOf(ZOE, after));
        expect(response.statusCode).toBe(404);
        expect(response.body).toBe(nobody);
      }
    }
  });

  it('is nobody any more when the person is gone', async () => {
    const it = await withPeople();
    await add(it, 'gone', skipped(NOBODY));
    await add(it, 'zoe', skipped(ZOE));
    for (const after of [undefined, idOf('gone'), idOf('zoe')]) {
      expect((await it.ask(owner, 'GET', trailOf(NOBODY, after))).statusCode).toBe(404);
    }
  });

  it('goes on from no entry of anybody else, with the same answer as from a made-up one', async () => {
    const it = await withPeople();
    await add(it, 'zoe', skipped(ZOE));
    await add(it, 'yan', { ...skipped(YAN), accountId: stranger.accountId });
    await add(it, 'mine', login(owner));
    await add(it, 'strange', login(stranger));
    await add(it, 'refused', refusedToNobody(1));
    const missing = (await it.ask(owner, 'GET', trailOf(ZOE, 'made-up'))).body;
    for (const after of ['yan', 'mine', 'strange', 'refused', 'made-up']) {
      const response = await it.ask(owner, 'GET', trailOf(ZOE, idOf(after)));
      expect([response.statusCode, response.body]).toEqual([404, missing]);
    }
    for (const after of ['zoe', 'yan', 'strange', 'refused', 'made-up']) {
      const response = await it.ask(owner, 'GET', own(idOf(after)));
      expect([response.statusCode, response.body]).toEqual([404, missing]);
    }
    expect((await get(it, own(idOf('mine')))).lines).toEqual([]);
  });

  it.each(['page=2', `after=${'x'.repeat(101)}`, 'after=a&after=b', 'after='])(
    'never gets the first page for %s',
    async (given) => {
      const it = await withPeople();
      await add(it, 'zoe', skipped(ZOE));
      for (const url of [trailOf(ZOE), own()]) {
        const response = await it.ask(owner, 'GET', `${url}?${given}`);
        expect([400, 404]).toContain(response.statusCode);
      }
    },
  );
});

describe('[audit-trail] GET /api/account/trail', () => {
  it('[isolation-rule-2] has the sign-ins of whoever asks, and of nobody else', async () => {
    const it = await withPeople();
    await add(it, 'a', login(owner));
    await add(it, 'b', login(stranger));
    await add(it, 'c', refusedTo(owner, 7));
    await add(it, 'd', refusedTo(stranger));
    await add(it, 'e', refusedToNobody(9));
    await add(it, 'f', skipped(ZOE));
    await add(it, 'g', {
      ...{ personId: undefined, accountId: admin.accountId },
      ...{ action: 'account-disabled', details: { account: owner.accountId } },
    });
    const mine = await get(it, own());
    expect(mine.lines.slice(0, 3)).toMatchObject([
      {
        by: { is: 'deleted' },
        what: { action: 'account-disabled', details: { account: { is: 'you' } } },
      },
      {
        what: {
          action: 'login-refused-to-account',
          details: { account: { is: 'you' }, why: 'wrong-password', times: 7, minutes: 5 },
        },
      },
      { by: { is: 'you' }, what: { action: 'login' } },
    ]);
    expect(whats(await get(it, own(), stranger))).toEqual(['login-refused-to-account', 'login']);
    expect(whats(await get(it, own(), admin))).toEqual(['account-disabled']);
  });

  it('has a refused sign-in at the time of the first try, and not when it was written down', async () => {
    const it = await withPeople();
    const tried = it.clock.now().getTime();
    it.clock.advanceMs(60_000);
    await add(it, 'in', {
      ...{ personId: undefined, accountId: owner.accountId },
      ...{ action: 'login-with-password', details: {} },
    });
    it.clock.advanceMs(59 * 60_000 - 2_000);
    await add(it, 'refused', refusedTo(owner, 1, 60));
    const { lines } = await get(it, own());
    expect(lines.map(({ at, what }) => [what?.action, Date.parse(at ?? '') - tried])).toEqual([
      ['login-refused-to-account', 0],
      ['login-with-password', 61_000],
    ]);
  });

  it('still has a sign-in from before the app wrote down with what it was', async () => {
    const it = await withPeople();
    await add(it, 'old', login(owner));
    expect(whats(await get(it, own()))).toEqual(['login']);
  });

  it('[isolation-rule-2] has no name of anybody else who uses the app', async () => {
    const it = await withPeople();
    await add(it, 'a', {
      ...{ personId: undefined, accountId: manager.accountId },
      ...{ action: 'account-enabled', details: { account: owner.accountId } },
    });
    const [line] = (await get(it, own())).lines;
    expect(line?.by).toEqual({ is: 'somebody' });
  });
});

describe('[audit-trail] GET /api/admin/refused-sign-ins', () => {
  it('[isolation-rule-2] is refused behind the route as well, without a look at the entries', async () => {
    const it = await withPeople();
    const notAsked = () => Promise.reject(new Error('Nothing may be asked'));
    const answers = new AuditAnswers({
      access: { authorise: notAsked },
      accounts: { find: notAsked },
      audit: { page: notAsked, countRefusedSignIns: notAsked },
      requests: { list: notAsked },
      ...{ clock: it.clock, logger: it.logger, keptForDays: undefined },
    });
    expect(await answers.refusedSignIns(owner)).toBeUndefined();
  });

  it('has only how many there were', async () => {
    const it = await withPeople();
    await add(it, 'a', refusedTo(owner, 20));
    it.clock.advanceMs(8 * DAY_MS);
    await add(it, 'b', refusedToNobody(300));
    await add(it, 'c', refusedTo(stranger, 4));
    await add(it, 'd', refusedTo(stranger, 5));
    it.audit.damage(idOf('d'));
    const answer = await get<RefusedSignInsAnswer>(it, '/api/admin/refused-sign-ins', admin);
    expect(answer).toEqual({ lastWeek: 304, all: 324, damaged: 1 });
    for (const who of [owner, manager, stranger]) {
      const response = await it.ask(who, 'GET', '/api/admin/refused-sign-ins');
      expect(response.statusCode).toBe(403);
      expect(response.body).not.toContain('324');
    }
  });
});
