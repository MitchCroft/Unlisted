import type {
  AccountId,
  AuditEntryId,
  PasswordChange,
  ProvenAccount,
  WaysToSignIn,
} from '@unlisted/core';
import { FakeServiceAuthProvider, SERVICE } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PASSWORD_ONLY,
  accountHarnesses,
  ann,
  ben,
  cas,
  entry,
  idOf,
  local,
  nobody,
  refusedEntry,
  session,
  type AccountHarness,
} from './test-support.js';

const ISSUER = 'https://sign-in.example.org';
const SERVICE_ONLY: WaysToSignIn = { password: false, service: ISSUER };
const BOTH: WaysToSignIn = { password: true, service: ISSUER };

describe.each(accountHarnesses())('[contract-tests] AccountRepository: %s', (_name, create) => {
  let harness: AccountHarness;
  beforeEach(async () => {
    harness = await create();
  });
  afterEach(() => harness.close());

  const written = async (): Promise<readonly string[]> =>
    (await harness.entries()).map(({ id }) => id);
  const isSignedIn = async (tokenHash: string): Promise<boolean> =>
    (await harness.sessions.find(tokenHash)) !== undefined;

  describe('[local-accounts] an account with a password', () => {
    it('is stored with its login and its entry in the audit trail', async () => {
      const { accounts } = harness;
      const added = local(ann, { role: 'admin', email: 'Ann@Example.org' });
      const details = { account: ann, role: 'admin' };
      const what = entry('one', { accountId: ben, action: 'account-added', details });
      expect(await accounts.addLocal(added, what)).toBe('added');
      expect(await accounts.find(ann)).toEqual({
        id: ann,
        displayName: 'ann Example',
        email: 'Ann@Example.org',
        addressKnownBy: 'admin',
        role: 'admin',
        status: 'active',
      });
      expect(await accounts.findLogin('ann@example.org')).toEqual({
        accountId: ann,
        passwordHash: 'hash-of-ann',
      });
      expect(await harness.entries()).toEqual([
        { id: idOf('one'), accountId: ben, action: 'account-added', details },
      ]);
    });

    it('is found only by its own address', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      for (const other of [
        '',
        'ben@example.org',
        'Ann@example.org',
        '_nn@example.org',
        '%@example.org',
        '%',
      ]) {
        expect(await accounts.findLogin(other)).toBeUndefined();
      }
      expect(await accounts.find(nobody)).toBeUndefined();
    });

    it('is not added when somebody signs in with this address already', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry('one'));
      const same = local(ben, { loginName: 'ann@example.org' });
      expect(await accounts.addLocal(same, entry('two'))).toBe('login-name-taken');
      expect(await accounts.find(ben)).toBeUndefined();
      expect(await written()).toEqual([idOf('one')]);
      expect(await accounts.findLogin('ann@example.org')).toMatchObject({ accountId: ann });
    });

    it('is not added without its entry', async () => {
      const { accounts } = harness;
      await expect(accounts.addLocal(local(ann), refusedEntry())).rejects.toThrow();
      expect(await accounts.find(ann)).toBeUndefined();
      expect(await accounts.findLogin('ann@example.org')).toBeUndefined();
    });
  });

  describe('[local-accounts] the address of an account from the service', () => {
    const before = { service: SERVICE, admins: [] };
    /** Makes an account for somebody who comes through the service with this address. */
    const comes = async (email: string): Promise<AccountId> => {
      const { person } = new FakeServiceAuthProvider();
      const ways = { password: true, service: SERVICE };
      const made = await harness.withRules({}, ways).accountFor({ ...person, email });
      if (!made.ok) throw new Error(made.reason);
      return made.accountId;
    };

    it.each([
      ['ann@example.org', 'ann@example.org'],
      ['Ann@Example.ORG', 'ann@example.org'],
      // A database by itself knows neither these capitals nor the two ways to write such a letter.
      ['\u00c4nn@example.org', '\u00e4nn@example.org'],
      ['a\u0308nn@example.org', '\u00e4nn@example.org'],
    ])('gets no second account, however it is written: %s', async (stored, loginName) => {
      const { accounts } = harness;
      const id = await comes(stored);
      const same = local(ben, { loginName });
      const asked = [
        await accounts.addLocal(same, entry('refused')),
        await accounts.addFirstAdmin({ ...same, role: 'admin' }, entry('refused'), before),
      ];
      expect(asked).toEqual(['address-has-account', 'address-has-account']);
      expect(await accounts.find(ben)).toBeUndefined();
      expect(await accounts.findLogin(loginName)).toBeUndefined();
      expect(await accounts.find(id)).toMatchObject({ role: 'user', status: 'active' });
      expect(await written()).not.toContain(idOf('refused'));
      expect(await accounts.addLocal(local(cas), entry())).toBe('added');
    });

    it('counts also while that account is disabled', async () => {
      const { accounts } = harness;
      await accounts.disable(await comes('ann@example.org'), PASSWORD_ONLY, entry());
      expect(await accounts.addLocal(local(ann), entry())).toBe('address-has-account');
    });

    it('[first-start] gets a second one for the first admin who asks for it', async () => {
      const { accounts } = harness;
      const id = await comes('ann@example.org');
      const first = local(ann, { role: 'admin' });
      expect(await accounts.addFirstAdmin(first, entry('one'), before, true)).toBe('added');
      expect(await accounts.findLogin('ann@example.org')).toMatchObject({ accountId: ann });
      expect(await accounts.find(id)).toMatchObject({ role: 'user', status: 'active' });
      expect(await written()).toContain(idOf('one'));
      // That one is over, whatever somebody asks for.
      const next = local(ben, { role: 'admin' });
      expect(await accounts.addFirstAdmin(next, entry(), before, true)).toBe('has-admin');
    });

    it('[first-start] gets no second one that signs in with the same address', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      const same = local(ben, { role: 'admin', loginName: 'ann@example.org' });
      expect(await accounts.addFirstAdmin(same, entry(), before, true)).toBe('login-name-taken');
    });
  });

  describe('[local-accounts] accounts that have no way to sign in', () => {
    it('are counted by what is on, without those that are disabled', async () => {
      const { accounts } = harness;
      for (const id of [ann, ben]) await accounts.addLocal(local(id), entry());
      await harness.addServiceAdmin(cas, ISSUER);
      expect(await accounts.countWithoutWay(BOTH)).toBe(0);
      expect(await accounts.countWithoutWay(SERVICE_ONLY)).toBe(2);
      expect(await accounts.countWithoutWay(PASSWORD_ONLY)).toBe(1);
      const moved = { password: false, service: 'https://other.example.org' };
      expect(await accounts.countWithoutWay(moved)).toBe(3);
      await accounts.disable(ben, SERVICE_ONLY, entry());
      expect(await accounts.countWithoutWay(SERVICE_ONLY)).toBe(1);
    });
  });

  describe('[local-accounts] the first admin', () => {
    it('is added only while no active admin has a password', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      expect(await accounts.hasLocalAdmin()).toBe(false);
      expect(await accounts.addFirstAdmin(local(ben, { role: 'admin' }), entry())).toBe('added');
      expect(await accounts.hasLocalAdmin()).toBe(true);
      expect(await accounts.addFirstAdmin(local(cas, { role: 'admin' }), entry('late'))).toBe(
        'has-admin',
      );
      expect(await accounts.find(cas)).toBeUndefined();
      expect(await written()).not.toContain(idOf('late'));
    });

    it('is one of several that are asked for at the same moment', async () => {
      const { accounts } = harness;
      const answers = await Promise.all(
        [ann, ben, cas].map((id) => accounts.addFirstAdmin(local(id, { role: 'admin' }), entry())),
      );
      expect(answers.toSorted()).toEqual(['added', 'has-admin', 'has-admin']);
    });

    it('cannot have an address that somebody signs in with', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      const same = local(ben, { role: 'admin', loginName: 'ann@example.org' });
      expect(await accounts.addFirstAdmin(same, entry())).toBe('login-name-taken');
    });
  });

  describe('[local-accounts] the role', () => {
    it('changes with its entry, and counts at once in open sessions', async () => {
      const { accounts, sessions } = harness;
      await accounts.addLocal(local(ann), entry('one'));
      await sessions.add(session('a', ann), entry('two'));
      harness.clock.advanceMs(1);
      expect(await accounts.setRole(ann, 'admin', PASSWORD_ONLY, entry('three'))).toBe('changed');
      expect(await accounts.find(ann)).toMatchObject({ role: 'admin' });
      expect(await sessions.find('a')).toMatchObject({ role: 'admin' });
      expect((await written()).at(-1)).toBe(idOf('three'));
    });

    it('stays when the entry is refused, when it is the same, and when nobody is there', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry('one'));
      await expect(accounts.setRole(ann, 'admin', PASSWORD_ONLY, refusedEntry())).rejects.toThrow();
      expect(await accounts.find(ann)).toMatchObject({ role: 'user' });
      expect(await accounts.setRole(ann, 'user', PASSWORD_ONLY, entry())).toBe('unchanged');
      expect(await accounts.setRole(nobody, 'user', PASSWORD_ONLY, entry())).toBe(
        'no-such-account',
      );
      expect(await written()).toEqual([idOf('one')]);
    });
  });

  describe('[local-accounts] disabling', () => {
    it('ends all sessions of the account and no other, and enabling brings none back', async () => {
      const { accounts, sessions } = harness;
      for (const id of [ann, ben]) await accounts.addLocal(local(id), entry());
      await sessions.add(session('a1', ann), entry());
      await sessions.add(session('a2', ann), entry());
      await sessions.add(session('b', ben), entry());
      harness.clock.advanceMs(1);
      expect(await accounts.disable(ann, PASSWORD_ONLY, entry('disabled'))).toBe('changed');
      expect(await accounts.find(ann)).toMatchObject({ status: 'disabled' });
      expect([await isSignedIn('a1'), await isSignedIn('a2')]).toEqual([false, false]);
      expect(await isSignedIn('b')).toBe(true);
      expect(await sessions.add(session('a3', ann), entry())).toBe(false);
      harness.clock.advanceMs(1);
      expect(await accounts.disable(ann, PASSWORD_ONLY, entry('again'))).toBe('unchanged');
      expect(await accounts.enable(ann, entry('enabled'))).toBe('changed');
      expect(await accounts.enable(ann, entry('again'))).toBe('unchanged');
      expect(await isSignedIn('a1')).toBe(false);
      expect(await sessions.add(session('a3', ann), entry())).toBe(true);
      const named = ['disabled', 'again', 'enabled'].map(idOf);
      expect((await written()).filter((id) => named.includes(id as AuditEntryId))).toEqual(
        ['disabled', 'enabled'].map(idOf),
      );
    });

    it('changes nothing without its entry, or for nobody', async () => {
      const { accounts, sessions } = harness;
      await accounts.addLocal(local(ann), entry());
      await sessions.add(session('a', ann), entry());
      await expect(accounts.disable(ann, PASSWORD_ONLY, refusedEntry())).rejects.toThrow();
      expect(await isSignedIn('a')).toBe(true);
      expect(await accounts.disable(nobody, PASSWORD_ONLY, entry())).toBe('no-such-account');
      expect(await accounts.enable(nobody, entry())).toBe('no-such-account');
      await accounts.disable(ann, PASSWORD_ONLY, entry());
      await expect(accounts.enable(ann, refusedEntry())).rejects.toThrow();
      expect(await accounts.find(ann)).toMatchObject({ status: 'disabled' });
    });
  });

  describe('[local-accounts] the last admin who can sign in', () => {
    const addAdmin = async (id: AccountId, way: keyof WaysToSignIn): Promise<void> => {
      if (way === 'service') await harness.addServiceAdmin(id, ISSUER);
      else await harness.accounts.addLocal(local(id, { role: 'admin' }), entry());
    };
    const tryBoth = async (ways: WaysToSignIn, id = ann): Promise<readonly string[]> => [
      await harness.accounts.setRole(id, 'user', ways, entry('refused')),
      await harness.accounts.disable(id, ways, entry('refused')),
    ];
    const LAST = ['last-admin', 'last-admin'];

    it('keeps the right, and nothing is written down', async () => {
      await addAdmin(ann, 'password');
      await harness.accounts.addLocal(local(ben), entry());
      expect(await tryBoth(PASSWORD_ONLY)).toEqual(LAST);
      expect(await harness.accounts.find(ann)).toMatchObject({ role: 'admin', status: 'active' });
      expect(await written()).not.toContain(idOf('refused'));
    });

    it('is the last one also when others are disabled, or cannot sign in as the app is set up', async () => {
      await addAdmin(ann, 'password');
      await addAdmin(ben, 'password');
      await addAdmin(cas, 'service');
      await harness.accounts.disable(ben, PASSWORD_ONLY, entry());
      expect(await tryBoth(PASSWORD_ONLY, ann)).toEqual(LAST);
      expect(await tryBoth(SERVICE_ONLY, cas)).toEqual(LAST);
      const other = { password: true, service: 'https://other.example.org' };
      expect(await tryBoth(other, ann)).toEqual(LAST);
      // The app would not lose anybody who can sign in now.
      expect(await harness.accounts.setRole(cas, 'user', other, entry())).toBe('changed');
    });

    it.each([
      ['password', PASSWORD_ONLY, 'password'],
      ['service', SERVICE_ONLY, 'service'],
      ['password', BOTH, 'service'],
      ['service', BOTH, 'password'],
    ] as const)('with the %s is not the last one while there is another (%#)', async (...given) => {
      const [way, ways, otherWay] = given;
      await addAdmin(ann, way);
      await addAdmin(ben, otherWay);
      expect(await harness.accounts.setRole(ann, 'user', ways, entry())).toBe('changed');
      expect(await tryBoth(ways, ben)).toEqual(LAST);
    });

    it('is still there when two admins take the right from each other at the same moment', async () => {
      const { accounts } = harness;
      await addAdmin(ann, 'password');
      await addAdmin(ben, 'password');
      const answers = await Promise.all([
        accounts.setRole(ann, 'user', PASSWORD_ONLY, entry()),
        accounts.disable(ben, PASSWORD_ONLY, entry()),
      ]);
      expect(answers.toSorted()).toEqual(['changed', 'last-admin']);
    });
  });

  describe('[local-accounts] a new password', () => {
    it('replaces the old one and ends all sessions of the account', async () => {
      const { accounts, sessions } = harness;
      for (const id of [ann, ben]) await accounts.addLocal(local(id), entry());
      await sessions.add(session('a', ann), entry());
      await sessions.add(session('b', ben), entry());
      harness.clock.advanceMs(1);
      expect(await accounts.setPassword(ann, 'new-hash', entry('password-changed'))).toBe(true);
      expect(await accounts.findLogin('ann@example.org')).toEqual({
        accountId: ann,
        passwordHash: 'new-hash',
      });
      expect(await accounts.findLogin('ben@example.org')).toMatchObject({
        passwordHash: 'hash-of-ben',
      });
      expect([await isSignedIn('a'), await isSignedIn('b')]).toEqual([false, true]);
      expect((await written()).at(-1)).toBe(idOf('password-changed'));
    });

    it('is not set without its entry, or for nobody', async () => {
      const { accounts, sessions } = harness;
      await accounts.addLocal(local(ann), entry('one'));
      await sessions.add(session('a', ann), entry('two'));
      await expect(accounts.setPassword(ann, 'new-hash', refusedEntry())).rejects.toThrow();
      expect(await accounts.findLogin('ann@example.org')).toMatchObject({
        passwordHash: 'hash-of-ann',
      });
      expect(await isSignedIn('a')).toBe(true);
      expect(await accounts.setPassword(nobody, 'new-hash', entry('three'))).toBe(false);
      expect(await written()).not.toContain(idOf('three'));
    });
  });

  describe('[own-password] a new password from somebody who gave the old one', () => {
    const change = (proven: ProvenAccount, more: Partial<PasswordChange> = {}) =>
      harness.accounts.changePassword({
        proven,
        passwordHash: 'new-hash',
        entry: entry('password-changed'),
        session: {
          session: session('new', proven.accountId),
          entry: entry('login'),
          over: undefined,
        },
        ...more,
      });
    const annWith = (passwordHash: string): ProvenAccount => ({ accountId: ann, passwordHash });
    beforeEach(async () => {
      for (const id of [ann, ben]) await harness.accounts.addLocal(local(id), entry());
      await harness.sessions.add(session('a', ann), entry());
      await harness.sessions.add({ ...session('s', ann), method: 'service' }, entry());
      await harness.sessions.add(session('b', ben), entry());
      harness.clock.advanceMs(1);
    });
    const open = async (): Promise<readonly string[]> => {
      const all = ['a', 's', 'b', 'new'];
      const isOpen = await Promise.all(all.map(isSignedIn));
      return all.filter((_, at) => isOpen[at]);
    };
    const hashOf = async (name: string): Promise<string | undefined> =>
      (await harness.accounts.findLogin(`${name}@example.org`))?.passwordHash;

    it('replaces it, ends every other session, and begins a new one', async () => {
      expect(await change(annWith('hash-of-ann'))).toBe(true);
      expect([await hashOf('ann'), await hashOf('ben')]).toEqual(['new-hash', 'hash-of-ben']);
      expect(await open()).toEqual(['b', 'new']);
      expect((await written()).slice(-2).sort()).toEqual(
        [idOf('password-changed'), idOf('login')].sort(),
      );
    });

    it('is not taken when the old one is not its password any more', async () => {
      const before = await written();
      expect(await change(annWith('hash-of-ben'))).toBe(false);
      expect(await change({ accountId: nobody, passwordHash: 'hash-of-ann' })).toBe(false);
      await harness.accounts.disable(ann, PASSWORD_ONLY, entry('disabled'));
      expect(await change(annWith('hash-of-ann'))).toBe(false);
      expect(await hashOf('ann')).toBe('hash-of-ann');
      expect(await open()).toEqual(['b']);
      expect(await written()).toEqual([...before, idOf('disabled')]);
    });

    it('counts once when two come at the same moment', async () => {
      const both = await Promise.all([
        change(annWith('hash-of-ann')),
        change(annWith('hash-of-ann'), {
          passwordHash: 'other-hash',
          entry: entry(),
          session: { session: session('other', ann), entry: entry(), over: undefined },
        }),
      ]);
      expect([...both].sort()).toEqual([false, true]);
      expect(await hashOf('ann')).toBe(both[0] ? 'new-hash' : 'other-hash');
      expect([await isSignedIn('new'), await isSignedIn('other')]).toEqual(both);
    });

    it('changes nothing when one of its entries cannot be written', async () => {
      const refused = { session: session('new', ann), entry: refusedEntry(), over: undefined };
      await expect(change(annWith('hash-of-ann'), { entry: refusedEntry() })).rejects.toThrow();
      await expect(change(annWith('hash-of-ann'), { session: refused })).rejects.toThrow();
      expect(await hashOf('ann')).toBe('hash-of-ann');
      expect(await open()).toEqual(['a', 's', 'b']);
      expect(await written()).not.toContain(idOf('password-changed'));
    });

    it('is known to be there or not', async () => {
      const { accounts } = harness;
      await harness.addServiceAdmin(cas, ISSUER);
      const all = await Promise.all([ann, cas, nobody].map((id) => accounts.hasPassword(id)));
      expect(all).toEqual([true, false, false]);
    });
  });
});
