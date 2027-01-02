import type { NewSession, SessionQuestion, StoredSession } from '@unlisted/core';
import { SERVICE } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accountHarnesses,
  ann,
  ben,
  entry,
  idOf,
  local,
  nobody,
  refusedEntry,
  session,
  type AccountHarness,
} from '../accounts/test-support.js';
import { START } from '../test-support.js';

describe.each(accountHarnesses())('[contract-tests] SessionRepository: %s', (_name, create) => {
  let harness: AccountHarness;
  beforeEach(async () => {
    harness = await create();
    for (const id of [ann, ben]) await harness.accounts.addLocal(local(id), entry());
  });
  afterEach(() => harness.close());

  const later = (milliseconds: number): Date => new Date(START.getTime() + milliseconds);
  const open = async (): Promise<readonly string[]> => {
    const all = ['a1', 'a2', 'b'];
    const found = await Promise.all(all.map((each) => harness.sessions.find(each)));
    return all.filter((_, index) => found[index] !== undefined);
  };
  const addAll = async (): Promise<void> => {
    for (const [tokenHash, id] of [
      ['a1', ann],
      ['a2', ann],
      ['b', ben],
    ] as const) {
      expect(await harness.sessions.add(session(tokenHash, id), entry())).toBe(true);
      harness.clock.advanceMs(1000);
    }
  };

  describe('[sessions] a session', () => {
    it('is found by its hash, with its times and what the account may do', async () => {
      const { sessions } = harness;
      const added = { ...session('a1', ann), method: 'service' } as const;
      harness.clock.advanceMs(5);
      expect(await sessions.add(added, entry('one', { accountId: ann }))).toBe(true);
      expect(await sessions.find('a1')).toEqual({
        tokenHash: 'a1',
        accountId: ann,
        method: 'service',
        role: 'user',
        startedAt: later(5),
        lastSeenAt: later(5),
        answeredAt: later(5),
      });
      expect((await harness.entries()).at(-1)).toEqual({
        id: idOf('one'),
        accountId: ann,
        action: 'login',
        details: {},
      });
      for (const other of ['', 'A1', 'a', '%']) expect(await sessions.find(other)).toBeUndefined();
    });

    it('is not added for nobody, for a disabled account or without its entry', async () => {
      const { accounts, sessions } = harness;
      await accounts.disable(ben, { password: true, service: undefined }, entry());
      const before = await harness.entries();
      expect(await sessions.add(session('a1', nobody), entry())).toBe(false);
      expect(await sessions.add(session('b', ben), entry())).toBe(false);
      await expect(sessions.add(session('a2', ann), refusedEntry())).rejects.toThrow();
      expect(await open()).toEqual([]);
      expect(await harness.entries()).toEqual(before);
    });

    it('is not added when the password is not the one that was checked', async () => {
      const { accounts, sessions } = harness;
      expect(await sessions.add(session('a1', ann), entry(), 'hash-of-ann')).toBe(true);
      expect(await sessions.add(session('b', ann), entry(), 'hash-of-ben')).toBe(false);
      await accounts.setPassword(ann, 'new-hash', entry());
      expect(await sessions.add(session('a2', ann), entry(), 'hash-of-ann')).toBe(false);
      expect(await open()).toEqual([]);
    });

    it('is never one for two', async () => {
      const { sessions } = harness;
      await sessions.add(session('a1', ann), entry());
      await expect(sessions.add(session('a1', ben), entry())).rejects.toThrow();
      expect(await sessions.find('a1')).toMatchObject({ accountId: ann });
    });

    it('keeps when it was last used, and never goes back', async () => {
      const { clock, sessions } = harness;
      await addAll();
      clock.advanceMs(7_000);
      await sessions.touch('a1');
      expect(await sessions.find('a1')).toMatchObject({
        startedAt: START,
        lastSeenAt: later(10_000),
      });
      expect(await sessions.find('a2')).toMatchObject({ lastSeenAt: later(1000) });
      clock.advanceMs(-5_000);
      await sessions.touch('a1');
      expect(await sessions.find('a1')).toMatchObject({ lastSeenAt: later(10_000) });
      await sessions.touch('gone');
      expect(await sessions.find('gone')).toBeUndefined();
    });

    it('is removed alone, or with all others of the account', async () => {
      const { sessions } = harness;
      await addAll();
      await sessions.remove('gone');
      await sessions.remove('a1');
      expect(await open()).toEqual(['a2', 'b']);
      await sessions.add(session('a1', ann), entry());
      await sessions.removeAll(ann);
      expect(await open()).toEqual(['b']);
    });

    it('is removed when it began or was last used too long ago', async () => {
      const { clock, sessions } = harness;
      await addAll();
      clock.advanceMs(7_000);
      await sessions.touch('a1');
      const never = later(-1);
      expect(await sessions.removeOlder({ startedBefore: never, seenBefore: never })).toBe(0);
      // Used last at 1,000, not 10,000.
      expect(await sessions.removeOlder({ startedBefore: never, seenBefore: later(1000) })).toBe(1);
      expect(await open()).toEqual(['a1', 'b']);
      expect(await sessions.removeOlder({ startedBefore: START, seenBefore: never })).toBe(1);
      expect(await open()).toEqual(['b']);
    });
  });

  describe('[oidc-sign-out] which of some sessions go on', () => {
    const never = later(-1);
    const over = { startedBefore: never, seenBefore: never };

    it('are those that are there, among those that it was asked about', async () => {
      const { sessions } = harness;
      await addAll();
      const goOn = (...hashes: string[]) => sessions.whichGoOn(hashes, over);
      expect(await goOn()).toEqual(new Set());
      expect(await goOn('a2', 'b', 'gone')).toEqual(new Set(['a2', 'b']));
      await sessions.remove('b');
      expect(await goOn('a2', 'b')).toEqual(new Set(['a2']));
      await sessions.removeAll(ann);
      expect(await goOn('a1', 'a2', 'b')).toEqual(new Set());
    });

    it('are not those that are over and that nobody has removed yet', async () => {
      const { clock, sessions } = harness;
      await addAll();
      clock.advanceMs(7_000);
      await sessions.touch('a1');
      const all = ['a1', 'a2', 'b'];
      const goOn = (changes: object) => sessions.whichGoOn(all, { ...over, ...changes });
      expect(await goOn({ startedBefore: START })).toEqual(new Set(['a2', 'b']));
      expect(await goOn({ seenBefore: later(1000) })).toEqual(new Set(['a1', 'b']));
      const ways = { password: false, service: undefined };
      expect(await goOn({ ways })).toEqual(new Set());
      expect(await open()).toEqual(all);
    });

    it('are none of an account that is disabled', async () => {
      const { accounts, sessions } = harness;
      await addAll();
      await accounts.disable(ben, { password: true, service: undefined }, entry());
      expect(await sessions.whichGoOn(['a1', 'b'], over)).toEqual(new Set(['a1']));
    });

    it('can be many', async () => {
      await addAll();
      const many = Array.from({ length: 2_000 }, (_, number) => `made-up-${String(number)}`);
      expect(await harness.sessions.whichGoOn([...many, 'b'], over)).toEqual(new Set(['b']));
    });
  });

  describe('[service-sessions] a session that the service is asked about', () => {
    const fromService = (tokenHash: string, refreshToken?: string): NewSession => ({
      ...session(tokenHash, ann),
      method: 'service',
      refreshToken,
    });
    const read = async (tokenHash: string): Promise<StoredSession> => {
      const found = await harness.sessions.find(tokenHash);
      if (found === undefined) throw new Error('There is no such session');
      return found;
    };
    const ask = async (stored: StoredSession): Promise<SessionQuestion> => {
      const question = await harness.sessions.beginQuestion(stored);
      if (question === undefined) throw new Error('Something else asks');
      return question;
    };

    it('has its refresh token and the time of the last answer, which one with a password has not', async () => {
      const { clock, sessions } = harness;
      clock.advanceMs(7);
      await sessions.add(fromService('a1', 'sealed-1'), entry());
      await sessions.add(fromService('a2'), entry());
      await sessions.add(session('b', ben), entry());
      expect(await read('a1')).toMatchObject({ refreshToken: 'sealed-1', answeredAt: later(7) });
      expect((await read('a1')).askedAt).toBeUndefined();
      // The service has vouched for somebody who signs in, whether or not it gave a token.
      for (const [other, time] of [
        ['a2', later(7)],
        ['b', undefined],
      ] as const) {
        const { refreshToken, answeredAt, askedAt } = await read(other);
        expect([refreshToken, answeredAt, askedAt]).toEqual([undefined, time, undefined]);
      }
    });

    it('has the time at which the service spoke when that was a while before it began', async () => {
      const { clock, sessions } = harness;
      clock.advanceMs(900);
      await sessions.add({ ...fromService('a1', 'sealed-1'), answerAgeMs: 600 }, entry());
      expect(await read('a1')).toMatchObject({ startedAt: later(900), answeredAt: later(300) });
      // Also without a token, because the time for that counts from there too.
      await sessions.add({ ...fromService('a2'), answerAgeMs: 600 }, entry());
      expect(await read('a2')).toMatchObject({ startedAt: later(900), answeredAt: later(300) });
    });

    it('is asked about once by those who read the same', async () => {
      const { clock, sessions } = harness;
      await sessions.add(fromService('a1', 'sealed-1'), entry());
      await sessions.add(fromService('a2', 'sealed-2'), entry());
      const before = await read('a1');
      clock.advanceMs(1000);
      const both = await Promise.all([
        sessions.beginQuestion(before),
        sessions.beginQuestion(before),
      ]);
      expect(both.filter((each) => each !== undefined)).toEqual([
        { tokenHash: 'a1', askedAt: later(1000) },
      ]);
      expect(await read('a1')).toEqual({ ...before, askedAt: later(1000) });
      expect((await read('a2')).askedAt).toBeUndefined();
      // The one who knows of that question can begin the next one.
      clock.advanceMs(1000);
      expect(await sessions.beginQuestion(before)).toBeUndefined();
      expect(await ask(await read('a1'))).toEqual({ tokenHash: 'a1', askedAt: later(2000) });
    });

    it('is not asked about when it has ended, has no token or another one', async () => {
      const { clock, sessions } = harness;
      await sessions.add(fromService('a1', 'sealed-1'), entry());
      await sessions.add(fromService('a2'), entry());
      const [first, without] = [await read('a1'), await read('a2')];
      clock.advanceMs(1000);
      expect(await sessions.beginQuestion(without)).toBeUndefined();
      expect(await sessions.beginQuestion({ ...first, refreshToken: 'sealed-2' })).toBeUndefined();
      expect(await sessions.beginQuestion({ ...first, answeredAt: later(1) })).toBeUndefined();
      expect(await sessions.beginQuestion({ ...first, answeredAt: undefined })).toBeUndefined();
      await sessions.remove('a1');
      expect(await sessions.beginQuestion(first)).toBeUndefined();
      expect(await open()).toEqual(['a2']);
    });

    it('keeps another token only for its last question', async () => {
      const { clock, sessions } = harness;
      await sessions.add(fromService('a1', 'sealed-1'), entry());
      await sessions.add(fromService('a2', 'sealed-2'), entry());
      const before = await read('a1');
      const old = await ask(before);
      clock.advanceMs(1000);
      const question = await ask(await read('a1'));
      await ask(await read('a2'));
      await sessions.keepRefreshToken(old, 'sealed-old');
      await sessions.keepRefreshToken({ ...question, tokenHash: 'gone' }, 'sealed-old');
      const after = { ...before, askedAt: later(1000) };
      expect(await read('a1')).toEqual(after);
      await sessions.keepRefreshToken(question, 'sealed-3');
      // It is still a question without an answer.
      expect(await read('a1')).toEqual({ ...after, refreshToken: 'sealed-3' });
      expect((await read('a2')).refreshToken).toBe('sealed-2');
    });

    it('says whether the last one came without a token', async () => {
      const { clock, sessions } = harness;
      const isWithout = () => sessions.cameWithoutRefreshToken();
      expect(await isWithout()).toBe(false);
      await sessions.add(session('b', ben), entry());
      expect(await isWithout()).toBe(false);
      for (const [name, token] of [
        ['a1', undefined],
        ['a2', 'sealed-2'],
        ['a3', undefined],
      ] as const) {
        clock.advanceMs(1000);
        await sessions.add(fromService(name, token), entry());
        expect(await isWithout()).toBe(token === undefined);
      }
      await sessions.remove('a3');
      expect(await isWithout()).toBe(false);
    });
  });

  describe('[sessions] sessions that began in a way that is not on any more', () => {
    const both = { password: true, service: SERVICE };
    const other = 'https://other.example.org/';
    /** `a1` and `b` began with a password, and `a2` at the service. */
    const addBoth = async (): Promise<void> => {
      await harness.connect(ann, 'ann');
      for (const added of [
        session('a1', ann),
        { ...session('a2', ann), method: 'service' } as const,
        session('b', ben),
      ]) {
        expect(await harness.sessions.add(added, entry())).toBe(true);
      }
    };
    const never = { startedBefore: new Date(0), seenBefore: new Date(0) };

    it.each([
      [both, ['a1', 'a2', 'b']],
      [{ password: false, service: SERVICE }, ['a2']],
      [{ password: true, service: undefined }, ['a1', 'b']],
      [{ password: true, service: other }, ['a1', 'b']],
      [{ password: false, service: other }, []],
    ])('are not found, and are removed: %j', async (ways, left) => {
      await addBoth();
      const found: string[] = [];
      for (const each of ['a1', 'a2', 'b']) {
        if ((await harness.sessions.find(each, ways)) !== undefined) found.push(each);
      }
      expect(found).toEqual(left);
      expect(await open()).toEqual(['a1', 'a2', 'b']);
      expect(await harness.sessions.removeOlder({ ...never, ways })).toBe(3 - left.length);
      expect(await open()).toEqual(left);
    });

    it('take no place of another one', async () => {
      await harness.connect(ann, 'ann');
      const add = async (hash: string, method: 'local' | 'service'): Promise<void> => {
        const over = { ...never, ways: { password: false, service: SERVICE } };
        const added = { ...session(hash, ann), method };
        expect(await harness.sessions.add(added, entry(), undefined, over)).toBe(true);
        harness.clock.advanceMs(1000);
      };
      await add('a1', 'service');
      for (let at = 0; at < 25; at += 1) await add(`local-${String(at)}`, 'local');
      await add('a2', 'service');
      expect(await open()).toEqual(['a1', 'a2']);
    });
  });

  describe('[sessions] an account with 20 open sessions', () => {
    const names = (count: number, prefix = 's'): readonly string[] =>
      Array.from({ length: count }, (_, index) => `${prefix}${String(index + 1)}`);
    const signIn = async (
      hashes: readonly string[],
      over?: Parameters<AccountHarness['sessions']['add']>[3],
    ): Promise<void> => {
      for (const hash of hashes) {
        harness.clock.advanceMs(1000);
        expect(await harness.sessions.add(session(hash, ann), entry(), undefined, over)).toBe(true);
      }
    };
    const openOf = async (hashes: readonly string[]): Promise<readonly string[]> => {
      const found = await Promise.all(hashes.map((each) => harness.sessions.find(each)));
      return hashes.filter((_, index) => found[index] !== undefined);
    };
    const twenty = names(20);

    it('loses the one that was not used for the longest time with one more', async () => {
      const { clock, sessions } = harness;
      await sessions.add(session('b', ben), entry());
      await signIn(twenty);
      expect(await openOf(twenty)).toEqual(twenty);
      clock.advanceMs(1000);
      for (const used of ['s1', 's3']) await sessions.touch(used);
      const before = await harness.entries();
      await signIn(['new1', 'new2']);
      expect(await openOf([...twenty, 'new1', 'new2', 'b'])).toEqual([
        ...twenty.filter((each) => !['s2', 's4'].includes(each)),
        'new1',
        'new2',
        'b',
      ]);
      // Only the two sign-ins, as when a session ends in another way.
      expect(await harness.entries()).toHaveLength(before.length + 2);
    });

    it.each([
      ['equal', 0],
      ['from before all others, because the clock went back', -3_600_000],
    ])('never loses the new one, when its time is %s', async (_case, change) => {
      const { clock, sessions } = harness;
      for (const hash of twenty) await sessions.add(session(hash, ann), entry());
      clock.advanceMs(change);
      // Before and after the others in the order of their names.
      const added = ['a', 'z', 'b', 'y'];
      for (const [index, hash] of added.entries()) {
        expect(await sessions.add(session(hash, ann), entry())).toBe(true);
        expect(await openOf([hash])).toEqual([hash]);
        expect(await openOf([...twenty, ...added.slice(0, index + 1)])).toHaveLength(20);
      }
    });

    it('loses none for those that are over already', async () => {
      const { clock, sessions } = harness;
      // Two began too long ago, but are in use, and three were not used for too long.
      await signIn(['old1', 'old2']);
      const startedBefore = clock.now();
      await signIn(['idle1', 'idle2', 'idle3']);
      const seenBefore = clock.now();
      const over = { startedBefore, seenBefore };
      await signIn(names(10));
      for (const used of ['old1', 'old2']) await sessions.touch(used);
      await signIn(names(9, 't'), over);
      const live = [...names(10), ...names(9, 't')];
      expect(await openOf(live)).toEqual(live);
      await signIn(['new1'], over);
      expect(await openOf([...live, 'new1'])).toEqual([...live, 'new1']);
      await signIn(['new2'], over);
      expect(await openOf([...live, 'new1', 'new2'])).toEqual([...live.slice(1), 'new1', 'new2']);
    });

    it('has 20 again after one more, when it had more', async () => {
      await signIn(twenty);
      const over = { startedBefore: harness.clock.now(), seenBefore: harness.clock.now() };
      const more = names(15, 'more');
      await signIn(more, over);
      // As after the limits of a session became longer, so that those that were over are not any more.
      await signIn(['new']);
      expect(await openOf([...twenty, ...more, 'new'])).toEqual([
        ...twenty.slice(-4),
        ...more,
        'new',
      ]);
    });

    it('loses only the one that the new one replaces, which makes the room', async () => {
      const { sessions } = harness;
      await sessions.add(session('b', ben), entry());
      await signIn(twenty);
      const replacing = (hash: string, replaces: string) =>
        sessions.add({ ...session(hash, ann), replaces }, entry());
      expect(await replacing('new1', 's7')).toBe(true);
      const left = [...twenty.filter((each) => each !== 's7'), 'new1'];
      expect(await openOf([...twenty, 'new1'])).toEqual(left);
      // That of another account is not for this one to end, and one that is not there makes no room.
      expect(await replacing('new2', 'b')).toBe(true);
      expect(await replacing('new3', 's7')).toBe(true);
      expect(await openOf([...left, 'new2', 'new3', 'b'])).toEqual([
        ...left.slice(2),
        'new2',
        'new3',
        'b',
      ]);
    });

    it('loses none when the sign-in does not work', async () => {
      const { sessions } = harness;
      await signIn(twenty);
      await expect(sessions.add(session('x', ann), refusedEntry())).rejects.toThrow();
      await expect(sessions.add(session('s1', ann), entry())).rejects.toThrow();
      expect(await sessions.add(session('x', ann), entry(), 'hash-of-ben')).toBe(false);
      const replacing = { ...session('x', ann), replaces: 's7' };
      await expect(sessions.add(replacing, refusedEntry())).rejects.toThrow();
      expect(await sessions.add(replacing, entry(), 'hash-of-ben')).toBe(false);
      expect(await openOf([...twenty, 'x'])).toEqual(twenty);
    });
  });
});
