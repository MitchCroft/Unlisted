import { inspect } from 'node:util';
import { ROUTES, SERVICE_RETURN_ADDRESS } from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeBrowser, fakeApp } from '../test-support.js';
import {
  LOGIN_COOKIE,
  SESSION_COOKIE,
  comeBack,
  sentTo,
  serviceWorld,
  signInAtService,
  visit,
  whoIs,
  type ServiceWorld,
} from './service-world.test-helper.js';

/** All data is synthetic. */
const WAITING_COOKIE = 'unlisted-waiting';
const ADA = 'ada@example.org';
const MINUTE = 60_000;
const PASSWORD = 'marker horse battery staple';

/** The app with a service, and somebody in front of it. Ada of the service has an account with a password. */
async function world(...options: Parameters<typeof serviceWorld>) {
  const its = await serviceWorld(...options);
  onTestFinished(() => its.close());
  const accountId = await its.setup.addAccount(ADA);
  return { ...its, accountId, browser: new FakeBrowser(its.app) };
}
type World = Awaited<ReturnType<typeof world>>;

const inBrowser = (browser: FakeBrowser) => ({
  waits: async (): Promise<unknown> =>
    (await browser.ask('GET', ROUTES.whoWaits.url)).json<{ waits?: unknown }>().waits,
  connectAndSignIn: (body: object = { password: PASSWORD }) =>
    browser.ask('POST', ROUTES.connectAndSignIn.url, body),
  service: async (): Promise<unknown> =>
    (await browser.ask('GET', ROUTES.ownService.url)).json<{ service?: unknown }>().service,
  begin: () => browser.ask('POST', ROUTES.beginToConnect.url),
  connect: (body: object = { password: PASSWORD }) =>
    browser.ask('POST', ROUTES.connectOwn.url, body),
  disconnect: (password = PASSWORD) => browser.ask('POST', ROUTES.disconnectOwn.url, { password }),
});

/** Goes to the service from "Your account", and comes back. */
async function goToConnect(
  service: ServiceWorld['service'],
  browser: FakeBrowser,
): Promise<LightMyRequestResponse> {
  return comeBack(browser, visit(service, await inBrowser(browser).begin()));
}

const refusedWith = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];
const accountsIn = ({ setup }: World): unknown => setup.data.accounts.size;

describe('[account-link] somebody from the service whose address has an account', () => {
  it('gives its password once, and comes into that account from then on', async () => {
    const its = await world();
    const { accountId, browser, service, setup } = its;
    const back = await signInAtService(service, browser);
    expect(sentTo(back)).toEqual([303, '/?service=address-taken']);
    expect([...browser.cookies.keys()]).toEqual([WAITING_COOKIE]);
    expect(browser.cookies.get(WAITING_COOKIE)?.attributes).toBe(
      '; Max-Age=900; Path=/; HttpOnly; SameSite=Lax',
    );
    expect(await inBrowser(browser).waits()).toEqual({
      email: ADA,
      isVerified: true,
      displayName: 'Ada Example',
    });

    expect(refusedWith(await inBrowser(browser).connectAndSignIn({ password: 'wrong' }))).toEqual([
      403,
      'wrong-password',
    ]);
    expect(await browser.status()).toBe(401);
    const connected = await inBrowser(browser).connectAndSignIn();
    expect([connected.statusCode, connected.body]).toEqual([204, '']);
    expect([...browser.cookies.keys()]).toEqual([SESSION_COOKIE]);
    expect(await whoIs(browser)).toMatchObject({ email: ADA });

    // Without the password from now on, and with it as before.
    const next = new FakeBrowser(its.app);
    expect(sentTo(await signInAtService(service, next))).toEqual([303, '/']);
    const other = new FakeBrowser(its.app);
    expect((await other.signIn(ADA, setup.password)).statusCode).toBe(200);
    for (const each of [browser, next, other]) expect(await each.status()).toBe(200);
    expect(accountsIn(its)).toBe(1);
    expect(setup.data.entries.filter(({ action }) => action.startsWith('service-'))).toEqual([
      expect.objectContaining({
        action: 'service-connected',
        accountId,
        details: { account: accountId },
      }),
    ]);
  });

  it('can do it also while nobody signs in with a password, and an admin stays one', async () => {
    const its = await serviceWorld({ PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' });
    onTestFinished(() => its.close());
    await its.setup.addAccount(ADA, 'admin');
    its.service.person = { ...its.service.person, groups: ['admins'] };
    const browser = new FakeBrowser(its.app);
    await signInAtService(its.service, browser);
    expect((await inBrowser(browser).connectAndSignIn()).statusCode).toBe(204);
    expect(await whoIs(browser)).toMatchObject({ email: ADA, role: 'admin' });
    // The service is the only way now, so it stays.
    expect(await inBrowser(browser).service()).toMatchObject({ canDisconnect: false });
    expect(refusedWith(await inBrowser(browser).disconnect())).toEqual([409, 'no-other-way']);
  });

  it('ends the session that somebody has begun in the meantime, which nobody could sign out of', async () => {
    const { browser, service, setup } = await world();
    await setup.addAccount('ben@example.org');
    await signInAtService(service, browser);
    await browser.signIn('ben@example.org', setup.password);
    const before = browser.copy();
    expect((await inBrowser(browser).connectAndSignIn()).statusCode).toBe(204);
    expect(await whoIs(browser)).toMatchObject({ email: ADA });
    expect(await before.status()).toBe(401);
  });

  it('can do it only in the browser that was at the service, and for 15 minutes', async () => {
    const its = await world();
    const { app, browser, service, setup } = its;
    await signInAtService(service, browser);
    const stranger = new FakeBrowser(app);
    expect(await inBrowser(stranger).waits()).toBeUndefined();
    expect(refusedWith(await inBrowser(stranger).connectAndSignIn())).toEqual([
      409,
      'nothing-to-connect',
    ]);
    stranger.cookies.set(WAITING_COOKIE, { value: 'made-up', attributes: '' });
    expect(refusedWith(await inBrowser(stranger).connectAndSignIn())).toEqual([
      409,
      'nothing-to-connect',
    ]);
    await setup.timers.advance(15 * MINUTE);
    expect(await inBrowser(browser).waits()).toBeUndefined();
    expect(refusedWith(await inBrowser(browser).connectAndSignIn())).toEqual([
      409,
      'nothing-to-connect',
    ]);
  });

  it('can do it once, and not from another website', async () => {
    const { browser, service } = await world();
    await signInAtService(service, browser);
    const elsewhere = await browser.ask(
      'POST',
      ROUTES.connectAndSignIn.url,
      { password: PASSWORD },
      { origin: 'https://other.example.org' },
    );
    expect(elsewhere.statusCode).toBe(403);
    const copied = browser.copy();
    expect((await inBrowser(browser).connectAndSignIn()).statusCode).toBe(204);
    expect(refusedWith(await inBrowser(copied).connectAndSignIn())).toEqual([
      409,
      'nothing-to-connect',
    ]);
  });

  it('[service-sessions] has a session that follows the service, as if nothing had been asked', async () => {
    const its = await world({ OIDC_ADMIN_GROUP: 'admins', OIDC_USER_GROUP: 'users' });
    const { browser, service, setup } = its;
    await setup.addAccount('ben@example.org', 'admin');
    const pass = async (milliseconds: number): Promise<void> => {
      setup.clock.advanceMs(milliseconds);
      await setup.timers.advance(milliseconds);
    };
    service.person = { ...service.person, groups: ['admins'] };
    await signInAtService(service, browser);
    service.person = { ...service.person, groups: ['users'] };
    await pass(14 * MINUTE);
    expect((await inBrowser(browser).connectAndSignIn()).statusCode).toBe(204);
    expect(await whoIs(browser)).toMatchObject({ role: 'admin' });
    await pass(MINUTE);
    expect(await whoIs(browser)).toMatchObject({ role: 'user' });
    expect(setup.logger.entries.map(({ fields }) => fields['problemCode'])).toEqual(['SIGNIN-03']);
    const tokens = service.secrets.filter((secret) => secret.startsWith('refresh-'));
    expect(tokens).toHaveLength(2);
    const places = inspect([setup.data, setup.logger.entries, its.app], { depth: 12 });
    for (const token of tokens) expect(places).not.toContain(token);
  });

  it('can do it also when the service refuses a login that asks for a refresh token', async () => {
    const { browser, service, setup } = await world();
    service.refusesOfflineAccess = true;
    const [, address] = sentTo(await signInAtService(service, browser)) as [number, string];
    const back = await comeBack(browser, service.visit(address));
    expect(sentTo(back)).toEqual([303, '/?service=address-taken']);
    expect((await inBrowser(browser).connectAndSignIn()).statusCode).toBe(204);
    setup.clock.advanceMs(8 * 60 * MINUTE - 1);
    expect(await browser.status()).toBe(200);
    setup.clock.advanceMs(1);
    expect(await browser.status()).toBe(401);
  });

  it('has to say it first when the account would be no admin any more', async () => {
    const { app, browser, service, setup } = await serviceWorld({
      OIDC_ADMIN_GROUP: 'admins',
    }).then((its) => {
      onTestFinished(() => its.close());
      return { ...its, browser: new FakeBrowser(its.app) };
    });
    for (const email of [ADA, 'ben@example.org']) await setup.addAccount(email, 'admin');
    service.person = { ...service.person, groups: ['staff'] };
    await signInAtService(service, browser);
    const { connectAndSignIn } = inBrowser(browser);
    expect(refusedWith(await connectAndSignIn())).toEqual([409, 'loses-admin-right']);
    expect(await browser.status()).toBe(401);
    const still = new FakeBrowser(app);
    expect((await still.signIn(ADA, setup.password)).json()).toMatchObject({ role: 'admin' });
    const body = { password: PASSWORD, withoutAdminRight: true };
    expect((await connectAndSignIn(body)).statusCode).toBe(204);
    expect(await whoIs(browser)).toMatchObject({ email: ADA, role: 'user' });
  });

  it('[abuse-limits] has the same few tries as with a sign-in, and they count together', async () => {
    const { app, browser, service, setup } = await world();
    await signInAtService(service, browser);
    const typed = new FakeBrowser(app);
    const answers: unknown[] = [];
    for (let times = 0; times < 40 && !answers.includes(429); times += 1) {
      const wrong = await typed.signIn(ADA, `wrong ${String(times)}`);
      answers.push(wrong.statusCode);
    }
    expect(answers.at(-1)).toBe(429);
    const now = await inBrowser(browser).connectAndSignIn();
    expect(refusedWith(now)).toEqual([429, 'wait']);
    expect(now.headers['retry-after']).toBeTruthy();
    expect(setup.data.identities).toEqual([]);
  });
});

describe('[account-link] somebody who is signed in with a password', () => {
  it('goes to the service, sees who they are there, and connects it with the password', async () => {
    const its = await world();
    const { app, accountId, browser, service, setup } = its;
    // Another address than here, which is no reason against it.
    service.person = { ...service.person, email: 'ada.private@example.org', email_verified: false };
    await browser.signIn(ADA, setup.password);
    expect(await inBrowser(browser).service()).toEqual({ name: 'Our home', canDisconnect: false });

    const begun = await inBrowser(browser).begin();
    const goTo = new URL(begun.json<{ goTo: string }>().goTo);
    // Whoever was there last in this browser has to sign in again.
    expect(goTo.searchParams.get('prompt')).toBe('login');
    // Their session begins with the password, so nobody asks the service about it later.
    expect(goTo.searchParams.get('scope')).toBe('openid profile email');
    expect(browser.cookies.has(LOGIN_COOKIE)).toBe(true);
    const back = await comeBack(browser, visit(service, begun));
    expect(sentTo(back)).toEqual([303, '/account']);
    // Nothing is done yet, and they are still signed in.
    expect(setup.data.identities).toEqual([]);
    expect(await inBrowser(browser).service()).toEqual({
      name: 'Our home',
      canDisconnect: false,
      waits: { email: 'ada.private@example.org', isVerified: false, displayName: 'Ada Example' },
    });

    expect(refusedWith(await inBrowser(browser).connect({ password: 'wrong' }))).toEqual([
      403,
      'wrong-password',
    ]);
    expect((await inBrowser(browser).connect()).statusCode).toBe(204);
    expect(await inBrowser(browser).service()).toEqual({
      name: 'Our home',
      canDisconnect: true,
      connectedWith: { email: 'ada.private@example.org' },
    });
    expect([...browser.cookies.keys()]).not.toContain(WAITING_COOKIE);
    const next = new FakeBrowser(app);
    expect(sentTo(await signInAtService(service, next))).toEqual([303, '/']);
    // The address of the account is still its own.
    expect(await whoIs(next)).toMatchObject({ email: ADA });
    expect(setup.data.identities).toEqual([expect.objectContaining({ accountId })]);
  });

  it('cannot connect whoever came back for somebody else', async () => {
    const { app, browser, service, setup } = await world();
    await setup.addAccount('ben@example.org');
    await browser.signIn(ADA, setup.password);
    await goToConnect(service, browser);
    // For signing in, it is nobody: then it would be for the account with that address.
    expect(await inBrowser(browser).waits()).toBeUndefined();
    expect(refusedWith(await inBrowser(browser).connectAndSignIn())).toEqual([
      409,
      'nothing-to-connect',
    ]);
    const ben = new FakeBrowser(app);
    await ben.signIn('ben@example.org', setup.password);
    const waiting = browser.cookies.get(WAITING_COOKIE);
    if (waiting !== undefined) ben.cookies.set(WAITING_COOKIE, waiting);
    expect(await inBrowser(ben).service()).toEqual({ name: 'Our home', canDisconnect: false });
    expect(refusedWith(await inBrowser(ben).connect())).toEqual([409, 'nothing-to-connect']);
    expect(setup.data.identities).toEqual([]);
  });

  it('[sessions] has to go there again after signing out, or after the password has changed', async () => {
    const { browser, service, setup } = await world();
    const nothing = [409, 'nothing-to-connect'];
    await browser.signIn(ADA, setup.password);
    await goToConnect(service, browser);
    const waiting = browser.cookies.get(WAITING_COOKIE);
    if (waiting === undefined) throw new Error('Nothing waits');
    await browser.ask('DELETE', ROUTES.signOut.url);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(false);
    await browser.signIn(ADA, setup.password);
    browser.cookies.set(WAITING_COOKIE, waiting);
    expect(await inBrowser(browser).service()).not.toHaveProperty('waits');
    expect(refusedWith(await inBrowser(browser).connect())).toEqual(nothing);

    await goToConnect(service, browser);
    const password = 'another long password';
    const change = { oldPassword: setup.password, newPassword: password };
    expect((await browser.ask('POST', ROUTES.changePassword.url, change)).statusCode).toBe(204);
    expect(await inBrowser(browser).service()).not.toHaveProperty('waits');
    expect(refusedWith(await inBrowser(browser).connect({ password }))).toEqual(nothing);
    expect(setup.data.identities).toEqual([]);
  });

  it('forgets whoever waits to sign in when somebody signs out in this browser', async () => {
    const { browser, service, setup } = await world();
    await signInAtService(service, browser);
    const waiting = browser.cookies.get(WAITING_COOKIE);
    if (waiting === undefined) throw new Error('Nothing waits');
    await browser.signIn(ADA, setup.password);
    await browser.ask('DELETE', ROUTES.signOut.url);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(false);
    browser.cookies.set(WAITING_COOKIE, waiting);
    expect(await inBrowser(browser).waits()).toBeUndefined();
  });

  it('is told when they have another account here, and when this one is connected already', async () => {
    const { app, browser, service, setup } = await world();
    await signInAtService(service, browser);
    await inBrowser(browser).connectAndSignIn();
    await setup.addAccount('ben@example.org');
    const ben = new FakeBrowser(app);
    await ben.signIn('ben@example.org', setup.password);
    await goToConnect(service, ben);
    const taken = await inBrowser(ben).connect();
    expect([refusedWith(taken), taken.json<{ problemCode?: string }>().problemCode]).toEqual([
      [409, 'person-has-account'],
      'SIGNIN-16',
    ]);
    service.person = { ...service.person, sub: 'person-9', email: 'eve@example.org' };
    await goToConnect(service, browser);
    const full = await inBrowser(browser).connect();
    expect([refusedWith(full), full.json<{ problemCode?: string }>().problemCode]).toEqual([
      [409, 'account-has-service'],
      'SIGNIN-16',
    ]);
    expect(setup.data.identities).toHaveLength(1);
  });

  it('is told when whoever signed in there may not use the app', async () => {
    const { browser, service, setup } = await world({ OIDC_USER_GROUP: 'family' });
    service.person = { ...service.person, groups: ['staff'] };
    await browser.signIn(ADA, setup.password);
    await goToConnect(service, browser);
    expect(refusedWith(await inBrowser(browser).connect())).toEqual([403, 'not-let-in']);
  });

  it('stays signed in when the service says no, and sees it on the page', async () => {
    const { browser, service, setup } = await world();
    await browser.signIn(ADA, setup.password);
    service.refusesWith = 'access_denied';
    expect(sentTo(await goToConnect(service, browser))).toEqual([303, '/?service=denied']);
    expect(await browser.status()).toBe(200);
  });

  const NOW = Math.floor(Date.now() / 1000);
  it.each([
    ['from before the button', { iat: NOW, auth_time: NOW - 20 }, 'not-anew-to-connect'],
    ['from long ago', { iat: NOW, auth_time: NOW - 6 * 60 }, 'not-anew-to-connect'],
    ['that is still to come', { iat: NOW, auth_time: NOW + 60 }, 'not-possible'],
    ['in milliseconds', { iat: NOW, auth_time: NOW * 1000 }, 'not-possible'],
    ['in words', { auth_time: 'a minute ago' }, 'not-possible'],
    ['that is empty', { auth_time: null }, 'not-possible'],
  ])('is not connected by a sign-in there with a time %s', async (_what, idToken, word) => {
    const its = await world();
    const { browser, service, setup, accountId } = its;
    await browser.signIn(ADA, setup.password);
    service.idToken = idToken;
    expect(sentTo(await goToConnect(service, browser))).toEqual([303, `/?service=${word}`]);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(false);
    expect(await inBrowser(browser).service()).toEqual({ name: 'Our home', canDisconnect: false });
    expect(refusedWith(await inBrowser(browser).connect())).toEqual([409, 'nothing-to-connect']);
    expect(setup.data.identities).toEqual([]);
    // Nobody was signed in or out by it.
    expect(await whoIs(browser)).toMatchObject({ id: accountId, signedInWith: 'local' });
    expect([accountsIn(its), setup.data.sessions.size]).toEqual([1, 1]);
    // The next try works, once the service has them sign in.
    service.idToken = {};
    expect(sentTo(await goToConnect(service, browser))).toEqual([303, '/account']);
    expect((await inBrowser(browser).connect()).statusCode).toBe(204);
  });

  it('is connected as before when the service does not say when they signed in', async () => {
    const { browser, service, setup, accountId } = await world();
    await browser.signIn(ADA, setup.password);
    service.idToken = { auth_time: undefined };
    // What it did not sign counts for nothing, also when it is an old time.
    service.userInfo = { auth_time: NOW - 3600, iat: NOW };
    expect(sentTo(await goToConnect(service, browser))).toEqual([303, '/account']);
    expect((await inBrowser(browser).connect()).statusCode).toBe(204);
    expect(setup.data.identities).toEqual([expect.objectContaining({ accountId })]);
  });

  it('changes nothing with an address alone, or from another website', async () => {
    const { browser, service, setup } = await world();
    await browser.signIn(ADA, setup.password);
    for (const { url } of [ROUTES.beginToConnect, ROUTES.connectOwn, ROUTES.disconnectOwn]) {
      const elsewhere = { origin: 'https://other.example.org' };
      const body = url === ROUTES.beginToConnect.url ? undefined : { password: PASSWORD };
      expect((await browser.ask('POST', url, body, elsewhere)).statusCode).toBe(403);
    }
    expect(service.asked).toEqual([]);
    const callback = await browser.ask('GET', `${SERVICE_RETURN_ADDRESS}?code=made-up&state=x`);
    expect(sentTo(callback)).toEqual([303, '/?service=again']);
  });
});

describe('[account-link] disconnecting', () => {
  it('needs the password, keeps this browser signed in, and the account as it is', async () => {
    const its = await world();
    const { app, accountId, browser, service, setup } = its;
    await signInAtService(service, browser);
    await inBrowser(browser).connectAndSignIn();
    const people = (await browser.ask('GET', ROUTES.people.url)).body;
    const elsewhere = new FakeBrowser(app);
    await signInAtService(service, elsewhere);
    const typed = new FakeBrowser(app);
    await typed.signIn(ADA, setup.password);
    const copied = browser.copy();

    expect(refusedWith(await inBrowser(browser).disconnect('wrong'))).toEqual([
      403,
      'wrong-password',
    ]);
    expect(setup.data.identities).toHaveLength(1);
    expect((await inBrowser(browser).disconnect()).statusCode).toBe(204);
    // The page has got what it has to bring along with a change from now on.
    expect((await inBrowser(browser).begin()).statusCode).toBe(200);
    expect(setup.data.identities).toEqual([]);
    expect(await inBrowser(browser).service()).toEqual({ name: 'Our home', canDisconnect: false });
    // The sessions that the service has begun are over, and this browser has a new one.
    expect([
      await browser.status(),
      await typed.status(),
      await elsewhere.status(),
      await copied.status(),
    ]).toEqual([200, 200, 401, 401]);
    expect((await browser.ask('GET', ROUTES.people.url)).body).toBe(people);
    expect(setup.data.entries.slice(-2)).toMatchObject([
      { action: 'service-disconnected', accountId, details: { account: accountId } },
      { action: 'login-with-password', accountId },
    ]);
  });

  it('keeps the session of a browser that came in with the password', async () => {
    const { browser, service, setup } = await world();
    await browser.signIn(ADA, setup.password);
    await goToConnect(service, browser);
    await inBrowser(browser).connect();
    const before = browser.cookies.get(SESSION_COOKIE)?.value;
    expect((await inBrowser(browser).disconnect()).statusCode).toBe(204);
    expect(browser.cookies.get(SESSION_COOKIE)?.value).toBe(before);
    expect(await browser.status()).toBe(200);
  });

  it('is not undone by the next sign-in there, only by the password', async () => {
    const its = await world();
    const { app, browser, service, setup } = its;
    service.person = { ...service.person, email: 'ada.private@example.org' };
    await browser.signIn(ADA, setup.password);
    await goToConnect(service, browser);
    await inBrowser(browser).connect();
    await inBrowser(browser).disconnect();

    const next = new FakeBrowser(app);
    expect(sentTo(await signInAtService(service, next))).toEqual([303, '/?service=disconnected']);
    expect(await next.status()).toBe(401);
    // No new account either, although everybody gets one here.
    expect(accountsIn(its)).toBe(1);
    expect((await inBrowser(next).connectAndSignIn()).statusCode).toBe(204);
    expect(await whoIs(next)).toMatchObject({ email: ADA });
  });
});

describe('[account-link] without a service', () => {
  it('there is nothing to connect, and the page knows it', async () => {
    const { app, setup } = fakeApp();
    onTestFinished(() => app.close());
    await setup.addAccount(ADA);
    const browser = new FakeBrowser(app);
    await browser.signIn(ADA, setup.password);
    expect((await browser.ask('GET', ROUTES.ownService.url)).json()).toEqual({});
  });
});

describe('[account-link] what nobody gets to see', () => {
  it('is a password, a cookie or an address, in the log and in the audit trail', async () => {
    const { browser, service, setup } = await world({ LOG_LEVEL: 'debug' });
    await signInAtService(service, browser);
    const waiting = browser.cookies.get(WAITING_COOKIE)?.value ?? '';
    expect(waiting).not.toBe('');
    const answers = [
      await browser.ask('GET', ROUTES.whoWaits.url),
      await inBrowser(browser).connectAndSignIn({ password: 'marker of a wrong one' }),
      await inBrowser(browser).connectAndSignIn(),
      await inBrowser(browser).disconnect('marker of a wrong one'),
      await inBrowser(browser).disconnect(),
    ];
    await setup.timers.advance(60 * MINUTE);
    const [told, logged, audited] = [
      answers.map(({ body, headers }) => JSON.stringify([body, headers.location])).join('\n'),
      JSON.stringify(setup.logger.entries),
      JSON.stringify(setup.data.entries),
    ];
    for (const secret of [waiting, PASSWORD, 'marker of a wrong one', ...service.secrets]) {
      for (const place of [told, logged, audited]) expect(place).not.toContain(secret);
    }
    for (const place of [logged, audited]) {
      expect(place).not.toContain(ADA);
      expect(place).not.toContain('person-7');
    }
    for (const { headers } of answers) expect(headers['cache-control']).toBe('no-store');
  });
});

describe('[oidc-admin] accounts of another sign-in service', () => {
  it('are counted for the admin, and nobody gets into one by an address', async () => {
    const { app, browser, service, setup } = await world();
    await signInAtService(service, browser);
    await inBrowser(browser).connectAndSignIn();
    await setup.addAccount('ben@example.org', 'admin');
    const ben = new FakeBrowser(app);
    await ben.signIn('ben@example.org', setup.password);
    const count = async () =>
      (await ben.ask('GET', ROUTES.signInSettings.url)).json<{
        service?: { accountsOfOthers?: number };
      }>().service?.accountsOfOthers;
    expect(await count()).toBe(0);
    for (const identity of setup.data.identities) {
      Object.assign(identity, { issuer: 'https://former.example.org/' });
    }
    expect(await count()).toBe(1);
    const next = new FakeBrowser(app);
    expect(sentTo(await signInAtService(service, next))).toEqual([303, '/?service=address-taken']);
  });
});
