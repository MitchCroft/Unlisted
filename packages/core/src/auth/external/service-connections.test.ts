import { inspect } from 'node:util';
import { SERVICE, SignInSetup, type FakeServiceAuthProvider } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { Account, WaysToSignIn } from '../../ports/account-repository.js';
import { SERVICE_LOGIN_MS } from '../../ports/auth-provider.js';
import { DEFAULT_SESSION_LIMITS, type Sessions } from '../sessions.js';
import { TRIES } from '../sign-in-limits.js';
import type { ConnectAnswer, ServiceConnections } from './service-connections.js';
import type { ServiceRules } from './service-rules.js';
import {
  SIGNED_IN_ANEW,
  TRIES_WITHOUT_ACCOUNT,
  type ServiceSignIn,
  type ServiceSignInResult,
} from './service-sign-in.js';
import type { ServiceSignOut } from './service-sign-out.js';
import type { SignOutProofs } from './sign-out-proofs.js';

/** All data is synthetic. */
const HERE = '192.0.2.1';
const SERVICE_ONLY = { password: false, service: SERVICE } as const;
const GROUPS = { adminGroup: 'admins', userGroup: 'users' } as const;
const waitingOf = (result: ServiceSignInResult): Secret | undefined =>
  'waiting' in result ? result.waiting : undefined;
const SESSION = new Secret('of-this-browser');
const inSession = (accountId: AccountId) => ({ accountId, session: SESSION });
const no = (reason: string): object => ({ ok: false, reason });

describe('connecting a password account with the service', () => {
  let app: SignInSetup;
  let provider: FakeServiceAuthProvider;
  let signIn: ServiceSignIn;
  let connections: ServiceConnections;
  let signOut: ServiceSignOut;
  let proofs: SignOutProofs;
  let ann: AccountId;

  const withRules = (rules: Partial<ServiceRules>, ways?: WaysToSignIn): void => {
    ({ signIn, connections, signOut, proofs } = app.serviceWith(provider, rules, ways));
  };
  beforeEach(async () => {
    app = new SignInSetup();
    provider = app.service;
    withRules({});
    ann = await app.addAccount('ada@example.org');
  });

  const person = (more: Partial<FakeServiceAuthProvider['person']>): void => {
    provider.person = { ...provider.person, ...more };
  };
  /** Somebody goes to the service and comes back. */
  const visit = async (connects?: AccountId) => {
    const begun = await signIn.begin(HERE, connects && inSession(connects));
    if (!begun.ok) throw new Error(begun.reason);
    const { login, redirectUrl } = begun;
    const returned = provider.visit(redirectUrl);
    return signIn.finish({ login, returned, from: HERE, session: connects && SESSION });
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
      expect(await connect(waiting, inSession(ann))).toEqual(no('nothing-waits'));
      expect(connections.waitingFor(waiting, inSession(ann))).toBeUndefined();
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
        expect(await connect(await waitsAfter(ann), inSession(ann))).toEqual(no(why));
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
      expect(connections.waitingFor(waiting, inSession(ann))).toMatchObject({
        email: 'ada@elsewhere.example',
      });
      expect(await connect(waiting, inSession(ann))).toEqual({ ok: true });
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
      // No session begins with that one, so it needs nothing to ask the service with later.
      expect(starts.mock.calls).toEqual([[], [{ fresh: true, withoutRefresh: true }]]);
    });

    describe('when they signed in there', () => {
      const MINUTE = 60_000;
      const { withinMs, roundedMs } = SIGNED_IN_ANEW;
      /** To the service and back. `takesMs` is how long they are there. */
      const outcome = async (ago: FakeServiceAuthProvider['signedInAgoMs'], takesMs = 0) => {
        const begun = await signIn.begin(HERE, inSession(ann));
        if (!begun.ok) throw new Error(begun.reason);
        provider.signedInAgoMs = ago;
        await app.timers.advance(takesMs);
        const returned = provider.visit(begun.redirectUrl);
        const result = await signIn.finish({
          ...{ login: begun.login, returned, from: HERE, session: SESSION },
        });
        return 'outcome' in result ? [result.outcome, waitingOf(result) !== undefined] : [];
      };
      const connects = ['connect', true];
      const refused = ['not-anew-to-connect', false];

      it('has to be after they pressed the button, however long they take', async () => {
        expect(await outcome(2 * MINUTE, 3 * MINUTE)).toEqual(connects);
        expect(await outcome(3 * MINUTE + roundedMs, 3 * MINUTE)).toEqual(connects);
        expect(await outcome(3 * MINUTE + roundedMs + 1000, 3 * MINUTE)).toEqual(refused);
        expect(await outcome(20_000)).toEqual(refused);
      });

      it('has to be less than five minutes ago', async () => {
        expect(await outcome(withinMs - 1000, 10 * MINUTE)).toEqual(connects);
        expect(await outcome(withinMs, 10 * MINUTE)).toEqual(refused);
      });

      it('does not have to be known, because some services do not say it', async () => {
        expect(await outcome(undefined)).toEqual(connects);
      });

      it('is refused when it makes no sense, and not taken for one that is not known', async () => {
        expect(await outcome('unusable')).toEqual(['not-possible', false]);
        expect(app.logger.entries.map(({ fields }) => fields)).toEqual([
          { problemCode: 'SIGNIN-11', problem: 'claim-unusable' },
        ]);
      });

      it('changes nothing when it is refused, and nobody is signed in by it', async () => {
        const before = [app.data.accounts.size, app.data.sessions.size, app.audit.written.length];
        await outcome(20_000);
        await outcome('unusable');
        expect(app.data.identities).toEqual([]);
        expect([app.data.accounts.size, app.data.sessions.size, app.audit.written.length]).toEqual(
          before,
        );
      });

      it('does not count for somebody who signs in', async () => {
        for (const ago of [6 * MINUTE, 'unusable', undefined] as const) {
          provider.signedInAgoMs = ago;
          person({ subject: 'person-8', email: 'ben@example.org' });
          expect(await visit()).toMatchObject({ ok: true });
        }
      });

      it('[problem-codes] tells whoever runs the app, once an hour and without anybody in it', async () => {
        await outcome(20_000);
        await outcome(20_000);
        expect(app.logger.entries.map(({ level, fields }) => ({ level, fields }))).toEqual([
          {
            level: 'warn',
            fields: { problemCode: 'SIGNIN-16', why: 'not-anew-to-connect' },
          },
        ]);
        expect(JSON.stringify(app.logger.entries)).not.toMatch(/person-|example\.org/);
      });
    });

    it('is only for the account that it began with, and for that session', async () => {
      const ben = await app.addAccount('ben@example.org');
      const waiting = await waitsAfter(ann);
      const elsewhere = { accountId: ann, session: new Secret('of-another-browser') };
      for (const asks of [inSession(ben), elsewhere, undefined]) {
        expect(connections.waitingFor(waiting, asks)).toBeUndefined();
        expect(await connect(waiting, asks)).toEqual(no('nothing-waits'));
      }
      expect(await connect(waiting, { accountId: ann })).toEqual(no('nothing-waits'));
      expect(app.data.identities).toEqual([]);
    });

    it('asks for the password of this account, also when another one has the address', async () => {
      const ben = await app.addAccount('ben@example.org');
      await app.accounts.setPassword(ben, new Secret('another long password'), ben);
      const waiting = await waitsAfter(ben);
      expect(await connect(waiting, inSession(ben))).toEqual(no('refused'));
      const password = new Secret('another long password');
      expect(await connect(waiting, { ...inSession(ben), password })).toEqual({ ok: true });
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
      // Another login would be one to sign in with.
      provider.failsWith = 'refresh-not-given';
      expect(await visit(ann)).toEqual({ ok: false, outcome: 'not-possible' });
    });

    it('never takes the password of another account that has the same address', async () => {
      const bea = await comesFromService('person-8', 'bea@example.org');
      // Only the one-time code still makes a second account for it.
      const made = await app.accounts.addFirstAdmin(app.typed('bea@example.org'), undefined, true);
      if (!made.ok) throw new Error(made.reason);
      const other = made.accountId;
      expect(await connect(await waitsAfter(bea), inSession(bea))).toEqual(no('refused'));
      expect(app.data.identities).toMatchObject([{ accountId: bea, subject: 'person-8' }]);
      expect(await connections.connectionOf(other)).toMatchObject({ connectedWith: undefined });
    });
  });

  it('[audit-trail] counts wrong passwords of somebody who is signed in apart from sign-ins', async () => {
    await connect(await waitsAfter(ann), { ...inSession(ann), password: new Secret('wrong') });
    await connect(await waitsAfter(ann), inSession(ann));
    await disconnect(ann, 'wrong');
    await app.failed.stop();
    expect(app.audit.written).toMatchObject([
      {
        action: 'login-refused-to-account',
        details: { account: ann, why: 'wrong-password-to-connect', times: 2 },
      },
    ]);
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

    it('tells whoever may not come in any more only that', async () => {
      await disconnect();
      withRules(GROUPS);
      person({ groups: ['staff'] });
      expect(await visit()).toEqual({ ok: false, outcome: 'no-access' });
      person({ groups: undefined });
      expect(await visit()).toEqual({ ok: false, outcome: 'no-access' });
    });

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

  describe('[oidc-sign-out] the proof of the login before the password', () => {
    const begun = async (waiting: Secret | undefined): Promise<Secret> => {
      const answer = await connect(waiting);
      if (!answer.ok || answer.signedIn === undefined) throw new Error('refused');
      return answer.signedIn.token;
    };
    const wayBack = async (token: Secret) => (await signOut.addressFor(token))?.sentBackWith;

    it('is for the session that begins after it', async () => {
      const waiting = await waitsAfter();
      // Nobody is signed in yet, so there is no session that it could be for.
      expect(proofs.size).toBe(0);
      expect(await connect(waiting, { password: new Secret('wrong') })).toMatchObject({
        ok: false,
      });
      expect(proofs.size).toBe(0);
      const token = await begun(waiting);
      expect(proofs.size).toBe(1);
      expect(await wayBack(token)).toBeDefined();
    });

    it('goes with whoever waits when nobody gives the password in time', async () => {
      const waiting = await waitsAfter();
      await app.timers.advance(15 * 60_000);
      expect(await connect(waiting)).toEqual(no('nothing-waits'));
      expect(proofs.size).toBe(0);
    });

    it('is not kept when the login gave none', async () => {
      provider.givesProof = false;
      expect(await wayBack(await begun(await waitsAfter()))).toBeUndefined();
    });

    it('is not kept when somebody who is signed in connects, because no session begins', async () => {
      expect(await connect(await waitsAfter(ann), inSession(ann))).toEqual({ ok: true });
      expect(proofs.size).toBe(0);
    });
  });

  describe('[service-sessions] a session of somebody who had to give their password', () => {
    const MINUTE = 60_000;
    let sessions: Sessions;
    /** Somebody else is an admin, so that whoever is none any more is not the last one. */
    beforeEach(async () => {
      withRules(GROUPS);
      const ways = { password: true, service: SERVICE };
      const asks = app.serviceSessionsWith(GROUPS);
      sessions = app.sessionsWith(DEFAULT_SESSION_LIMITS, ways, asks);
      await app.addAccount('eva@example.org', 'admin');
      person({ groups: ['admins'] });
    });
    const pass = async (milliseconds: number): Promise<void> => {
      app.clock.advanceMs(milliseconds);
      await app.timers.advance(milliseconds);
    };
    const rowOf = (token: Secret) => app.data.sessions.get(app.tokens.hashOf(token));
    const connected = async (waiting: Secret | undefined): Promise<Secret> => {
      const answer = await connect(waiting);
      if (!answer.ok || answer.signedIn === undefined) throw new Error('refused');
      return answer.signedIn.token;
    };
    /** Looks at the session as each request does. */
    const roleOf = async (token: Secret): Promise<string | undefined> =>
      (await sessions.find(token))?.role;
    const isLogged = (code: string): boolean =>
      app.logger.entries.some(({ fields }) => fields['problemCode'] === code);

    it('has the refresh token of the login before, sealed for it', async () => {
      const token = await connected(await waitsAfter());
      const row = rowOf(token);
      if (row?.refreshToken === undefined) throw new Error('There is no refresh token');
      expect(app.refreshTokens.open(row.refreshToken, row)).toMatchObject({ subject: 'person-7' });
      expect(isLogged('SIGNIN-14')).toBe(false);
      person({ groups: ['users'] });
      await pass(15 * MINUTE - 1);
      expect(await roleOf(token)).toBe('admin');
      await pass(1);
      expect(await roleOf(token)).toBe('user');
      expect(provider.askedWith).toEqual(['refresh-1']);
      // And it goes on for longer than one that follows nothing.
      await pass(9 * 60 * MINUTE);
      expect(await roleOf(token)).toBe('user');
    });

    it('goes by when the service spoke, and not by when the password came', async () => {
      const waiting = await waitsAfter();
      person({ groups: ['users'] });
      await pass(14 * MINUTE);
      // Nobody can make the answer younger with the clock.
      app.clock.advanceMs(-5 * MINUTE);
      const token = await connected(waiting);
      expect(await roleOf(token)).toBe('admin');
      await pass(MINUTE);
      expect(await roleOf(token)).toBe('user');
    });

    it('has the hour without an answer from then on too', async () => {
      const waiting = await waitsAfter();
      await pass(10 * MINUTE);
      const token = await connected(waiting);
      provider.asksFailWith = 'not-reached';
      await pass(50 * MINUTE - 1);
      expect(await roleOf(token)).toBe('admin');
      await pass(1);
      expect(await roleOf(token)).toBeUndefined();
    });

    it('gives no right back that a newer answer has taken', async () => {
      const [first, second] = [await waitsAfter(), await waitsAfter()];
      await connected(first);
      expect(stored()?.role).toBe('admin');
      person({ groups: ['users'] });
      expect(await visit()).toMatchObject({ ok: true });
      await connected(second);
      expect(stored()?.role).toBe('user');
    });

    it.each(['gives none', 'refuses the login for it'])(
      'ends 8 hours after the sign-in there when the service %s, and the log says so',
      async (how) => {
        provider.givesRefreshTokens = how !== 'gives none';
        provider.refusesRefresh = how !== 'gives none';
        let result = await visit();
        if (!result.ok && result.outcome === 'begin-again') {
          const { login, redirectUrl } = result.begun;
          const returned = provider.visit(redirectUrl);
          result = await signIn.finish({
            login,
            returned,
            from: HERE,
            session: undefined,
          });
        }
        await pass(10 * MINUTE);
        const token = await connected(waitingOf(result));
        expect(isLogged('SIGNIN-14')).toBe(true);
        await pass(8 * 60 * MINUTE - 10 * MINUTE - 1);
        expect(await roleOf(token)).toBe('admin');
        await pass(1);
        expect(await roleOf(token)).toBeUndefined();
        expect(provider.askedWith).toEqual([]);
      },
    );

    it('does not follow the service when it began with the password', async () => {
      const typed = await app.signIn('ada@example.org');
      if (!typed.ok) throw new Error('refused');
      await connect(await waitsAfter(ann), inSession(ann));
      person({ groups: ['staff'] });
      await pass(60 * MINUTE);
      expect(await roleOf(typed.token)).toBe('admin');
      const result = await disconnect();
      expect(result).toEqual({ ok: true, token: undefined });
      await pass(60 * MINUTE);
      expect(await roleOf(typed.token)).toBe('admin');
      expect(provider.askedWith).toEqual([]);
    });

    it('is over with its refresh token when the account is disconnected, also during a question', async () => {
      const token = await connected(await waitsAfter());
      let answer: () => void = () => undefined;
      provider.waitsFor = new Promise((resolve) => {
        answer = resolve;
      });
      await pass(15 * MINUTE);
      const used = roleOf(token);
      await pass(1);
      const result = await disconnect(ann, app.password, token);
      answer();
      expect(await used).toBeUndefined();
      const next = result.ok ? result.token : undefined;
      if (next === undefined) throw new Error('refused');
      expect([...app.data.sessions.values()]).toEqual([
        expect.objectContaining({ tokenHash: app.tokens.hashOf(next), method: 'local' }),
      ]);
      expect(rowOf(next)?.refreshToken).toBeUndefined();
      // The password has begun this one.
      person({ groups: ['staff'] });
      await pass(60 * MINUTE);
      expect(await roleOf(next)).toBe('admin');
      expect(provider.askedWith).toHaveLength(1);
    });
  });

  it('[abuse-limits] keeps nobody waiting who came back a few times before they were connected', async () => {
    for (let times = 1; times < TRIES_WITHOUT_ACCOUNT.tries; times += 1) await visit();
    expect(await connect(await waitsAfter())).toMatchObject({ ok: true });
    expect(await visit()).toMatchObject({ ok: true });
  });

  it('[audit-trail] writes both down, with who did it and without what was typed', async () => {
    person({ email: 'ada@elsewhere.example', displayName: 'Made-up Name' });
    await connect(await waitsAfter(ann), inSession(ann));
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
