import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accountHarnesses,
  ann,
  ben,
  entry,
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
      const details = { method: 'service' };
      const added = { ...session('a1', ann), method: 'service' } as const;
      harness.clock.advanceMs(5);
      expect(await sessions.add(added, { ...entry('signed-in', details), accountId: ann })).toBe(
        true,
      );
      expect(await sessions.find('a1')).toEqual({
        tokenHash: 'a1',
        accountId: ann,
        method: 'service',
        role: 'user',
        startedAt: later(5),
        lastSeenAt: later(5),
      });
      expect((await harness.entries()).at(-1)).toEqual({
        accountId: ann,
        action: 'signed-in',
        details,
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
});
