import { randomUUID } from 'node:crypto';
import type {
  AccountId,
  AnswerForSession,
  ExternalIdentity,
  FoundForAnswer,
  FoundForService,
  ServiceAnswerStep,
  ServicePerson,
  ServiceSignInStep,
  StoredSession,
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
  refusedEntry,
  session,
  type AccountHarness,
} from './test-support.js';
import { START } from '../test-support.js';

const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const GROUPS = { adminGroup: 'unlisted-admins', userGroup: 'unlisted-users' };

describe.each(accountHarnesses())(
  '[contract-tests] ServiceAccountRepository: %s',
  (_name, create) => {
    let harness: AccountHarness;
    beforeEach(async () => {
      harness = await create();
    });
    afterEach(() => harness.close());

    const who = (subject: string, more: Partial<ServicePerson> = {}): ServicePerson => ({
      issuer: SERVICE,
      subject,
      loginName: `${subject}@example.org`,
      ...more,
    });
    const signIn = (
      person: ServicePerson,
      step: Partial<ServiceSignInStep<unknown>> = {},
      ways: WaysToSignIn = BOTH,
    ): Promise<FoundForService> => {
      let seen: FoundForService | undefined;
      return harness.serviceAccounts
        .signIn(person, ways, (found) => {
          seen = found;
          return { answer: undefined, ...step };
        })
        .then(() => {
          if (seen === undefined) throw new Error('Nobody was asked');
          return seen;
        });
    };
    const add = (
      id: AccountId,
      person: ServicePerson,
      more: Partial<NonNullable<ServiceSignInStep<unknown>['add']>> = {},
    ): Promise<FoundForService> =>
      signIn(person, {
        add: {
          id,
          identityId: randomUUID(),
          displayName: 'Zoë Example',
          role: 'user',
          address: { email: person.loginName, isVerified: true },
          ...more,
        },
        entries: [entry()],
      });
    const isSignedIn = async (tokenHash: string): Promise<boolean> =>
      (await harness.sessions.find(tokenHash)) !== undefined;

    it('[oidc-matching] adds an account with its entry, and finds it again only by both of its names', async () => {
      const nobodyYet = { known: undefined, isAddressTaken: false, hasAdmin: false };
      const details = { account: ann, role: 'admin' };
      const account = { id: ann, displayName: 'Zoë Example', role: 'admin' } as const;
      const address = { email: 'Ann@example.org', isVerified: false };
      const found = await signIn(who('ann'), {
        add: { ...account, identityId: randomUUID(), address },
        entries: [entry('one', { action: 'account-added', details })],
      });
      expect(found).toEqual(nobodyYet);
      const added = {
        ...{ ...account, email: 'Ann@example.org', status: 'active' },
        addressKnownBy: 'nobody',
      };
      expect(await harness.accounts.find(ann)).toEqual(added);
      expect(await harness.entries()).toEqual([
        { id: idOf('one'), accountId: undefined, action: 'account-added', details },
      ]);
      expect(await signIn(who('ann'))).toEqual({
        known: { account: added, address, hasPassword: false, isLastAdmin: true },
        isAddressTaken: false,
        hasAdmin: true,
      });
      expect(await harness.accounts.findLogin('ann@example.org')).toBeUndefined();
      for (const other of [
        who('ANN'),
        who('ann '),
        who('_nn'),
        who('%'),
        who(''),
        who('ann', { issuer: SERVICE.slice(0, -1) }),
      ]) {
        expect(await signIn({ ...other, loginName: 'x@example.org' })).toEqual({
          ...nobodyYet,
          hasAdmin: true,
        });
      }
    });

    it('[oidc-matching] says whether another account has the address, however it is written', async () => {
      const { accounts } = harness;
      await accounts.addLocal(local(ann, { email: 'Ann@Example.org' }), entry());
      await add(ben, who('ben'), { address: { email: 'ÉLAN@example.org', isVerified: false } });
      for (const [loginName, isTaken] of [
        ['ann@example.org', true],
        ['élan@example.org', true],
        ['elan@example.org', false],
        ['nn@example.org', false],
        ['%@example.org', false],
      ] as const) {
        expect(await signIn(who('new', { loginName }))).toMatchObject({ isAddressTaken: isTaken });
      }
      // Their own one is not another one's.
      expect(await signIn(who('ben', { loginName: 'élan@example.org' }))).toMatchObject({
        known: { account: { id: ben } },
        isAddressTaken: false,
      });
      expect(await signIn(who('ben', { loginName: 'ann@example.org' }))).toMatchObject({
        known: { account: { id: ben } },
        isAddressTaken: true,
      });
    });

    it('[first-start] says whether there is an active admin, in whatever way they sign in', async () => {
      const { accounts } = harness;
      const both = async () => [(await signIn(who('new'))).hasAdmin, await accounts.hasAdmin()];
      await accounts.addLocal(local(ann), entry());
      expect(await both()).toEqual([false, false]);
      await harness.addServiceAdmin(cas, 'https://former.example.org/');
      expect(await both()).toEqual([true, true]);
      await accounts.setRole(cas, 'user', BOTH, entry());
      expect(await both()).toEqual([false, false]);
      await accounts.addLocal(local(ben, { role: 'admin' }), entry());
      expect(await both()).toEqual([true, true]);
    });

    it('[oidc-matching] says whether it is the last admin who can sign in, and has a password', async () => {
      const { accounts } = harness;
      await add(ann, who('ann'), { role: 'admin' });
      await add(cas, who('cas'));
      const isLast = async (ways: WaysToSignIn, subject = 'ann') =>
        (await signIn(who(subject), {}, ways)).known?.isLastAdmin;
      expect(await isLast(BOTH)).toBe(true);
      expect(await isLast(BOTH, 'cas')).toBe(false);
      await accounts.addLocal(local(ben, { role: 'admin' }), entry());
      expect(await isLast(BOTH)).toBe(false);
      expect(await isLast({ password: false, service: SERVICE })).toBe(true);
      await accounts.setRole(cas, 'admin', BOTH, entry());
      await accounts.disable(ben, BOTH, entry());
      expect(await isLast(BOTH)).toBe(false);
      await accounts.disable(cas, BOTH, entry());
      expect(await isLast(BOTH)).toBe(true);
      await harness.connect(ben, 'ben');
      expect(await signIn(who('ben'))).toMatchObject({
        known: { hasPassword: true, account: { status: 'disabled' } },
      });
    });

    it('[oidc-matching] changes what it is told to, and nothing of anybody else', async () => {
      const { accounts, sessions } = harness;
      for (const [id, name] of [
        [ann, 'ann'],
        [ben, 'ben'],
      ] as const) {
        await add(id, who(name));
        await sessions.add(session(name, id), entry());
      }
      const others = await accounts.find(ben);
      harness.clock.advanceMs(1);
      await signIn(who('ann'), { role: 'admin', entries: [entry('right')] });
      expect(await accounts.find(ann)).toMatchObject({ role: 'admin', email: 'ann@example.org' });
      expect((await harness.entries()).at(-1)).toMatchObject({ id: idOf('right') });

      const address = { email: 'new@example.org', isVerified: false };
      await signIn(who('ann'), { address });
      expect(await accounts.find(ann)).toMatchObject({ role: 'admin', email: 'ann@example.org' });
      expect(await signIn(who('ann'))).toMatchObject({ known: { address } });
      await signIn(who('ann'), { email: 'New@example.org' });
      expect(await accounts.find(ann)).toMatchObject({ role: 'admin', email: 'New@example.org' });
      expect(await signIn(who('ann'))).toMatchObject({ known: { address } });
      expect(await isSignedIn('ann')).toBe(true);

      await signIn(who('ann'), { endsSessions: true });
      expect([await isSignedIn('ann'), await isSignedIn('ben')]).toEqual([false, true]);
      expect(await accounts.find(ben)).toEqual(others);
      expect(await signIn(who('ben'))).toMatchObject({
        known: { address: { email: 'ben@example.org', isVerified: true } },
      });
    });

    it('[audit-trail] does all of it or nothing', async () => {
      const { accounts, sessions } = harness;
      await add(ann, who('ann'));
      await sessions.add(session('a', ann), entry());
      const before = await harness.entries();
      const all = {
        role: 'admin',
        email: 'new@example.org',
        address: { email: 'new@example.org', isVerified: false },
        endsSessions: true,
      } as const;
      await expect(
        signIn(who('ann'), { ...all, entries: [entry(), refusedEntry()] }),
      ).rejects.toThrow();
      await expect(
        signIn(who('ben'), {
          add: {
            id: ben,
            identityId: randomUUID(),
            displayName: 'Ben Example',
            role: 'user',
            address: { email: 'ben@example.org', isVerified: true },
          },
          entries: [refusedEntry()],
        }),
      ).rejects.toThrow();
      await expect(
        harness.serviceAccounts.signIn(who('ann'), BOTH, () => {
          throw new Error('made-up');
        }),
      ).rejects.toThrow('made-up');
      expect(await accounts.find(ann)).toMatchObject({ role: 'user', email: 'ann@example.org' });
      expect(await signIn(who('ann'))).toMatchObject({
        known: { address: { email: 'ann@example.org', isVerified: true } },
      });
      expect(await isSignedIn('a')).toBe(true);
      expect(await accounts.find(ben)).toBeUndefined();
      expect(await signIn(who('ben'))).toMatchObject({ known: undefined });
      expect(await harness.entries()).toEqual(before);
    });

    describe('[sessions] the session that begins with it', () => {
      const begun = (tokenHash: string, accountId: AccountId, replaces?: string) => ({
        session: { tokenHash, accountId, method: 'service', replaces } as const,
        entry: entry(tokenHash, { accountId }),
        over: { startedBefore: new Date(0), seenBefore: new Date(0) },
      });

      it('is there together with a new account, and with one that is known', async () => {
        const account = { id: ann, identityId: randomUUID(), displayName: 'Ann Example' };
        const address = { email: 'ann@example.org', isVerified: true };
        await signIn(who('ann'), {
          add: { ...account, role: 'admin', address },
          session: begun('first', ann),
        });
        const now = harness.clock.now();
        expect(await harness.sessions.find('first')).toMatchObject({
          ...{ accountId: ann, method: 'service', role: 'admin' },
          ...{ startedAt: now, lastSeenAt: now },
        });
        harness.clock.advanceMs(1000);
        await signIn(who('ann'), { session: begun('second', ann) });
        expect([await isSignedIn('first'), await isSignedIn('second')]).toEqual([true, true]);
        expect(await harness.entries()).toMatchObject([
          { id: idOf('first'), accountId: ann, action: 'login' },
          { id: idOf('second'), accountId: ann, action: 'login' },
        ]);
      });

      it('takes the place of the one that the browser had, and of nobody else', async () => {
        await add(ann, who('ann'));
        await add(ben, who('ben'));
        await harness.sessions.add(session('of-ann', ann), entry());
        await harness.sessions.add(session('of-ben', ben), entry());
        await signIn(who('ann'), { session: begun('new', ann, 'of-ben') });
        expect(await isSignedIn('of-ben')).toBe(true);
        await signIn(who('ann'), { session: begun('newer', ann, 'of-ann') });
        expect(await Promise.all(['of-ann', 'new', 'newer'].map(isSignedIn))).toEqual([
          false,
          true,
          true,
        ]);
      });

      it('ends the one that was not used for the longest time when there are too many', async () => {
        await add(ann, who('ann'));
        for (let index = 0; index < 21; index += 1) {
          await signIn(who('ann'), { session: begun(`s${String(index)}`, ann) });
          harness.clock.advanceMs(1000);
        }
        expect([await isSignedIn('s0'), await isSignedIn('s1')]).toEqual([false, true]);
      });

      it('is not there when anything else of the step fails, and then nothing else is', async () => {
        await add(ann, who('ann'));
        const wrong = { ...begun('one', ann), entry: refusedEntry() };
        await expect(signIn(who('ann'), { role: 'admin', session: wrong })).rejects.toThrow();
        await expect(
          signIn(who('ann'), { session: begun('two', ann), entries: [refusedEntry()] }),
        ).rejects.toThrow();
        expect([await isSignedIn('one'), await isSignedIn('two')]).toEqual([false, false]);
        expect(await harness.accounts.find(ann)).toMatchObject({ role: 'user' });
      });

      it('never outlasts an account that is disabled at the same moment', async () => {
        const service = harness.withRules({}, BOTH);
        const { person } = new FakeServiceAuthProvider();
        await service.accountFor(person);
        const [id] = (await harness.entries()).map(({ details }) => details['account']);
        const known = id as AccountId;
        for (let round = 0; round < 5; round += 1) {
          const name = `round-${String(round)}`;
          const [answer] = await Promise.all([
            service.accountFor(person, (accountId) => begun(name, accountId)),
            harness.accounts.disable(known, BOTH, entry()),
          ]);
          expect(await isSignedIn(name)).toBe(false);
          // It began before that, or it did not begin.
          const began = (await harness.entries()).some((each) => each.id === idOf(name));
          expect(answer.ok).toBe(began);
          await harness.accounts.enable(known, entry());
          // Nothing of it comes back with the account.
          expect(await isSignedIn(name)).toBe(false);
        }
      });
    });

    describe('with the rules of the app', () => {
      const ada: ExternalIdentity = {
        ...new FakeServiceAuthProvider().person,
        groups: [GROUPS.adminGroup],
      };

      it('[oidc-matching] makes one account for somebody who comes twice at the same moment', async () => {
        const accounts = harness.withRules(GROUPS, BOTH);
        const answers = await Promise.all([1, 2, 3].map(() => accounts.accountFor(ada)));
        expect(new Set(answers.map((each) => JSON.stringify(each))).size).toBe(1);
        expect(answers[0]).toMatchObject({ ok: true });
        expect((await harness.entries()).map(({ action }) => action)).toEqual(['account-added']);
      });

      it('[first-start] gives one account to two of the group for admins who come at the same moment', async () => {
        const service = harness.withRules({ ...GROUPS, automaticAccounts: false }, BOTH);
        const bea = { ...ada, subject: 'person-8', email: 'bea@example.org' };
        const answers = await Promise.all([ada, bea].map((each) => service.accountFor(each)));
        expect(answers.map(({ ok }) => ok).toSorted()).toEqual([false, true]);
        expect(answers).toContainEqual({ ok: false, reason: 'no-account' });
        expect(await harness.accounts.adminsFrom(SERVICE)).toHaveLength(1);
      });

      it.each([true, false])(
        '[first-start] has one outcome when the one-time code is used at the same moment (%j)',
        async (automaticAccounts) => {
          const service = harness.withRules({ ...GROUPS, automaticAccounts }, BOTH);
          const typed = local(ann, { role: 'admin', email: ada.email, loginName: ada.email });
          const [fromService, withCode] = await Promise.all([
            service.accountFor(ada),
            harness.accounts.addFirstAdmin(typed, entry(), { service: SERVICE, admins: [] }),
          ]);
          expect([fromService.ok, withCode]).toEqual(
            fromService.ok ? [true, 'has-admin'] : [false, 'added'],
          );
          expect(await harness.accounts.adminsFrom(SERVICE)).toHaveLength(fromService.ok ? 1 : 0);
          expect((await harness.accounts.find(ann)) === undefined).toBe(fromService.ok);
        },
      );

      it('[oidc-matching] leaves an admin when the other one loses the right at the same moment', async () => {
        const service = harness.withRules(GROUPS, BOTH);
        const first = await service.accountFor(ada);
        if (!first.ok) throw new Error('refused');
        await harness.accounts.addLocal(local(ben, { role: 'admin' }), entry());
        const [answer, changed] = await Promise.all([
          service.accountFor({ ...ada, groups: [GROUPS.userGroup] }),
          harness.accounts.setRole(ben, 'user', BOTH, entry()),
        ]);
        expect(answer).toEqual(first);
        const roles = await Promise.all(
          [first.accountId, ben].map(async (id) => (await harness.accounts.find(id))?.role),
        );
        expect(roles).toEqual(changed === 'changed' ? ['admin', 'user'] : ['user', 'admin']);
      });
    });

    describe('[service-sessions] an answer about a session that is open', () => {
      const ada: ExternalIdentity = { ...new FakeServiceAuthProvider().person, subject: 'ada' };
      const VOUCHES: ServiceAnswerStep<string> = { answer: 'taken', vouches: true };

      /** A session of this account that began at the service. */
      const open = async (tokenHash: string, id: AccountId): Promise<void> => {
        const added = { ...session(tokenHash, id), method: 'service' } as const;
        await harness.sessions.add({ ...added, refreshToken: `sealed-${tokenHash}` }, entry());
      };
      const read = async (tokenHash: string): Promise<StoredSession> => {
        const found = await harness.sessions.find(tokenHash);
        if (found === undefined) throw new Error('There is no such session');
        return found;
      };
      const ask = async (tokenHash: string): Promise<AnswerForSession> => {
        const stored = await read(tokenHash);
        const question = await harness.sessions.beginQuestion(stored);
        if (question === undefined) throw new Error('Something else asks');
        return { ...question, accountId: stored.accountId, refreshToken: `next-${tokenHash}` };
      };
      const take = async (
        answer: AnswerForSession,
        step: ServiceAnswerStep<string> = VOUCHES,
        subject = 'ada',
      ): Promise<{ answer: string | undefined; found: FoundForAnswer | undefined }> => {
        let found: FoundForAnswer | undefined;
        const taken = await harness.serviceAccounts.takeAnswer(
          answer,
          { issuer: SERVICE, subject },
          BOTH,
          (each) => {
            found = each;
            return step;
          },
        );
        return { answer: taken, found };
      };
      const later = (milliseconds: number): Date => new Date(START.getTime() + milliseconds);

      beforeEach(async () => {
        await add(ann, who('ada'), { role: 'admin' });
        await open('a1', ann);
        harness.clock.advanceMs(1000);
      });

      it('is stored with the next token, as the time of the last answer', async () => {
        const question = await ask('a1');
        harness.clock.advanceMs(500);
        const { answer, found } = await take(question);
        expect(answer).toBe('taken');
        expect(found).toMatchObject({
          known: { account: { id: ann, role: 'admin' }, isLastAdmin: true, hasPassword: false },
          hasNewerAnswer: false,
        });
        const after = await read('a1');
        expect(after).toMatchObject({ refreshToken: 'next-a1', answeredAt: later(1500) });
        expect(after.askedAt).toBeUndefined();
      });

      it('leaves the token when the service gave no other one', async () => {
        await take({ ...(await ask('a1')), refreshToken: undefined });
        expect(await read('a1')).toMatchObject({
          refreshToken: 'sealed-a1',
          answeredAt: later(1000),
        });
      });

      it('that is not enough to go on is still a question, and only its token is kept', async () => {
        const question = await ask('a1');
        await take(question, { answer: 'no', vouches: false });
        const after = { refreshToken: 'next-a1', answeredAt: START, askedAt: later(1000) };
        expect(await read('a1')).toMatchObject(after);
        await take({ ...question, refreshToken: undefined }, { answer: 'no', vouches: false });
        expect(await read('a1')).toMatchObject(after);
      });

      it('changes the right, writes the entries and ends all sessions in the same step', async () => {
        await open('a2', ann);
        const before = (await harness.entries()).length;
        const details = { account: ann };
        await take(await ask('a1'), {
          ...VOUCHES,
          role: 'user',
          entries: [entry('taken', { action: 'admin-right-taken', details })],
        });
        expect([(await read('a1')).role, (await read('a2')).role]).toEqual(['user', 'user']);
        expect((await harness.entries()).slice(before)).toEqual([
          { id: idOf('taken'), accountId: undefined, action: 'admin-right-taken', details },
        ]);
        await take(await ask('a2'), { answer: 'no', vouches: false, endsSessions: true });
        expect([await isSignedIn('a1'), await isSignedIn('a2')]).toEqual([false, false]);
      });

      it('changes nothing at all when one part of it fails', async () => {
        const question = await ask('a1');
        const before = await read('a1');
        const step = { ...VOUCHES, role: 'user', endsSessions: true } as const;
        await expect(take(question, { ...step, entries: [refusedEntry()] })).rejects.toThrow();
        expect(await read('a1')).toEqual(before);
        expect((await take(question)).answer).toBe('taken');
      });

      it('counts only for the last question of a session that is there', async () => {
        const old = await ask('a1');
        harness.clock.advanceMs(1000);
        const question = await ask('a1');
        const before = await read('a1');
        const nobodyAsked = { answer: undefined, found: undefined };
        const ends = { ...VOUCHES, role: 'user', endsSessions: true } as const;
        expect(await take(old, ends)).toEqual(nobodyAsked);
        expect(await take({ ...question, accountId: ben }, ends)).toEqual(nobodyAsked);
        expect(await read('a1')).toEqual(before);
        expect((await take(question)).answer).toBe('taken');
        // It has its answer.
        expect(await take(question, ends)).toEqual(nobodyAsked);
        const last = await ask('a1');
        await harness.sessions.remove('a1');
        expect(await take(last, ends)).toEqual(nobodyAsked);
        expect(await harness.accounts.find(ann)).toMatchObject({ role: 'admin' });
      });

      it('is about nobody when the person has no account, or not the one of the session', async () => {
        await add(ben, who('ben'));
        const question = await ask('a1');
        const step = { answer: 'no', vouches: false, role: 'admin' } as const;
        for (const subject of ['ben', 'cas', 'ADA', 'ada ', '%']) {
          const { found } = await take(question, step, subject);
          expect(found).toEqual({ known: undefined, hasNewerAnswer: false });
        }
        expect(await harness.accounts.find(ben)).toMatchObject({ role: 'user' });
      });

      it('knows when the service has said something later about the same account', async () => {
        await open('a2', ann);
        const isOlder = async (question: AnswerForSession): Promise<boolean | undefined> =>
          (await take(question, { answer: 'no', vouches: false })).found?.hasNewerAnswer;
        // Neither a session with a password nor one of somebody else says anything about the service.
        const first = await ask('a1');
        harness.clock.advanceMs(1000);
        await add(ben, who('ben'));
        await open('b', ben);
        await harness.sessions.add(session('password', ann), entry());
        // `a2` began at the moment of this question, so nobody knows which of them was first.
        expect(await isOlder(first)).toBe(true);
        const second = await ask('a1');
        expect(await isOlder(second)).toBe(false);
        harness.clock.advanceMs(1000);
        const other = await ask('a2');
        expect(await isOlder(second)).toBe(false);
        await take(other);
        expect(await isOlder(second)).toBe(true);
        harness.clock.advanceMs(1000);
        const third = await ask('a1');
        expect(await isOlder(third)).toBe(false);
        // A sign-in, without a refresh token.
        const late = { ...session('a3', ann), method: 'service' } as const;
        await harness.sessions.add(late, entry());
        expect(await isOlder(third)).toBe(true);
      });

      it('takes the rules of the app, also beside an admin who loses the right at that moment', async () => {
        await harness.accounts.addLocal(local(ben, { role: 'admin' }), entry());
        const service = harness.withRules(GROUPS, BOTH);
        const [follows, changed] = await Promise.all([
          service.follow({ ...ada, groups: [GROUPS.userGroup] }, await ask('a1')),
          harness.accounts.setRole(ben, 'user', BOTH, entry()),
        ]);
        expect(follows).toBe(true);
        const roles = await Promise.all(
          [ann, ben].map(async (id) => (await harness.accounts.find(id))?.role),
        );
        expect(roles).toEqual(changed === 'changed' ? ['admin', 'user'] : ['user', 'admin']);
        expect(await service.follow({ ...ada, groups: [] }, await ask('a1'))).toBe(false);
        expect(await isSignedIn('a1')).toBe(false);
      });
    });
  },
);
