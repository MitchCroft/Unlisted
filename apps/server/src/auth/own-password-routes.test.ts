import { PAGE_HEADER, type AccountId } from '@unlisted/core';
import type { SignInSetup } from '@unlisted/testing';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';
import { serviceWorld, signInAtService, whoIs } from './service-world.test-helper.js';

/** All data is synthetic. */
const ADDRESS = '/api/account/password';
const ADA = 'ada@example.org';
const OLD = 'marker horse battery staple';
const NEW = 'marker another long one';
const WRONG = 'marker of a wrong one';

const change = (browser: FakeBrowser, typed: object = {}, headers = {}) =>
  browser.ask('POST', ADDRESS, { oldPassword: OLD, newPassword: NEW, ...typed }, headers);
const refusedWith = (answer: LightMyRequestResponse): unknown => [
  answer.statusCode,
  answer.json<{ reason?: string }>().reason,
];
const canChange = async (browser: FakeBrowser): Promise<unknown> =>
  ((await whoIs(browser)) as { canChangePassword?: unknown }).canChangePassword;
const canSignIn = async (app: FastifyInstance, password: string): Promise<boolean> =>
  (await new FakeBrowser(app, origin, '192.0.2.99').signIn(ADA, password)).statusCode === 200;

describe('changing the own password', () => {
  let app: FastifyInstance;
  let setup: SignInSetup;
  let ada: AccountId;
  let browser: FakeBrowser;
  beforeEach(async () => {
    ({ app, setup } = fakeApp());
    onTestFinished(() => app.close());
    ada = await setup.addAccount(ADA);
    browser = new FakeBrowser(app);
    await browser.signIn(ADA, OLD);
  });

  it('[own-password] takes the old one and a new one, and from then on only the new one works', async () => {
    const changed = await change(browser);
    expect([changed.statusCode, changed.body]).toEqual([204, '']);
    expect([await canSignIn(app, OLD), await canSignIn(app, NEW)]).toEqual([false, true]);
  });

  it('[sessions] signs out every other browser, and this one goes on with a new session', async () => {
    const other = new FakeBrowser(app);
    await other.signIn(ADA, OLD);
    const copied = browser.copy();
    const token = browser.pageToken;
    const changed = await change(browser);
    // The page has at once what it has to bring along with the next change.
    expect(changed.headers[PAGE_HEADER]).toEqual(expect.any(String));
    expect(changed.headers[PAGE_HEADER]).not.toBe(token);
    expect((await change(browser, { oldPassword: NEW })).statusCode).toBe(204);
    expect([await browser.status(), await other.status(), await copied.status()]).toEqual([
      200, 401, 401,
    ]);
    expect(setup.data.sessions.size).toBe(1);
    expect(changed.headers['set-cookie']).toMatch(
      /^unlisted-session=[\w-]+; Max-Age=2592000; Path=\/; HttpOnly; SameSite=Lax$/,
    );
  });

  it('[own-password] does nothing for an open browser whose owner has gone', async () => {
    for (const typed of [{ oldPassword: WRONG }, { oldPassword: NEW }]) {
      const answer = await change(browser, typed);
      expect(refusedWith(answer)).toEqual([403, 'wrong-password']);
      expect(answer.headers).not.toHaveProperty('set-cookie');
    }
    for (const typed of [{ newPassword: NEW }, { oldPassword: '', newPassword: NEW }]) {
      expect((await browser.ask('POST', ADDRESS, typed)).statusCode).toBe(400);
    }
    expect(await browser.status()).toBe(200);
    expect(await canSignIn(app, OLD)).toBe(true);
  });

  it('[own-password] takes no new one that is too short, and says so beside its field', async () => {
    const answer = await change(browser, { newPassword: 'eleven-char' });
    expect(answer.statusCode).toBe(400);
    expect(answer.json()).toMatchObject({
      problems: [
        {
          field: 'newPassword',
          message: expect.stringContaining('at least 12 characters') as unknown,
        },
      ],
    });
    expect(answer.body).not.toContain('eleven-char');
    expect(await canSignIn(app, OLD)).toBe(true);
  });

  it('[abuse-limits] counts a wrong old one together with the tries to sign in', async () => {
    for (let tries = 0; tries < 2; tries += 1) await browser.signIn(ADA, WRONG);
    for (let tries = 0; tries < 3; tries += 1) await change(browser, { oldPassword: WRONG });
    const wait = await change(browser);
    expect(refusedWith(wait)).toEqual([429, 'wait']);
    expect(wait.headers['retry-after']).toBe('180');
    expect((await browser.signIn(ADA, OLD)).statusCode).toBe(429);
    expect(await canSignIn(app, OLD)).toBe(true);
    await setup.timers.advance(180_000);
    expect((await change(browser)).statusCode).toBe(204);
  });

  it('[request-origin] is refused from another website, and for somebody who is not signed in', async () => {
    const elsewhere = { origin: 'https://other.example.org' };
    expect((await change(browser, {}, elsewhere)).statusCode).toBe(403);
    expect((await change(browser, {}, { [PAGE_HEADER]: 'made-up' })).statusCode).toBe(403);
    expect((await change(new FakeBrowser(app))).statusCode).toBe(401);
    expect(await canSignIn(app, OLD)).toBe(true);
  });

  it('[audit-trail] is written down, and neither password is anywhere', async () => {
    const answers = [
      await change(browser, { oldPassword: WRONG }),
      await change(browser, { newPassword: 'marker' }),
      await change(browser),
    ];
    expect(setup.data.entries.slice(-2)).toMatchObject([
      { action: 'password-changed', accountId: ada, details: { account: ada } },
      { action: 'login-with-password', accountId: ada, details: {} },
    ]);
    await setup.failed.stop();
    await setup.timers.advance(60 * 60_000);
    const places = [answers.map(({ body }) => body), setup.logger.entries, setup.data.entries];
    for (const place of [...places, setup.audit.written].map((each) => JSON.stringify(each))) {
      for (const secret of ['marker', 'fake-hash', ADA]) expect(place).not.toContain(secret);
    }
  });

  it('[own-password] is offered to somebody who has a password', async () => {
    expect(await canChange(browser)).toBe(true);
    expect((await browser.signIn(ADA, OLD)).json()).toMatchObject({ canChangePassword: true });
  });
});

describe('[own-password] an account that came from the sign-in service', () => {
  it('has no password to change, and gets none by this', async () => {
    const its = await serviceWorld();
    onTestFinished(() => its.close());
    const { app, service, setup } = its;
    const browser = new FakeBrowser(app);
    await signInAtService(service, browser);
    expect(await canChange(browser)).toBe(false);
    for (const oldPassword of [OLD, 'x']) {
      expect(refusedWith(await change(browser, { oldPassword }))).toEqual([409, 'no-password']);
    }
    expect(setup.data.logins.size).toBe(0);
    expect(await canSignIn(app, NEW)).toBe(false);
    expect(await browser.status()).toBe(200);
  });

  it('has nothing to change either while nobody signs in with a password', async () => {
    const its = await serviceWorld({ PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' });
    onTestFinished(() => its.close());
    const { app, service, setup } = its;
    await setup.addAccount(ADA, 'admin');
    service.person = { ...service.person, groups: ['admins'] };
    const before = structuredClone([...setup.data.logins]);
    const browser = new FakeBrowser(app);
    await signInAtService(service, browser);
    // Its password is right, and it is for connecting the account only.
    await browser.ask('POST', '/api/oidc/connect', { password: OLD });
    expect(await canChange(browser)).toBe(false);
    expect(refusedWith(await change(browser))).toEqual([403, 'passwords-off']);
    expect([...setup.data.logins]).toEqual(before);
    expect(await browser.status()).toBe(200);
  });
});

describe('[service-sessions] an account with a password and the sign-in service', () => {
  it('is signed out everywhere, and this browser goes on with a session of the password', async () => {
    const its = await serviceWorld();
    onTestFinished(() => its.close());
    const { app, service, setup } = its;
    await setup.addAccount(ADA);
    const [browser, other] = [new FakeBrowser(app), new FakeBrowser(app)];
    await signInAtService(service, browser);
    await browser.ask('POST', '/api/oidc/connect', { password: OLD });
    await signInAtService(service, other);
    expect(await whoIs(browser)).toMatchObject({ signedInWith: 'service' });

    expect((await change(browser)).statusCode).toBe(204);
    expect([await browser.status(), await other.status()]).toEqual([200, 401]);
    expect(await whoIs(browser)).toMatchObject({ signedInWith: 'local', canChangePassword: true });
    // The service leads to the account as before.
    await signInAtService(service, other);
    expect(await whoIs(other)).toMatchObject({ email: ADA, signedInWith: 'service' });
  });
});
