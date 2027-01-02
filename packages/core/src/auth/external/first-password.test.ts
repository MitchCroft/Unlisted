import { SERVICE, SignInSetup, type FakeServiceAuthProvider } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { ServiceAuthProvider } from '../../ports/auth-provider.js';
import type { FirstPassword } from './first-password.js';
import { LOGINS, SIGNED_IN_ANEW, type ServiceSignIn } from './service-sign-in.js';

/** All data is synthetic. */
const HERE = '192.0.2.1';
const PASSWORD = 'marker horse battery staple';
const MINUTE = 60_000;
const SESSION = new Secret('of-this-browser');

describe('[own-password] the first password of an account from the service', () => {
  let app: SignInSetup;
  let provider: FakeServiceAuthProvider;
  let signIn: ServiceSignIn;
  let firstPassword: FirstPassword;
  let ada: AccountId;

  beforeEach(async () => {
    app = new SignInSetup();
    provider = app.service;
    ({ signIn, firstPassword } = app.serviceWith(provider));
    const came = await app.serviceAccountsWith().accountFor(provider.person);
    if (!came.ok) throw new Error(came.reason);
    ada = came.accountId;
  });

  /** To the service and back. `takesMs` is how long they are there. */
  const goThere = async (takesMs = 0) => {
    const begun = await signIn.begin(HERE, { accountId: ada, session: SESSION }, 'sign-in-anew');
    if (!begun.ok) throw new Error(begun.reason);
    const { login, redirectUrl } = begun;
    await app.timers.advance(takesMs);
    const returned = provider.visit(redirectUrl);
    return signIn.finish({ login, returned, from: HERE, session: SESSION });
  };
  const signedIn = async (takesMs?: number): Promise<Secret> => {
    const result = await goThere(takesMs);
    const waiting = 'waiting' in result ? result.waiting : undefined;
    if (waiting === undefined) throw new Error('It did not work');
    return waiting;
  };
  const outcome = async (takesMs?: number) => {
    const result = await goThere(takesMs);
    return result.ok || result.outcome;
  };
  const choose = (key: Secret | undefined, password = PASSWORD) =>
    firstPassword.choose({
      accountId: ada,
      session: SESSION,
      signedIn: key,
      password: new Secret(password),
    });
  const hashes = () => [...app.data.logins.values()].map(({ passwordHash }) => passwordHash);

  describe('when they signed in there', () => {
    const roundedMs = SIGNED_IN_ANEW.roundedMs;

    it('has to be after they pressed the button, however long they take', async () => {
      // They were at the page of the service for three minutes, and signed in two minutes ago.
      provider.signedInAgoMs = 2 * MINUTE;
      expect(await outcome(3 * MINUTE)).toBe('sign-in-anew');
      provider.signedInAgoMs = 3 * MINUTE + roundedMs;
      expect(await outcome(3 * MINUTE)).toBe('sign-in-anew');
      provider.signedInAgoMs = 3 * MINUTE + roundedMs + 1000;
      expect(await outcome(3 * MINUTE)).toBe('not-anew');
    });

    it('has to be less than five minutes ago, also until the password is there', async () => {
      provider.signedInAgoMs = 5 * MINUTE;
      expect(await outcome(10 * MINUTE)).toBe('not-anew');
      provider.signedInAgoMs = 4 * MINUTE;
      const key = await signedIn(10 * MINUTE);
      await app.timers.advance(MINUTE);
      expect(await choose(key)).toEqual({ ok: false, reason: 'sign-in-again' });
      const next = await signedIn(10 * MINUTE);
      await app.timers.advance(MINUTE - 1);
      expect(await choose(next)).toMatchObject({ ok: true });
    });

    it('has to be known', async () => {
      provider.signedInAgoMs = undefined;
      expect(await outcome()).toBe('time-unknown');
      // One that makes no sense says nothing either.
      provider.signedInAgoMs = 'unusable';
      expect(await outcome()).toBe('time-unknown');
      expect(app.data.accounts.size).toBe(1);
    });
  });

  it('asks the service to have them sign in again, and for no refresh token', async () => {
    const asked: unknown[] = [];
    const listening: ServiceAuthProvider = {
      kind: 'service',
      startLogin: (how) => {
        asked.push(how);
        return provider.startLogin(how);
      },
      completeLogin: (answer) => provider.completeLogin(answer),
      askAgain: (token, subject) => provider.askAgain(token, subject),
      check: () => provider.check(),
      signOutAddress: (proof) => provider.signOutAddress(proof),
    };
    ({ signIn, firstPassword } = app.serviceWith(listening));
    await signedIn();
    expect(asked).toEqual([{ fresh: true, withoutRefresh: true }]);
  });

  it('is worth nothing to anybody else, and the key is the only way to it', async () => {
    const key = await signedIn();
    const ben = await app.addAccount('ben@example.org');
    const asBen = {
      accountId: ben,
      session: SESSION,
      signedIn: key,
      password: new Secret(PASSWORD),
    };
    app.data.logins.delete('ben@example.org');
    app.data.connect(ben, { issuer: SERVICE, subject: 'person-8' });
    expect(await firstPassword.choose(asBen)).toEqual({ ok: false, reason: 'sign-in-again' });
    expect(await choose(undefined)).toEqual({ ok: false, reason: 'sign-in-again' });
    expect(await choose(new Secret('made-up'))).toEqual({ ok: false, reason: 'sign-in-again' });
    expect(hashes()).toEqual([]);
  });

  it('is over with the session in which it was asked for, and nobody is at the service for another', async () => {
    const key = await signedIn();
    const session = new Secret('of-another-browser');
    const asks = { accountId: ada, session, signedIn: key };
    expect(await firstPassword.choose({ ...asks, password: new Secret(PASSWORD) })).toEqual({
      ...{ ok: false, reason: 'sign-in-again' },
    });
    const connection = await app.serviceAccountsWith().connectionOf(ada);
    expect(firstPassword.next(asks, connection)).toBe('after-sign-in');
    for (const now of [session, undefined]) {
      const begun = await signIn.begin(HERE, { accountId: ada, session: SESSION }, 'sign-in-anew');
      if (!begun.ok) throw new Error(begun.reason);
      const returned = provider.visit(begun.redirectUrl);
      expect(
        await signIn.finish({ login: begun.login, returned, from: HERE, session: now }),
      ).toEqual({ ok: false, outcome: 'again' });
    }
    expect(await choose(key)).toMatchObject({ ok: true });
  });

  it('is over when they sign out in this browser', async () => {
    const key = await signedIn();
    signIn.forgetWaiting(undefined);
    signIn.forgetWaiting(key);
    expect(await choose(key)).toEqual({ ok: false, reason: 'sign-in-again' });
  });

  describe('does nothing when something has happened in between', () => {
    it.each<[string, () => unknown, string]>([
      [
        'they got a password',
        () =>
          app.data.logins.set('ada@example.org', { accountId: ada, passwordHash: 'set-by-other' }),
        'has-password',
      ],
      ['they were disconnected', () => app.data.identities.splice(0), 'not-connected'],
      [
        'they were connected with somebody else',
        () => {
          app.data.identities.splice(0);
          app.data.connect(ada, { issuer: SERVICE, subject: 'person-8' });
        },
        'not-connected',
      ],
      [
        'the account was disabled',
        () => {
          const account = app.data.accounts.get(ada);
          if (account === undefined) throw new Error('There is no account');
          app.data.accounts.set(ada, { ...account, status: 'disabled' });
        },
        'not-connected',
      ],
    ])('%s', async (_what, happens, reason) => {
      const key = await signedIn();
      happens();
      const before = [hashes(), app.data.entries.length, app.data.sessions.size];
      expect(await choose(key)).toEqual({ ok: false, reason });
      expect([hashes(), app.data.entries.length, app.data.sessions.size]).toEqual(before);
    });

    it('while the service had them sign in', async () => {
      const begun = await signIn.begin(HERE, { accountId: ada, session: SESSION }, 'sign-in-anew');
      if (!begun.ok) throw new Error(begun.reason);
      app.data.identities.splice(0);
      const result = await signIn.finish({
        ...{ login: begun.login, returned: provider.visit(begun.redirectUrl) },
        ...{ from: HERE, session: SESSION },
      });
      expect(result).toEqual({ ok: false, outcome: 'another-person' });
      // And nobody was connected again by it, or got an account.
      expect([app.data.identities.length, app.data.accounts.size]).toEqual([0, 1]);
    });
  });

  it('is there once, also for two at the same moment', async () => {
    const key = await signedIn();
    const both = await Promise.all([choose(key), choose(key, 'another long password')]);
    expect(both.map(({ ok }) => ok)).toEqual([true, false]);
    expect(hashes()).toHaveLength(1);
  });

  it('is used up by it, also when the account has no password again', async () => {
    const key = await signedIn();
    expect(await choose(key)).toMatchObject({ ok: true });
    app.data.logins.clear();
    expect(await choose(key)).toEqual({ ok: false, reason: 'sign-in-again' });
  });

  it('stays usable while too many others wait, or the password does not fit', async () => {
    const key = await signedIn();
    app.hasher.isBusy = true;
    expect(await choose(key)).toEqual({ ok: false, reason: 'wait', seconds: 5 });
    app.hasher.isBusy = false;
    expect(await choose(key, 'eleven-char')).toMatchObject({ ok: false, reason: 'invalid' });
    expect(await choose(key)).toMatchObject({ ok: true });
  });

  it('does no work for anybody who has not signed in there', async () => {
    const { work } = app.hasher;
    await choose(new Secret('made-up'));
    expect(app.hasher.work).toBe(work);
  });

  it('counts with the other logins of a visitor, until it works', async () => {
    for (let time = 0; time <= LOGINS.perVisitor; time += 1) await signedIn();
    provider.signedInAgoMs = undefined;
    for (let time = 0; time < LOGINS.perVisitor; time += 1) await outcome();
    expect(
      await signIn.begin(HERE, { accountId: ada, session: SESSION }, 'sign-in-anew'),
    ).toMatchObject({
      ok: false,
      reason: 'wait',
    });
  });

  it('[problem-codes] tells whoever runs the app why not, once an hour and without anybody in it', async () => {
    const told = () => app.logger.entries.filter(({ fields }) => fields['problemCode']);
    provider.signedInAgoMs = undefined;
    await outcome();
    await outcome();
    provider.signedInAgoMs = 20_000;
    await outcome();
    provider.signedInAgoMs = 0;
    provider.person = { ...provider.person, subject: 'person-8' };
    await outcome();
    provider.person = { ...provider.person, subject: 'person-7' };
    const key = await signedIn();
    app.data.logins.set('ada@example.org', { accountId: 'x' as AccountId, passwordHash: 'of-x' });
    expect(await choose(key)).toEqual({ ok: false, reason: 'address-taken' });
    expect(told().map(({ fields }) => fields)).toEqual(
      ['time-unknown', 'not-anew', 'another-person', 'address-taken'].map((why) => ({
        ...{ problemCode: 'SIGNIN-17', why },
      })),
    );
    expect(JSON.stringify(told())).not.toMatch(/person-|example\.org/);
    await app.timers.advance(60 * MINUTE);
    provider.signedInAgoMs = undefined;
    await outcome();
    expect(told()).toHaveLength(5);
  });

  it('is not there while nobody signs in with a password', async () => {
    const off = app.serviceWith(provider, {}, { password: false, service: SERVICE }).firstPassword;
    const connection = await app.serviceAccountsWith().connectionOf(ada);
    expect(
      firstPassword.next({ accountId: ada, session: SESSION, signedIn: undefined }, connection),
    ).toBe('after-sign-in');
    expect(
      off.next({ accountId: ada, session: SESSION, signedIn: undefined }, connection),
    ).toBeUndefined();
    expect(await off.whyNot(ada)).toBe('passwords-off');
    expect(await firstPassword.whyNot(ada)).toBeUndefined();
    const asks = {
      accountId: ada,
      session: SESSION,
      signedIn: undefined,
      password: new Secret(PASSWORD),
    };
    expect(await off.choose(asks)).toEqual({ ok: false, reason: 'passwords-off' });
  });
});
