import { ROUTES, SESSION_ADDRESS, asAccountId, type SignOutAtService } from '@unlisted/core';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeBrowser } from '../test-support.js';
import {
  comeBack,
  sentTo,
  serviceWorld,
  signInAtService,
  visit,
  whoIs,
} from './service-world.test-helper.js';

/**
 * What the app keeps to sign somebody out at the service, and each way in which their session can end before that.
 * All data is synthetic.
 */
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const ADA = 'ada@example.org';
const PASSWORD = 'marker horse battery staple';
const OWN = { oldPassword: PASSWORD, newPassword: 'marker another long password' };

/** Ada has an account with a password, and is signed in to it through the service. */
async function world() {
  const its = await serviceWorld();
  onTestFinished(() => its.close());
  const { app, container, service, setup } = its;
  service.hasDetailsInProof = false;
  const ann = await setup.addAccount('ann@example.org', 'admin');
  const admin = { accountId: ann, role: 'admin' } as const;
  await setup.addAccount(ADA);
  const browser = new FakeBrowser(app);
  await signInAtService(service, browser);
  await browser.ask('POST', ROUTES.connectAndSignIn.url, { password: PASSWORD });
  const { id } = (await whoIs(browser)) as { readonly id: string };
  const pass = async (milliseconds: number): Promise<void> => {
    setup.clock.advanceMs(milliseconds);
    await setup.timers.advance(milliseconds);
  };
  const kept = (): number | undefined => container.signOutProofs?.size;
  return { ...its, admin, browser, accountId: asAccountId(id), pass, kept };
}
type World = Awaited<ReturnType<typeof world>>;

const signOut = (browser: FakeBrowser) => browser.ask('DELETE', SESSION_ADDRESS);

describe('[oidc-sign-out] what the app keeps to sign somebody out at the service', () => {
  it('is there after a password in between too, and is gone as soon as they sign out', async () => {
    const { browser, kept, pass, service } = await world();
    await pass(10 * MINUTE);
    expect(kept()).toBe(1);
    const { goTo, sentBackWith = '' } = (await signOut(browser)).json<SignOutAtService>();
    expect(service.signOut(goTo)).toContain(sentBackWith);
    expect(kept()).toBe(0);
  });

  it.each<[string, (its: World) => unknown]>([
    ['everywhere', ({ accountId, container }) => container.sessions.endAll(accountId)],
    ['by another password', ({ browser }) => browser.ask('POST', ROUTES.changePassword.url, OWN)],
    [
      'because they disconnect the service',
      ({ browser }) => browser.ask('POST', ROUTES.disconnectOwn.url, { password: PASSWORD }),
    ],
    [
      'by an admin',
      async ({ accountId, admin, container }) => {
        expect(await container.accounts.disable(admin, accountId)).toMatchObject({ ok: true });
      },
    ],
    [
      'by the daily look after a month',
      async ({ container, setup }) => {
        setup.clock.advanceMs(30 * DAY);
        expect(await container.sessions.removeEnded()).toBe(1);
      },
    ],
    [
      'by a no of the service',
      async ({ browser, pass, service }) => {
        service.refusesRefreshWith = 'invalid_grant';
        await pass(15 * MINUTE);
        expect(await browser.status()).toBe(401);
      },
    ],
    [
      'because somebody signs in with a password in the same browser',
      ({ browser, setup }) => browser.signIn('ann@example.org', setup.password),
    ],
  ])('is gone within a minute when the session ends %s', async (_how, end) => {
    const its = await world();
    const { browser, kept, pass, service } = its;
    await end(its);
    await pass(MINUTE);
    expect(kept()).toBe(0);
    // Whatever this browser has now, it began with a password or is over, so nobody is sent to the service.
    const answer = await signOut(browser);
    expect([204, 401]).toContain(answer.statusCode);
    expect(answer.body).not.toContain('goTo');
    expect(service.signedOut).toEqual([]);
  });

  it('is gone within a minute after a week without use, before anybody notices that it is over', async () => {
    const { browser, kept, pass, service, setup } = await world();
    setup.clock.advanceMs(7 * DAY - 1);
    await pass(MINUTE - 1);
    expect(kept()).toBe(1);
    await pass(MINUTE);
    expect([kept(), setup.data.sessions.size]).toEqual([0, 1]);
    // They press the button in a page from back then, so they still go there. There is no way back any more.
    const { goTo, sentBackWith } = (await signOut(browser)).json<SignOutAtService>();
    expect([goTo, sentBackWith]).toEqual([
      `${service.addressOf('/end-session')}?client_id=${service.clientId}`,
      undefined,
    ]);
    expect(setup.data.sessions.size).toBe(0);
  });

  it('is gone within a minute when they choose a first password', async () => {
    const its = await serviceWorld();
    onTestFinished(() => its.close());
    const { app, container, service, setup } = its;
    service.hasDetailsInProof = false;
    const browser = new FakeBrowser(app);
    await signInAtService(service, browser);
    await whoIs(browser);
    const begun = await browser.ask('POST', '/api/account/first-password/login');
    await comeBack(browser, visit(service, begun));
    // The sign-in for the password begins no session, so it leaves nothing either.
    expect(container.signOutProofs?.size).toBe(1);
    const chosen = await browser.ask('POST', '/api/account/first-password', { password: PASSWORD });
    expect(chosen.statusCode).toBe(204);
    await setup.timers.advance(MINUTE);
    expect(container.signOutProofs?.size).toBe(0);
    expect(await signOut(browser)).toMatchObject({ statusCode: 204, body: '' });
  });

  it('is the newest one when they sign in again in the same browser', async () => {
    const { browser, kept, pass, service } = await world();
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
    await whoIs(browser);
    expect(kept()).toBe(2);
    await pass(MINUTE);
    expect(kept()).toBe(1);
    expect((await signOut(browser)).json()).toHaveProperty('sentBackWith');
  });

  it('is not there for a service that puts personal details into what it signs', async () => {
    const { app, kept, service } = await world();
    service.hasDetailsInProof = true;
    service.person = { ...service.person, sub: 'person-8', email: 'ben@example.org' };
    const browser = new FakeBrowser(app);
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
    await whoIs(browser);
    expect(kept()).toBe(1);
    const { goTo, sentBackWith } = (await signOut(browser)).json<SignOutAtService>();
    expect(sentBackWith).toBeUndefined();
    expect(Object.fromEntries(new URL(goTo).searchParams)).toEqual({ client_id: service.clientId });
    // They are signed out there, and stay on its page.
    expect(service.signOut(goTo)).toBeUndefined();
    expect(service.signedOut).toHaveLength(1);
  });
});
