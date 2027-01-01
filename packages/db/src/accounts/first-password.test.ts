import type { FirstPasswordToAdd } from '@unlisted/core';
import { SERVICE } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  accountHarnesses,
  ann,
  ben,
  cas,
  entry,
  firstPassword,
  idOf,
  local,
  nobody,
  refusedEntry,
  session,
  type AccountHarness,
} from './test-support.js';

const BOTH = { password: true, service: SERVICE } as const;
const FORMER = 'https://former.example.org/';
/** As `seedAccounts` gives it to them. */
const CAS_SIGNS_IN = 'cas@example.org';

describe.each(accountHarnesses())(
  '[own-password] ServiceAccountRepository, a first password: %s',
  (_name, create) => {
    let harness: AccountHarness;
    beforeEach(async () => {
      harness = await create();
      await harness.addServiceAccount(cas, 'of-cas', CAS_SIGNS_IN);
      await harness.accounts.addLocal(local(ben), entry());
      await harness.sessions.add({ ...session('s', cas), method: 'service' }, entry());
      await harness.sessions.add({ ...session('t', cas), method: 'service' }, entry());
      await harness.sessions.add(session('b', ben), entry());
      harness.clock.advanceMs(1);
    });
    afterEach(() => harness.close());

    const add = (more: Partial<FirstPasswordToAdd> = {}) =>
      harness.serviceAccounts.addFirstPassword({ ...firstPassword(cas, 'of-cas', 'new'), ...more });
    const open = async (): Promise<readonly string[]> => {
      const all = ['s', 't', 'b', 'new'];
      const found = await Promise.all(all.map((each) => harness.sessions.find(each, BOTH)));
      return all.filter((_, at) => found[at] !== undefined);
    };
    const written = async () => (await harness.entries()).map(({ id }) => id);
    /** Nothing at all has changed but what `work` itself did. */
    const nothingBy = async (work: () => Promise<unknown>, answer: string) => {
      const before = [await open(), await harness.accounts.find(cas), await written()];
      expect(await work()).toBe(answer);
      expect([await open(), await harness.accounts.find(cas), await written()]).toEqual(before);
    };

    it('gives it to the account, ends every other session, and begins a new one', async () => {
      const before = await harness.accounts.find(cas);
      expect(await add({ entry: entry('chosen') })).toBe('added');
      expect(await harness.accounts.findLogin(CAS_SIGNS_IN)).toEqual({
        accountId: cas,
        passwordHash: 'new',
      });
      expect(await harness.accounts.find(cas)).toEqual(before);
      expect(await open()).toEqual(['b', 'new']);
      expect(await harness.sessions.find('new', BOTH)).toMatchObject({ method: 'local' });
      expect(await written()).toContain(idOf('chosen'));
      // The service leads into it as before.
      expect(await harness.serviceAccounts.connectionOf(cas, SERVICE)).toMatchObject({
        ...{ hasPassword: true, connectedWith: {} },
      });
      expect(await harness.accounts.findLogin('ben@example.org')).toMatchObject({
        passwordHash: 'hash-of-ben',
      });
    });

    it('takes the address in the form in which people sign in with it', async () => {
      await harness.addServiceAccount(ann, 'of-ann', ' Ann@EXAMPLE.org');
      expect(await add(firstPassword(ann, 'of-ann', 'other'))).toBe('added');
      expect(await harness.accounts.findLogin('ann@example.org')).toMatchObject({ accountId: ann });
    });

    it('replaces no password', async () => {
      await add();
      await nothingBy(() => add({ passwordHash: 'second' }), 'has-password');
      expect(await harness.accounts.findLogin(CAS_SIGNS_IN)).toMatchObject({ passwordHash: 'new' });
      await harness.connect(ben, 'of-ben');
      await nothingBy(() => add(firstPassword(ben, 'of-ben', 'third')), 'has-password');
    });

    it('takes nobody but the person who is connected with this account, at this service', async () => {
      await harness.connect(ben, 'of-ben');
      for (const person of [
        { issuer: SERVICE, subject: 'of-ben' },
        { issuer: SERVICE, subject: 'of-nobody' },
        { issuer: SERVICE, subject: 'OF-CAS' },
        { issuer: FORMER, subject: 'of-cas' },
      ]) {
        await nothingBy(() => add({ person }), 'not-theirs');
      }
      await nothingBy(() => add({ accountId: nobody }), 'not-theirs');
      expect(await harness.accounts.findLogin(CAS_SIGNS_IN)).toBeUndefined();
    });

    it('does nothing for an account that is disabled', async () => {
      await harness.accounts.disable(cas, { password: true, service: FORMER }, entry());
      await nothingBy(() => add(), 'not-theirs');
      await harness.accounts.enable(cas, entry());
      expect(await add()).toBe('added');
    });

    it('does nothing when another account signs in with the address', async () => {
      await harness.addServiceAccount(ann, 'of-ann', 'BEN@example.org');
      await nothingBy(() => add(firstPassword(ann, 'of-ann', 'other')), 'login-name-taken');
      expect(await harness.accounts.findLogin('ben@example.org')).toMatchObject({ accountId: ben });
    });

    it('[audit-trail] does all of it or nothing', async () => {
      const before = await written();
      await expect(add({ entry: refusedEntry() })).rejects.toThrow();
      const wrong = { ...firstPassword(cas, 'of-cas', 'new').session, entry: refusedEntry() };
      await expect(add({ session: wrong })).rejects.toThrow();
      expect(await harness.accounts.findLogin(CAS_SIGNS_IN)).toBeUndefined();
      expect([await open(), await written()]).toEqual([['s', 't', 'b'], before]);
    });

    it('[account-link] lets the account be disconnected with it', async () => {
      await add();
      const proven = { accountId: cas, passwordHash: 'new' };
      const off = { issuer: SERVICE, proven, entry: entry(), session: undefined };
      expect(await harness.serviceAccounts.disconnect(off)).toBe('disconnected');
      expect(await open()).toEqual(['b', 'new']);
    });

    it('says which account a person has', async () => {
      const of = (subject: string, issuer: string = SERVICE) =>
        harness.serviceAccounts.accountOf({ issuer, subject });
      expect(await of('of-cas')).toBe(cas);
      expect(await of('of-nobody')).toBeUndefined();
      expect(await of('of-cas', FORMER)).toBeUndefined();
    });
  },
);
