import { randomUUID } from 'node:crypto';
import type {
  AccountId,
  ConnectStep,
  ExternalIdentity,
  FoundForConnection,
  ServicePerson,
  ServiceAccounts,
  WaysToSignIn,
} from '@unlisted/core';
import { FakeServiceAuthProvider, SERVICE } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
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

const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const FORMER = 'https://former.example.org/';

describe.each(accountHarnesses())(
  '[contract-tests] ServiceAccountRepository, connecting: %s',
  (_name, create) => {
    let harness: AccountHarness;
    beforeEach(async () => {
      harness = await create();
    });
    afterEach(() => harness.close());

    const who = (subject: string, issuer = SERVICE): ServicePerson => ({
      ...{ issuer, subject },
      loginName: `${subject}@example.org`,
    });
    const proven = (accountId: AccountId, name: string) => ({
      accountId,
      passwordHash: `hash-of-${name}`,
    });
    const ofAnn = proven(ann, 'ann');
    const connects = (email = 'there@example.org') => ({
      connect: { identityId: randomUUID(), address: { email, isVerified: true } },
    });
    /** What was found, or undefined when nobody was asked. */
    const connect = async (
      account: { readonly accountId: AccountId; readonly passwordHash: string },
      person: ServicePerson,
      step: Partial<ConnectStep<unknown>> = {},
      ways: WaysToSignIn = BOTH,
    ): Promise<FoundForConnection | undefined> => {
      let seen: FoundForConnection | undefined;
      const answer = await harness.serviceAccounts.connect(person, account, ways, (found) => {
        seen = found;
        return { answer: 'decided', ...step };
      });
      expect(answer).toBe(seen === undefined ? undefined : 'decided');
      return seen;
    };
    const begun = (tokenHash: string, accountId: AccountId, method: 'local' | 'service') => ({
      session: { tokenHash, accountId, method },
      entry: entry(tokenHash, { accountId }),
      over: undefined,
    });
    /** Whom the service's sign-in finds. */
    const found = async (person: ServicePerson) => {
      let known: string | undefined;
      let disconnectedFrom: string | undefined;
      await harness.serviceAccounts.signIn(person, BOTH, (seen) => {
        known = seen.known?.account.id;
        ({ disconnectedFrom } = seen);
        return { answer: undefined };
      });
      return { known, disconnectedFrom };
    };
    const isSignedIn = async (tokenHash: string): Promise<boolean> =>
      (await harness.sessions.find(tokenHash, BOTH)) !== undefined;

    it('[account-link] connects an account, and the next sign-in finds it', async () => {
      const { accounts, serviceAccounts } = harness;
      await accounts.addLocal(local(ann), entry());
      const before = await accounts.find(ann);
      expect(await serviceAccounts.connectionOf(ann, SERVICE)).toEqual({
        ...{ connectedWith: undefined, hasPassword: true },
      });
      const first = await connect(ofAnn, who('there'), {
        ...connects(),
        entries: [entry('connected')],
        session: begun('new', ann, 'service'),
      });
      expect(first).toEqual({
        account: before,
        connectedWith: undefined,
        isPersonTaken: false,
        isOnlyAdmin: true,
      });
      expect(await accounts.find(ann)).toEqual(before);
      expect(await found(who('there'))).toEqual({ known: ann, disconnectedFrom: undefined });
      expect(await serviceAccounts.connectionOf(ann, SERVICE)).toEqual({
        connectedWith: { email: 'there@example.org', isVerified: true },
        hasPassword: true,
      });
      expect(await accounts.findLogin('ann@example.org')).toMatchObject({ accountId: ann });
      expect(await isSignedIn('new')).toBe(true);
      expect((await harness.entries()).map(({ id }) => id)).toEqual(
        expect.arrayContaining([idOf('connected'), idOf('new')]) as string[],
      );
      expect(await connect(ofAnn, who('there'))).toMatchObject({ connectedWith: 'there' });
    });

    it('[account-link] asks nobody unless the password is still that of an active account', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      await accounts.addLocal(local(ben), entry());
      for (const wrong of [
        { ...ofAnn, passwordHash: 'hash-of-ben' },
        { ...ofAnn, accountId: nobody },
      ]) {
        expect(await connect(wrong, who('there'), connects())).toBeUndefined();
      }
      await accounts.disable(ann, BOTH, entry());
      expect(await connect(ofAnn, who('there'), connects())).toBeUndefined();
      expect(await found(who('there'))).toMatchObject({ known: undefined });
    });

    it('[account-link] says who has the person already, and with whom the account is connected', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      await accounts.addLocal(local(ben), entry());
      await harness.connect(ben, 'of-ben');
      expect(await connect(ofAnn, who('of-ben'))).toMatchObject({
        ...{ isPersonTaken: true, connectedWith: undefined },
      });
      expect(await connect(proven(ben, 'ben'), who('of-ben'))).toMatchObject({
        ...{ isPersonTaken: false, connectedWith: 'of-ben' },
      });
      // Somebody else at another service.
      expect(await connect(ofAnn, who('of-ben', FORMER))).toMatchObject({ isPersonTaken: false });
      expect(await connect(proven(ben, 'ben'), who('new', FORMER))).toMatchObject({
        connectedWith: undefined,
      });
    });

    it('[account-link] has room for one person of a service at each account, whatever is decided', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann), entry());
      await accounts.addLocal(local(ben), entry());
      await connect(ofAnn, who('one'), connects());
      await expect(connect(ofAnn, who('two'), connects())).rejects.toThrow();
      await expect(connect(proven(ben, 'ben'), who('one'), connects())).rejects.toThrow();
      expect(await found(who('one'))).toMatchObject({ known: ann });
      expect(await found(who('two'))).toMatchObject({ known: undefined });
    });

    it('[account-link] says whether nobody else is an admin who can sign in', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann, { role: 'admin' }), entry());
      const isOnly = async (ways: WaysToSignIn = BOTH) =>
        (await connect(ofAnn, who('there'), {}, ways))?.isOnlyAdmin;
      const serviceOnly = { password: false, service: SERVICE };
      // Nobody can sign in at all then, and after connecting this one can.
      expect([await isOnly(), await isOnly(serviceOnly)]).toEqual([true, true]);
      await accounts.addLocal(local(ben, { role: 'admin' }), entry());
      expect([await isOnly(), await isOnly(serviceOnly)]).toEqual([false, true]);
      await harness.addServiceAdmin(cas, SERVICE);
      expect([await isOnly(), await isOnly(serviceOnly)]).toEqual([false, false]);
      await accounts.disable(ben, BOTH, entry());
      await accounts.disable(cas, BOTH, entry());
      expect([await isOnly(), await isOnly(serviceOnly)]).toEqual([true, true]);
    });

    it('[audit-trail] connects with everything that belongs to it, or not at all', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann, { role: 'admin' }), entry());
      const before = await harness.entries();
      for (const wrong of [
        { entries: [entry(), refusedEntry()] },
        { session: { ...begun('new', ann, 'service'), entry: refusedEntry() } },
      ]) {
        const step = { ...connects(), role: 'user', ...wrong } as const;
        await expect(connect(ofAnn, who('there'), step)).rejects.toThrow();
      }
      expect(await accounts.find(ann)).toMatchObject({ role: 'admin' });
      expect(await found(who('there'))).toMatchObject({ known: undefined });
      expect(await isSignedIn('new')).toBe(false);
      expect(await harness.entries()).toEqual(before);
      await connect(ofAnn, who('there'), { ...connects(), role: 'user' });
      expect(await accounts.find(ann)).toMatchObject({ role: 'user' });
    });

    describe('[account-link] disconnecting', () => {
      const disconnect = (
        more: Partial<Parameters<AccountHarness['serviceAccounts']['disconnect']>[0]> = {},
      ) =>
        harness.serviceAccounts.disconnect({
          ...{ issuer: SERVICE, proven: ofAnn, entry: entry(), session: undefined },
          ...more,
        });
      beforeEach(async () => {
        await harness.accounts.addLocal(local(ann), entry());
        await harness.accounts.addLocal(local(ben), entry());
        await harness.connect(ann, 'of-ann');
        await harness.connect(ben, 'of-ben');
      });

      it('takes the service away from this account only, and remembers whose it was', async () => {
        const before = await harness.accounts.find(ann);
        expect(await disconnect({ entry: entry('off') })).toBe('disconnected');
        expect(await found(who('of-ann'))).toEqual({ known: undefined, disconnectedFrom: ann });
        expect(await found(who('of-ben'))).toEqual({ known: ben, disconnectedFrom: undefined });
        expect(await found(who('of-ann', FORMER))).toMatchObject({ disconnectedFrom: undefined });
        expect(await harness.accounts.find(ann)).toEqual(before);
        expect(await harness.accounts.findLogin('ann@example.org')).toBeDefined();
        const entries = await harness.entries();
        expect(entries.map(({ id }) => id)).toContain(idOf('off'));
        // Nothing is left to do, so nothing is written down either.
        expect(await disconnect()).toBe('not-connected');
        expect(await harness.entries()).toHaveLength(entries.length);
      });

      it('ends the sessions of this account that began at the service', async () => {
        const { sessions } = harness;
        await sessions.add(session('ann-local', ann), entry());
        await sessions.add({ ...session('ann-service', ann), method: 'service' }, entry());
        await sessions.add({ ...session('ben-service', ben), method: 'service' }, entry());
        await disconnect({ session: begun('new', ann, 'local') });
        const names = ['ann-local', 'ann-service', 'ben-service', 'new'];
        expect(await Promise.all(names.map(isSignedIn))).toEqual([true, false, true, true]);
        // It does not come back with the service either.
        await connect(ofAnn, who('of-ann'), connects());
        expect(await isSignedIn('ann-service')).toBe(false);
      });

      it('[service-sessions] leaves nothing that an answer could still come for', async () => {
        const { sessions, serviceAccounts } = harness;
        const { session: added, ...rest } = begun('new', ann, 'service');
        await connect(ofAnn, who('of-ann'), {
          session: { ...rest, session: { ...added, refreshToken: 'sealed', answerAgeMs: 400 } },
        });
        const read = await sessions.find('new', BOTH);
        if (read?.answeredAt === undefined) throw new Error('There is no such session');
        expect(read.refreshToken).toBe('sealed');
        expect(read.startedAt.getTime() - read.answeredAt.getTime()).toBe(400);
        const question = await sessions.beginQuestion(read);
        if (question === undefined) throw new Error('Something else asks');
        await disconnect({ session: begun('next', ann, 'local') });
        const answer = { ...question, accountId: ann, refreshToken: 'sealed-2' };
        expect(
          await serviceAccounts.takeAnswer(answer, who('of-ann'), BOTH, () => ({
            ...{ answer: 'taken', vouches: true, role: 'admin' },
          })),
        ).toBeUndefined();
        expect((await harness.accounts.find(ann))?.role).toBe('user');
        expect(await isSignedIn('new')).toBe(false);
        expect((await sessions.find('next', BOTH))?.refreshToken).toBeUndefined();
        expect(await isSignedIn('next')).toBe(true);
      });

      it('does nothing unless the password is still that of an active account', async () => {
        const wrong = { ...ofAnn, passwordHash: 'hash-of-ben' };
        expect(await disconnect({ proven: wrong })).toBe('not-proven');
        await harness.accounts.disable(ann, BOTH, entry());
        expect(await disconnect()).toBe('not-proven');
        expect(await found(who('of-ann'))).toMatchObject({ known: ann });
      });

      it('leaves an account alone that has no password, because nothing else would be left', async () => {
        await harness.addServiceAdmin(cas, SERVICE);
        for (const passwordHash of ['', 'hash-of-cas']) {
          expect(await disconnect({ proven: { accountId: cas, passwordHash } })).toBe('not-proven');
        }
        expect(await harness.serviceAccounts.connectionOf(cas, SERVICE)).toMatchObject({
          hasPassword: false,
          connectedWith: {},
        });
      });

      it('[audit-trail] does all of it or nothing', async () => {
        await harness.sessions.add({ ...session('there', ann), method: 'service' }, entry());
        await expect(disconnect({ entry: refusedEntry() })).rejects.toThrow();
        const wrong = { ...begun('new', ann, 'local'), entry: refusedEntry() };
        await expect(disconnect({ session: wrong })).rejects.toThrow();
        expect(await found(who('of-ann'))).toEqual({ known: ann, disconnectedFrom: undefined });
        expect([await isSignedIn('there'), await isSignedIn('new')]).toEqual([true, false]);
      });

      it('forgets whose it was when they are connected again, here or with another account', async () => {
        await disconnect();
        await connect(ofAnn, who('of-ann'), connects());
        expect(await found(who('of-ann'))).toEqual({ known: ann, disconnectedFrom: undefined });
        await disconnect();
        await disconnect({ proven: proven(ben, 'ben') });
        await connect(proven(ben, 'ben'), who('of-ann'), connects());
        expect(await found(who('of-ann'))).toEqual({ known: ben, disconnectedFrom: undefined });
        // And now it was this one's.
        await disconnect({ proven: proven(ben, 'ben') });
        expect(await found(who('of-ann'))).toMatchObject({ disconnectedFrom: ben });
      });
    });

    it('[oidc-login] counts the active accounts that belong to another service only', async () => {
      const { accounts } = harness;
      const count = () => accounts.countOfOtherServices(SERVICE);
      await accounts.addLocal(local(ann), entry());
      expect(await count()).toBe(0);
      await harness.addServiceAdmin(ben, FORMER);
      await harness.addServiceAdmin(cas, SERVICE);
      expect(await count()).toBe(1);
      await harness.connect(ben, 'of-ben');
      expect(await count()).toBe(0);
      expect(await accounts.countOfOtherServices(FORMER)).toBe(1);
      await accounts.disable(cas, BOTH, entry());
      expect(await accounts.countOfOtherServices(FORMER)).toBe(0);
    });

    describe('[account-link] two at the same moment', () => {
      const GROUPS = { adminGroup: 'admins', userGroup: 'users' };
      const ada: ExternalIdentity = { ...new FakeServiceAuthProvider().person, groups: ['users'] };
      const withoutAdminRight = { withoutAdminRight: true };
      let service: ServiceAccounts;
      beforeEach(async () => {
        service = harness.withRules(GROUPS, BOTH);
        await harness.accounts.addLocal(local(ann), entry());
        await harness.accounts.addLocal(local(ben), entry());
      });
      const connected = async (): Promise<number> =>
        (await harness.entries()).filter(({ action }) => action === 'service-connected').length;

      it('connect once', async () => {
        const answers = await Promise.all(
          [1, 2, 3].map(() => service.connect(ada, ofAnn, withoutAdminRight)),
        );
        expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
        expect(await connected()).toBe(1);
      });

      it('give one person to one of two accounts', async () => {
        const answers = await Promise.all(
          [ofAnn, proven(ben, 'ben')].map((each) => service.connect(ada, each, withoutAdminRight)),
        );
        expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
        expect(answers).toContainEqual({ ok: false, reason: 'person-has-account' });
        expect(await connected()).toBe(1);
      });

      it('give one account to one of two people', async () => {
        const bea = { ...ada, subject: 'person-8' };
        const answers = await Promise.all(
          [ada, bea].map((each) => service.connect(each, ofAnn, withoutAdminRight)),
        );
        expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
        expect(answers).toContainEqual({ ok: false, reason: 'account-has-service' });
      });

      it('leave an admin when the other one loses the right', async () => {
        for (const id of [ann, ben]) {
          await harness.accounts.setRole(id, 'admin', BOTH, entry());
        }
        const [answer, changed] = await Promise.all([
          service.connect(ada, ofAnn, withoutAdminRight),
          harness.accounts.setRole(ben, 'user', BOTH, entry()),
        ]);
        expect(answer).toEqual({ ok: true });
        const roles = await Promise.all(
          [ann, ben].map(async (id) => (await harness.accounts.find(id))?.role),
        );
        expect(roles).toEqual(changed === 'changed' ? ['admin', 'user'] : ['user', 'admin']);
      });

      it('never leave a session from the service at an account that is disconnected', async () => {
        for (let round = 0; round < 5; round += 1) {
          await service.connect(ada, ofAnn, withoutAdminRight);
          const name = `round-${String(round)}`;
          await Promise.all([
            service.accountFor(ada, (accountId) => begun(name, accountId, 'service')),
            service.disconnect(ofAnn),
          ]);
          await service.connect(ada, ofAnn, withoutAdminRight);
          expect(await isSignedIn(name)).toBe(false);
          await service.disconnect(ofAnn);
        }
      });
    });
  },
);
