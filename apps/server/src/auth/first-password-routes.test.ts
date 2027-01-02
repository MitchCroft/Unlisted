import { inspect } from 'node:util';
import { PAGE_HEADER, ROUTES, asAccountId } from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeBrowser, origin } from '../test-support.js';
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
const BEGIN = '/api/account/first-password/login';
const ADDRESS = '/api/account/first-password';
const OWN_SERVICE = '/api/account/service';
const WAITING_COOKIE = 'unlisted-waiting';
const ADA = 'ada@example.org';
const PASSWORD = 'marker horse battery staple';
const MINUTE = 60_000;

/** The app with a service, and Ada in front of it, who came from there and has no password. */
async function world(
  env: Parameters<typeof serviceWorld>[0] = {},
  person: Readonly<Record<string, unknown>> = {},
) {
  const its = await serviceWorld(env);
  onTestFinished(() => its.close());
  its.service.person = { ...its.service.person, ...person };
  const browser = new FakeBrowser(its.app);
  const { id } = await comeIn(its, browser);
  return { ...its, browser, id, hasPassword: () => its.setup.data.logins.size > 0 };
}

const choose = (browser: FakeBrowser, password = PASSWORD) =>
  browser.ask('POST', ADDRESS, { password });
const own = async (browser: FakeBrowser): Promise<unknown> =>
  (await browser.ask('GET', OWN_SERVICE)).json<{ service?: unknown }>().service;
const refusedWith = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];
/** Goes to the service for it, and comes back. */
const goThere = async (
  { service }: Pick<ServiceWorld, 'service'>,
  browser: FakeBrowser,
): Promise<LightMyRequestResponse> =>
  comeBack(browser, visit(service, await browser.ask('POST', BEGIN)));
/** Signs in there, and learns what the page has to bring along with each change. */
const comeIn = async ({ service }: Pick<ServiceWorld, 'service'>, browser: FakeBrowser) => {
  await signInAtService(service, browser);
  return (await whoIs(browser)) as { readonly id: string };
};
/** What the service says about when they signed in there, in seconds before it says so. */
const signedInAgo = ({ service }: Pick<ServiceWorld, 'service'>, seconds: number): void => {
  const now = Math.floor(Date.now() / 1000);
  service.idToken = { iat: now, auth_time: now - seconds };
};

describe('choosing a first password', () => {
  it('[own-password] takes a fresh sign-in at the service, and then both ways lead into the account', async () => {
    const its = await world();
    const { app, browser, service, id } = its;
    expect(await own(browser)).toMatchObject({
      ...{ canDisconnect: false, firstPassword: 'after-sign-in' },
    });
    const begun = await browser.ask('POST', BEGIN);
    const goTo = new URL(begun.json<{ goTo: string }>().goTo);
    expect(goTo.searchParams.get('prompt')).toBe('login');
    expect(goTo.searchParams.get('max_age')).toBe('60');
    expect(goTo.searchParams.get('scope')).not.toContain('offline_access');
    expect(browser.cookies.has(LOGIN_COOKIE)).toBe(true);
    expect(sentTo(await comeBack(browser, visit(service, begun)))).toEqual([303, '/account']);
    expect(its.hasPassword()).toBe(false);
    expect(await own(browser)).toMatchObject({ firstPassword: 'now' });

    const chosen = await choose(browser);
    expect([chosen.statusCode, chosen.body]).toEqual([204, '']);
    expect([...browser.cookies.keys()]).toEqual([SESSION_COOKIE]);
    expect(await whoIs(browser)).toMatchObject({
      ...{ id, signedInWith: 'local', canChangePassword: true },
    });
    const byPassword = new FakeBrowser(app);
    expect((await byPassword.signIn(ADA, PASSWORD)).json()).toMatchObject({ id });
    const byService = new FakeBrowser(app);
    await signInAtService(service, byService);
    expect(await whoIs(byService)).toMatchObject({ id });
  });

  it('[sessions] signs out every other browser, and this one goes on with a new session', async () => {
    const its = await world();
    const { app, browser, service, setup } = its;
    const other = new FakeBrowser(app);
    await signInAtService(service, other);
    await goThere(its, browser);
    const copied = browser.copy();
    const token = browser.pageToken;
    const chosen = await choose(browser);
    expect(chosen.headers[PAGE_HEADER]).toEqual(expect.any(String));
    expect(chosen.headers[PAGE_HEADER]).not.toBe(token);
    expect([await browser.status(), await other.status(), await copied.status()]).toEqual([
      200, 401, 401,
    ]);
    expect(setup.data.sessions.size).toBe(1);
  });

  it('[account-link] can disconnect the account afterwards, and not before', async () => {
    const its = await world();
    const { app, browser, id } = its;
    const disconnect = () =>
      browser.ask('POST', `${OWN_SERVICE}/disconnect`, { password: PASSWORD });
    expect(refusedWith(await disconnect())).toEqual([409, 'no-other-way']);
    await goThere(its, browser);
    expect(refusedWith(await disconnect())).toEqual([409, 'no-other-way']);
    await choose(browser);
    expect(await own(browser)).toMatchObject({ canDisconnect: true });
    expect((await disconnect()).statusCode).toBe(204);
    expect(its.setup.data.identities).toEqual([]);
    const next = new FakeBrowser(app);
    expect((await next.signIn(ADA, PASSWORD)).json()).toMatchObject({ id });
  });

  it('[own-password] is refused to an open browser alone', async () => {
    const its = await world();
    const { browser, hasPassword } = its;
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    // The sign-in with which the browser came in counts for nothing, and neither does a made-up key.
    browser.cookies.set(WAITING_COOKIE, { value: 'made-up', attributes: '' });
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect(hasPassword()).toBe(false);
  });

  it.each([
    ['does not say when they signed in', undefined, 'time-unknown', 'time-unknown'],
    ['lets them through with a sign-in from before', 20, 'not-anew', 'not-anew'],
    ['lets them through with an old one', 6 * 60, 'not-anew', 'not-anew'],
  ])('[own-password] is refused when the service %s', async (_what, ago, word, why) => {
    const its = await world();
    const { browser, service, setup, hasPassword } = its;
    if (ago === undefined) service.idToken = { auth_time: undefined };
    else signedInAgo(its, ago);
    expect(sentTo(await goThere(its, browser))).toEqual([303, `/?service=${word}`]);
    expect(await own(browser)).toMatchObject({ firstPassword: 'after-sign-in' });
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect(hasPassword()).toBe(false);
    // They are still signed in, and whoever runs the app can look up why.
    expect(await browser.status()).toBe(200);
    expect(setup.logger.entries.map(({ fields }) => fields)).toContainEqual({
      ...{ problemCode: 'SIGNIN-17', why },
    });
  });

  it('[own-password] does not believe a time that is not in the signed proof', async () => {
    const its = await world();
    const now = Math.floor(Date.now() / 1000);
    its.service.idToken = { auth_time: undefined };
    its.service.userInfo = { auth_time: now, iat: now };
    expect(sentTo(await goThere(its, its.browser))).toEqual([303, '/?service=time-unknown']);
    its.service.idToken = {};
    its.service.signsWithWrongKey = true;
    expect(sentTo(await goThere(its, its.browser))).toEqual([303, '/?service=not-possible']);
    expect(refusedWith(await choose(its.browser))).toEqual([409, 'sign-in-again']);
  });

  it('[own-password] is refused when somebody else signs in there, who gets no account by it', async () => {
    const its = await world();
    const { browser, service, setup, hasPassword } = its;
    service.person = { ...service.person, sub: 'person-8', email: 'ben@example.org' };
    expect(sentTo(await goThere(its, browser))).toEqual([303, '/?service=another-person']);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect([hasPassword(), setup.data.accounts.size]).toEqual([false, 1]);
    // And also when that person has an account here.
    await signInAtService(service, new FakeBrowser(its.app));
    expect(sentTo(await goThere(its, browser))).toEqual([303, '/?service=another-person']);
    expect(await whoIs(browser)).toMatchObject({ email: ADA });
  });

  it('[own-password] works only in the browser that was at the service', async () => {
    const its = await world();
    const { app, browser, service } = its;
    const other = new FakeBrowser(app);
    await comeIn(its, other);
    // Begun in one browser, and brought back by another one of the same person.
    const returned = visit(service, await browser.ask('POST', BEGIN));
    expect(sentTo(await comeBack(other, returned))).toEqual([303, '/?service=again']);
    expect(refusedWith(await choose(other))).toEqual([409, 'sign-in-again']);
    await goThere(its, browser);
    expect(refusedWith(await choose(other))).toEqual([409, 'sign-in-again']);
    expect(await own(other)).toMatchObject({ firstPassword: 'after-sign-in' });
    expect((await choose(browser)).statusCode).toBe(204);
  });

  it('[own-password] works only for the account that asked', async () => {
    const its = await world();
    const { app, browser, service } = its;
    service.person = { ...service.person, sub: 'person-8', email: 'ben@example.org' };
    const ben = new FakeBrowser(app);
    await comeIn(its, ben);
    await goThere(its, ben);
    const waiting = ben.cookies.get(WAITING_COOKIE);
    if (waiting !== undefined) browser.cookies.set(WAITING_COOKIE, waiting);
    expect(await own(browser)).toMatchObject({ firstPassword: 'after-sign-in' });
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect((await choose(ben)).statusCode).toBe(204);
  });

  it('[own-password] works only for this, and no other sign-in works for it', async () => {
    const its = await world();
    const { browser, service } = its;
    const connect = (address: string) => browser.ask('POST', address, { password: PASSWORD });
    await goThere(its, browser);
    for (const address of ['/api/oidc/connect', OWN_SERVICE]) {
      expect(refusedWith(await connect(address))).toEqual([409, 'nothing-to-connect']);
    }
    expect((await browser.ask('GET', '/api/oidc/waiting')).json()).toEqual({});
    browser.cookies.delete(WAITING_COOKIE);
    // For connecting, and for signing in.
    await comeBack(browser, visit(service, await browser.ask('POST', `${OWN_SERVICE}/login`)));
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(true);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    await comeIn(its, browser);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
  });

  it('[own-password] works once, and for 5 minutes', async () => {
    const its = await world();
    const { browser, setup, hasPassword } = its;
    await goThere(its, browser);
    await setup.timers.advance(5 * MINUTE);
    expect(await own(browser)).toMatchObject({ firstPassword: 'after-sign-in' });
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect(hasPassword()).toBe(false);
    await goThere(its, browser);
    await setup.timers.advance(5 * MINUTE - 1);
    const copied = browser.copy();
    expect((await choose(browser)).statusCode).toBe(204);
    expect((await choose(copied)).statusCode).toBe(401);
    const waiting = copied.cookies.get(WAITING_COOKIE);
    if (waiting !== undefined) browser.cookies.set(WAITING_COOKIE, waiting);
    expect(refusedWith(await choose(browser, 'another long password'))).toEqual([
      409,
      'has-password',
    ]);
  });

  it('[own-password] is over when they sign out, also for a copy of the cookie', async () => {
    const its = await world();
    const { app, browser, hasPassword } = its;
    await goThere(its, browser);
    const waiting = browser.cookies.get(WAITING_COOKIE);
    if (waiting === undefined) throw new Error('Nothing waits');
    // The same person in another browser, which stays signed in.
    const other = new FakeBrowser(app);
    await comeIn(its, other);
    other.cookies.set(WAITING_COOKIE, waiting);
    expect(refusedWith(await choose(other))).toEqual([409, 'sign-in-again']);
    expect((await browser.ask('DELETE', ROUTES.signOut.url)).statusCode).toBe(200);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(false);
    await comeIn(its, browser);
    for (const each of [browser, other]) {
      each.cookies.set(WAITING_COOKIE, waiting);
      expect(await own(each)).toMatchObject({ firstPassword: 'after-sign-in' });
      expect(refusedWith(await choose(each))).toEqual([409, 'sign-in-again']);
    }
    expect(hasPassword()).toBe(false);
  });

  it('[own-password] is over when this browser gets another session, or the old one ends elsewhere', async () => {
    const its = await world();
    const { browser, container, id, hasPassword } = its;
    await goThere(its, browser);
    await comeIn(its, browser);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(true);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    await goThere(its, browser);
    await container.sessions.endAll(asAccountId(id));
    await comeIn(its, browser);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
    expect(hasPassword()).toBe(false);
  });

  it('[own-password] is not there for whoever signs out while they are at the service', async () => {
    const its = await world();
    const { browser, service } = its;
    const returned = visit(service, await browser.ask('POST', BEGIN));
    await browser.ask('DELETE', ROUTES.signOut.url);
    expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/?service=again']);
    expect(browser.cookies.has(WAITING_COOKIE)).toBe(false);
    await comeIn(its, browser);
    expect(refusedWith(await choose(browser))).toEqual([409, 'sign-in-again']);
  });

  it('[own-password] says what has to change about the password, and can be tried again', async () => {
    const its = await world();
    await goThere(its, its.browser);
    const short = await choose(its.browser, 'eleven-char');
    expect(short.statusCode).toBe(400);
    expect(short.json()).toMatchObject({ problems: [{ field: 'password' }] });
    expect(short.body).not.toContain('eleven-char');
    expect((await choose(its.browser)).statusCode).toBe(204);
  });

  it('[own-password] is not there with passwords switched off', async () => {
    const its = await world(
      { PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' },
      { groups: ['admins'] },
    );
    const { browser, hasPassword } = its;
    expect(await own(browser)).not.toHaveProperty('firstPassword');
    expect(refusedWith(await browser.ask('POST', BEGIN))).toEqual([403, 'passwords-off']);
    expect(refusedWith(await choose(browser))).toEqual([403, 'passwords-off']);
    expect(hasPassword()).toBe(false);
  });

  it('[own-password] is not there for an account that has one, or that is not connected', async () => {
    const its = await world();
    const { app, browser, setup } = its;
    await goThere(its, browser);
    await choose(browser);
    expect(await own(browser)).not.toHaveProperty('firstPassword');
    expect(refusedWith(await browser.ask('POST', BEGIN))).toEqual([409, 'has-password']);

    await setup.addAccount('ben@example.org');
    const ben = new FakeBrowser(app);
    await ben.signIn('ben@example.org', setup.password);
    setup.data.logins.delete('ben@example.org');
    expect(await own(ben)).not.toHaveProperty('firstPassword');
    expect(refusedWith(await ben.ask('POST', BEGIN))).toEqual([409, 'not-connected']);
  });

  it('[own-password] is refused when another account signs in with the address', async () => {
    const its = await world();
    const { browser, setup, hasPassword } = its;
    await goThere(its, browser);
    const ada = [...setup.data.accounts.values()].find(({ email }) => email === ADA);
    if (ada === undefined) throw new Error('She has no account');
    setup.data.accounts.set(ada.id, { ...ada, email: 'later@example.org' });
    await setup.addAccount(ADA);
    setup.data.accounts.set(ada.id, ada);
    expect(refusedWith(await choose(browser))).toEqual([409, 'address-taken']);
    expect(hasPassword()).toBe(true);
    expect(setup.data.logins.size).toBe(1);
  });

  it('[oidc-groups] leaves nobody in who is in no group any more, and takes the admin right with the rest', async () => {
    const groups = { OIDC_ADMIN_GROUP: 'admins', OIDC_USER_GROUP: 'users' };
    const its = await world(groups, { groups: ['admins', 'users'] });
    const { browser } = its;
    const ben = new FakeBrowser(its.app);
    its.service.person = { ...its.service.person, sub: 'person-8', email: 'ben@example.org' };
    await comeIn(its, ben);
    its.service.person = { ...its.service.person, groups: ['users'] };
    expect(sentTo(await goThere(its, ben))).toEqual([303, '/account']);
    expect((await choose(ben)).statusCode).toBe(204);
    // Their session does not follow the service any more, so this has to count from the start.
    expect(await whoIs(ben)).toMatchObject({ role: 'user' });

    const ada = { sub: 'person-7', email: ADA, groups: ['admins'] };
    its.service.person = { ...its.service.person, ...ada };
    await goThere(its, browser);
    its.service.person = { ...its.service.person, groups: ['guests'] };
    expect(sentTo(await goThere(its, browser))).toEqual([303, '/?service=no-access']);
    expect([await browser.status(), browser.cookies.has(WAITING_COOKIE)]).toEqual([401, false]);
    expect(its.setup.data.logins.size).toBe(1);
  });

  it('[own-password] needs somebody who is signed in, and a page of the app', async () => {
    const its = await world();
    const { app, browser, hasPassword } = its;
    const stranger = new FakeBrowser(app);
    expect((await stranger.ask('POST', BEGIN)).statusCode).toBe(401);
    expect((await choose(stranger)).statusCode).toBe(401);
    await goThere(its, browser);
    const body = { password: PASSWORD };
    const elsewhere = { origin: 'https://other.example.org' };
    expect((await browser.ask('POST', ADDRESS, body, elsewhere)).statusCode).toBe(403);
    const waiting = { [PAGE_HEADER]: 'made-up', origin };
    expect((await browser.ask('POST', ADDRESS, body, waiting)).statusCode).toBe(403);
    expect(hasPassword()).toBe(false);
  });

  it('[audit-trail] writes down that it was chosen, and nothing about the password', async () => {
    const its = await world();
    const { browser, setup, id } = its;
    await goThere(its, browser);
    await choose(browser);
    expect(setup.data.entries.slice(-2)).toMatchObject([
      { action: 'first-password-chosen', accountId: id, details: { account: id } },
      { action: 'login-with-password', accountId: id },
    ]);
    const kept = inspect([setup.data.entries, setup.logger.entries], { depth: 9 });
    expect(kept).not.toMatch(/marker|example\.org|fake-hash|person-7/);
  });
});
