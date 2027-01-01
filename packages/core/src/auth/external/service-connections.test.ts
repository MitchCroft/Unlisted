import { inspect } from 'node:util';
import { FakeServiceAuthProvider, SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { Account, WaysToSignIn } from '../../ports/account-repository.js';
import { SERVICE_LOGIN_MS } from '../../ports/auth-provider.js';
import { TRIES } from '../sign-in-limits.js';
import type { ConnectAnswer, ServiceConnections } from './service-connections.js';
import type { ServiceRules } from './service-rules.js';
import type { ServiceSignIn, ServiceSignInResult } from './service-sign-in.js';

/** All data is synthetic. */
const HERE = '192.0.2.1';
const SERVICE_ONLY = { password: false, service: SERVICE } as const;
const GROUPS = { adminGroup: 'admins', userGroup: 'users' } as const;
const waitingOf = (result: ServiceSignInResult): Secret | undefined =>
  'waiting' in result ? result.waiting : undefined;
const no = (reason: string): object => ({ ok: false, reason });

describe('connecting a password account with the service', () => {
  let app: SignInSetup;
  let provider: FakeServiceAuthProvider;
  let signIn: ServiceSignIn;
  let connections: ServiceConnections;
  let ann: AccountId;

  const withRules = (rules: Partial<ServiceRules>, ways?: WaysToSignIn): void => {
    ({ signIn, connections } = app.serviceWith(provider, rules, ways));
  };
  beforeEach(async () => {
    app = new SignInSetup();
    provider = new FakeServiceAuthProvider();
    withRules({});
    ann = await app.addAccount('ada@example.org');
  });

  const person = (more: Partial<FakeServiceAuthProvider['person']>): void => {
    provider.person = { ...provider.person, ...more };
  };
  /** Somebody goes to the service and comes back. */
  const visit = async (connects?: AccountId) => {
    const begun = await signIn.begin(HERE, connects);
    if (!begun.ok) throw new Error(begun.reason);
    const { login, redirectUrl } = begun;
    const returned = provider.visit(redirectUrl);
    return signIn.finish({ login, returned, from: HERE, session: undefined });
  };
  /** The same, when they are not signed in by it. What waits then is for a cookie of this browser. */
  const waitsAfter = async (connects?: AccountId): Promise<Secret> => {
    const waiting = waitingOf(await visit(connects));
    if (waiting === undefined) throw new Error('Nothing waits');
    return waiting;
  };
  const connect = (
    waiting: Secret | undefined,
    more: Partial<Omit<Parameters<ServiceConnections['connect']>[0], 'waiting'>> = {},
  ): Promise<ConnectAnswer> =>
    connections.connect({
      accountId: undefined,
      password: new Secret(app.password),
      withoutAdminRight: false,
      from: HERE,
      browser: undefined,
      session: undefined,
      waiting,
      ...more,
    });
  const disconnect = (
    accountId: AccountId = ann,
    password: string = app.password,
    session?: Secret,
  ) =>
    connections.disconnect({
      ...{ accountId, password: new Secret(password), session },
      ...{ from: HERE, browser: undefined },
    });
  /** As an account of a person who came from the service, without a password. */
  const comesFromService = async (subject: string, email: string): Promise<AccountId> => {
    const before = provider.person;
    person({ subject, email });
    const result = await visit();
    provider.person = before;
    const signedIn = result.ok ? await app.sessions.find(result.token) : undefined;
    if (signedIn === undefined) throw new Error('refused');
    return signedIn.accountId;
  };
  const stored = (id: AccountId = ann): Account | undefined => app.data.accounts.get(id);
  const everything = (): string => inspect(app.data, { depth: Infinity });
  const actions = (): readonly string[] => app.data.entries.map(({ action }) => action);

  describe('[account-link] after signing in there, when an account has the address', () => {
    it('takes the password once, and then the service is enough', async () => {
      const before = stored();
      const result = await visit();
      expect(result).toMatchObject({ ok: false, outcome: 'address-taken' });
      const answer = await connect(waitingOf(result));
      if (!answer.ok || answer.signedIn === undefined) throw new Error('refused');
      expect(answer.signedIn.accountId).toBe(ann);
      expect(await app.sessions.find(answer.signedIn.token)).toMatchObject({
        ...{ accountId: ann, method: 'service' },
      });
      expect(await visit()).toMatchObject({ ok: true });
      // The password stays, and so does everything else.
      expect(await app.signIn('ada@example.org')).toMatchObject({ ok: true, accountId: ann });
      expect(stored()).toEqual(before);
      expect(app.data.accounts.size).toBe(1);
    });

    it('works while nobody signs in with a password, for this one step', async () => {
      withRules({}, SERVICE_ONLY);
      expect(await connect(await waitsAfter())).toMatchObject({ ok: true });
      expect(await visit()).toMatchObject({ ok: true });
    });

    it('needs no address that the service vouches for', async () => {
      person({ emailVerified: false });
      const waiting = await waitsAfter();
      expect(connections.waitingFor(waiting, undefined)).toEqual({
        email: 'ada@example.org',
        isVerified: false,
        displayName: 'Ada Example',
      });
      expect(await connect(waiting)).toMatchObject({ ok: true });
    });

    it('changes nothing for a wrong password, and can be tried again', async () => {
      const waiting = await waitsAfter();
      const before = everything();
      expect(await connect(waiting, { password: new Secret('wrong') })).toEqual(no('refused'));
      expect(everything()).toBe(before);
      expect(await connect(waiting)).toMatchObject({ ok: true });
      // What was proven is used up.
      expect(connections.waitingFor(waiting, undefined)).toBeUndefined();
      expect(await connect(waiting)).toEqual(no('nothing-waits'));
    });

    it('says the same for every account that has no password that is right', async () => {
      await comesFromService('person-8', 'bea@example.org');
      person({ email: 'bea@example.org' });
      const withoutPassword = await waitsAfter();
      const { work } = app.hasher;
      expect(await connect(withoutPassword)).toEqual(no('refused'));
      // And it takes as long.
      expect(app.hasher.work).toBe(work + 1);

      person({ email: 'ada@example.org' });
      const disabled = await waitsAfter();
      await app.accounts.disable(app.admin, ann);
      expect(await connect(disabled)).toEqual(no('refused'));
      expect(app.data.identities).toHaveLength(1);
    });

    it('takes no password that was replaced while it was looked at', async () => {
      const waiting = await waitsAfter();
      const verify = app.hasher.verify.bind(app.hasher);
      vi.spyOn(app.hasher, 'verify').mockImplementation(async (...given) => {
        const isRight = await verify(...given);
        await app.accounts.setPassword(ann, new Secret('another long password'), ann);
        return isRight;
      });
      expect(await connect(waiting)).toEqual(no('refused'));
      expect(app.data.identities).toEqual([]);
    });

    it('is for the browser that came back, and for 15 minutes', async () => {
      const waiting = await waitsAfter();
      expect(await connect(undefined)).toEqual(no('nothing-waits'));
      expect(await connect(new Secret('made-up'))).toEqual(no('nothing-waits'));
      // Not for an account that somebody is signed in to: it would be another step.
      expect(await connect(waiting, { accountId: ann })).toEqual(no('nothing-waits'));
      expect(connections.waitingFor(waiting, ann)).toBeUndefined();
      await app.timers.advance(SERVICE_LOGIN_MS - 1);
      expect(connections.waitingFor(waiting, undefined)).toBeDefined();
      await app.timers.advance(1);
      expect(connections.waitingFor(waiting, undefined)).toBeUndefined();
      expect(await connect(waiting)).toEqual(no('nothing-waits'));
    });

    it('[abuse-limits] counts wrong passwords together with those of the sign-in', async () => {
      const waiting = await waitsAfter();
      const wrong = { password: new Secret('wrong') };
      for (let index = 1; index < TRIES.perLogin; index += 1) await connect(waiting, wrong);
      expect(await app.signIn('ada@example.org', 'wrong')).toEqual(no('refused'));
      const wait = { ok: false, reason: 'wait', seconds: 180 };
      expect(await connect(waiting)).toEqual(wait);
      expect(await app.signIn('ada@example.org')).toEqual(wait);
      await app.failed.stop();
      expect(app.audit.written).toMatchObject([
        { action: 'login-refused', details: { why: 'address-has-account', times: 1 } },
        { action: 'login-refused-to-account', details: { why: 'wrong-password', times: 5 } },
        { action: 'login-refused', details: { why: 'too-many-tries', times: 2 } },
      ]);
    });

    it('connects once when it is pressed twice', async () => {
      const waiting = await waitsAfter();
      const answers = await Promise.all([connect(waiting), connect(waiting)]);
      expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
      expect(app.data.identities).toHaveLength(1);
      expect(actions().filter((action) => action === 'service-connected')).toHaveLength(1);
    });
  });

  describe('[account-link] one person of the service for each account', () => {
    it('refuses somebody who has another account, and moves nothing', async () => {
      const waiting = await waitsAfter();
      // In the meantime they come with another address, and get an account of their own.
      await comesFromService('person-7', 'bea@example.org');
      const before = everything();
      expect(await connect(waiting)).toEqual(no('person-has-account'));
      expect(everything()).toBe(before);
      expect(app.logger.entries.at(-1)).toMatchObject({
        fields: { problemCode: 'SIGNIN-16', why: 'person-has-account' },
      });
    });

    it('refuses a second person, also with the password', async () => {
      await connect(await waitsAfter());
      // The address is free at the service, and somebody else gets it there.
      person({ subject: 'person-8' });
      const waiting = await waitsAfter();
      const before = everything();
      expect(await connect(waiting)).toEqual(no('account-has-service'));
      expect(everything()).toBe(before);
      expect(app.logger.entries.at(-1)).toMatchObject({
        fields: { problemCode: 'SIGNIN-16', why: 'account-has-service' },
      });
    });

    it('never gives somebody the account whose old address they have now', async () => {
      const waiting = await waitsAfter();
      await connect(waiting);
      // Their new address is taken here, so the old one stays with the account.
      await app.addAccount('bea@example.org');
      person({ email: 'bea@example.org' });
      expect(await visit()).toMatchObject({ ok: true });
      const before = everything();
      person({ subject: 'person-8', email: 'ada@example.org' });
      expect(await visit()).toMatchObject({ ok: false, outcome: 'address-taken' });
      expect(everything()).toBe(before);
    });
  });

  describe('[account-link] the groups', () => {
    beforeEach(() => {
      withRules(GROUPS);
    });

    it('decide about the admin right, and nobody loses it without having read so', async () => {
      await app.accounts.setRole(app.admin, ann, 'admin');
      await app.addAccount('bea@example.org', 'admin');
      person({ groups: ['users'] });
      const waiting = await waitsAfter();
      const before = everything();
      expect(await connect(waiting)).toEqual(no('loses-admin-right'));
      expect(everything()).toBe(before);
      expect(await connect(waiting, { withoutAdminRight: true })).toMatchObject({ ok: true });
      expect(stored()?.role).toBe('user');
      expect(actions()).toContain('admin-right-taken');
    });

    it.each([
      ['passwords are on', undefined],
      ['nobody signs in with one, and nobody could before', SERVICE_ONLY],
    ])('leave the last admin the right while %s', async (_when, ways) => {
      withRules(GROUPS, ways);
      await app.accounts.setRole(app.admin, ann, 'admin');
      person({ groups: ['users'] });
      // Nobody has to be asked, because nothing is lost.
      expect(await connect(await waitsAfter())).toMatchObject({ ok: true });
      expect(stored()?.role).toBe('admin');
      expect(app.logger.entries).toContainEqual(
        expect.objectContaining({
          fields: { problemCode: 'SIGNIN-04', why: 'last-admin-stays' },
        }),
      );
    });

    it('give it as well', async () => {
      person({ groups: ['admins'] });
      expect(await connect(await waitsAfter())).toMatchObject({ ok: true });
      expect(stored()?.role).toBe('admin');
      expect(actions()).toContain('admin-right-given');
    });

    it.each([
      [['staff'], 'no-access'],
      [undefined, 'groups-missing'],
    ] as const)(
      'keep out who may not come in, and nothing is connected: %j',
      async (groups, why) => {
        person({ groups });
        // Somebody who is signed in, because nobody else gets so far.
        const before = stored();
        expect(await connect(await waitsAfter(ann), { accountId: ann })).toEqual(no(why));
        expect(stored()).toEqual(before);
        expect(app.data.identities).toEqual([]);
      },
    );
  });

  describe('[account-link] from the settings of the account', () => {
    it('works also when the two addresses differ, and the one here stays', async () => {
      person({ email: 'ada@elsewhere.example' });
      const waiting = await waitsAfter(ann);
      // Before that, nothing has happened: no account was made and nobody signed in.
      expect([app.data.accounts.size, app.data.sessions.size]).toEqual([1, 0]);
      expect(connections.waitingFor(waiting, ann)).toMatchObject({
        email: 'ada@elsewhere.example',
      });
      expect(await connect(waiting, { accountId: ann })).toEqual({ ok: true });
      expect(stored()?.email).toBe('ada@example.org');
      expect(await app.signIn('ada@example.org')).toMatchObject({ ok: true });
      expect(await connections.connectionOf(ann)).toEqual({
        connectedWith: { email: 'ada@elsewhere.example', isVerified: true },
        hasPassword: true,
      });
      // Also when it changes there later.
      person({ email: 'ada@third.example' });
      expect(await visit()).toMatchObject({ ok: true });
      expect(stored()?.email).toBe('ada@example.org');
      expect(await connections.connectionOf(ann)).toMatchObject({
        connectedWith: { email: 'ada@third.example' },
      });
    });

    it('asks the service for a fresh sign-in, and no other time', async () => {
      const starts = vi.spyOn(provider, 'startLogin');
      await visit();
      await visit(ann);
      expect(starts.mock.calls).toEqual([[], [{ fresh: true }]]);
    });

    it('is only for the account that it began with', async () => {
      const ben = await app.addAccount('ben@example.org');
      const waiting = await waitsAfter(ann);
      for (const accountId of [ben, undefined]) {
        expect(connections.waitingFor(waiting, accountId)).toBeUndefined();
        expect(await connect(waiting, { accountId })).toEqual(no('nothing-waits'));
      }
      expect(app.data.identities).toEqual([]);
    });

    it('asks for the password of this account, also when another one has the address', async () => {
      const ben = await app.addAccount('ben@example.org');
      await app.accounts.setPassword(ben, new Secret('another long password'), ben);
      const waiting = await waitsAfter(ben);
      expect(await connect(waiting, { accountId: ben })).toEqual(no('refused'));
      const password = new Secret('another long password');
      expect(await connect(waiting, { accountId: ben, password })).toEqual({ ok: true });
      expect(app.data.identities).toMatchObject([{ accountId: ben, subject: 'person-7' }]);
    });

    it('takes nothing that the app cannot use', async () => {
      person({ subject: 'a\u0000b' });
      expect(await visit(ann)).toEqual({ ok: false, outcome: 'not-possible' });
      expect(app.logger.entries).toMatchObject([{ fields: { problemCode: 'SIGNIN-05' } }]);
    });

    it('leads to no sign-in when it fails at the service', async () => {
      provider.failsWith = 'denied';
      expect(await visit(ann)).toEqual({ ok: false, outcome: 'denied' });
    });
  });

  describe('[account-link] disconnecting', () => {
    beforeEach(async () => {
      await connect(await waitsAfter());
    });

    it('needs the password, and then nothing else has changed', async () => {
      const before = stored();
      expect(await disconnect(ann, 'wrong')).toEqual(no('refused'));
      expect(app.data.identities).toHaveLength(1);
      expect(await disconnect()).toEqual({ ok: true, token: undefined });
      expect(stored()).toEqual(before);
      expect(await connections.connectionOf(ann)).toEqual({
        connectedWith: undefined,
        hasPassword: true,
      });
      expect(await app.signIn('ada@example.org')).toMatchObject({ ok: true });
    });

    it('ends the sessions that began there, and no other', async () => {
      const byPassword = await app.signIn('ada@example.org');
      const byService = await visit();
      const other = await comesFromService('person-8', 'bea@example.org');
      if (!byPassword.ok || !byService.ok) throw new Error('refused');
      const result = await disconnect(ann, app.password, byService.token);
      expect(await app.sessions.find(byPassword.token)).toBeDefined();
      expect(await app.sessions.find(byService.token)).toBeUndefined();
      // Whoever sits there has just shown that they can sign in with the password.
      const token = result.ok ? result.token : undefined;
      if (token === undefined) throw new Error('refused');
      expect(await app.sessions.find(token)).toMatchObject({ accountId: ann, method: 'local' });
      const methods = [...app.data.sessions.values()].map(({ accountId, method }) => [
        accountId,
        method,
      ]);
      expect(methods.toSorted()).toEqual(
        [
          [ann, 'local'],
          [ann, 'local'],
          [other, 'service'],
        ].toSorted(),
      );
    });

    it('is refused while nobody signs in with a password, or the account has none', async () => {
      const other = await comesFromService('person-8', 'bea@example.org');
      const { work } = app.hasher;
      expect(await disconnect(other)).toEqual(no('no-other-way'));
      withRules({}, SERVICE_ONLY);
      expect(await disconnect()).toEqual(no('no-other-way'));
      expect(app.hasher.work).toBe(work);
      expect(app.data.identities).toHaveLength(2);
    });

    it('leaves an admin an admin', async () => {
      await app.accounts.setRole(app.admin, ann, 'admin');
      await disconnect();
      expect(stored()?.role).toBe('admin');
      expect(await app.signIn('ada@example.org')).toMatchObject({ ok: true });
    });

    it.each(['ada@example.org', 'ada@elsewhere.example'])(
      'keeps the next sign-in there from connecting or making an account: %s',
      async (email) => {
        await disconnect();
        const before = everything();
        person({ email });
        const result = await visit();
        expect(result).toMatchObject({ ok: false, outcome: 'disconnected' });
        expect(everything()).toBe(before);
        // With the password it is connected again, with the account that it was.
        const answer = await connect(waitingOf(result));
        expect(answer).toMatchObject({ ok: true, signedIn: { accountId: ann } });
        expect(await visit()).toMatchObject({ ok: true });
        expect(app.data.accounts.size).toBe(1);
      },
    );

    it('does nothing the second time', async () => {
      const answers = await Promise.all([disconnect(), disconnect()]);
      expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
      expect(actions().filter((action) => action === 'service-disconnected')).toHaveLength(1);
    });

    it('lets the account be connected with somebody else of the service', async () => {
      await disconnect();
      person({ subject: 'person-8' });
      expect(await connect(await waitsAfter())).toMatchObject({ ok: true });
      // The one from before still gets nothing by themselves.
      person({ subject: 'person-7' });
      expect(await visit()).toMatchObject({ ok: false, outcome: 'disconnected' });
    });
  });

  it('[audit-trail] writes both down, with who did it and without what was typed', async () => {
    person({ email: 'ada@elsewhere.example', displayName: 'Made-up Name' });
    await connect(await waitsAfter(ann), { accountId: ann });
    await disconnect();
    const written = app.data.entries.filter(({ action }) => action.startsWith('service-'));
    expect(written).toMatchObject([
      { action: 'service-connected', accountId: ann, details: { account: ann } },
      { action: 'service-disconnected', accountId: ann, details: { account: ann } },
    ]);
    const said = inspect([app.data.entries, app.logger.entries], { depth: Infinity });
    for (const secret of ['example', 'person-7', app.password, 'Made-up']) {
      expect(said).not.toContain(secret);
    }
  });
});
