import { inspect } from 'node:util';
import { PAGE_HEADER, ROUTES, SESSION_ADDRESS } from '@unlisted/core';
import { sendJson } from '@unlisted/testing';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeBrowser } from '../test-support.js';
import {
  LOGIN_COOKIE,
  SESSION_COOKIE,
  comeBack,
  sentTo,
  serviceWorld,
  signInAtService,
  whoIs,
} from './service-world.test-helper.js';

/** People who stay signed in while something changes at the service. All data is synthetic. */
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GROUPS = { OIDC_ADMIN_GROUP: 'admins', OIDC_USER_GROUP: 'users' };

async function world(settings: Readonly<Record<string, string>> = GROUPS) {
  const its = await serviceWorld(settings);
  onTestFinished(() => its.close());
  const { service, setup } = its;
  // So that whoever is no admin any more is not the last one.
  await setup.addAccount('ann@example.org', 'admin');
  const isIn = (...groups: string[]): void => {
    service.person = { ...service.person, groups };
  };
  const pass = async (milliseconds: number): Promise<void> => {
    setup.clock.advanceMs(milliseconds);
    await setup.timers.advance(milliseconds);
  };
  isIn('users', 'admins');
  return { ...its, isIn, pass, browser: new FakeBrowser(its.app) };
}
/** The status when they ask for what only admins see. */
const statusOf = async (browser: FakeBrowser): Promise<number> =>
  (await browser.ask('GET', ROUTES.signInSettings.url)).statusCode;

describe('[service-sessions] somebody who is signed in through the service', () => {
  it('loses the admin right with the group, at the next request after 15 minutes', async () => {
    const { browser, isIn, pass, service } = await world();
    await signInAtService(service, browser);
    const other = browser.copy();
    isIn('users');
    await pass(15 * MINUTE - 1);
    expect(await statusOf(browser)).toBe(200);
    await pass(1);
    // No page has to be opened anew for it.
    expect(await statusOf(browser)).toBe(403);
    expect(await whoIs(other)).toMatchObject({ role: 'user' });
    isIn('users', 'admins');
    await pass(15 * MINUTE);
    expect(await statusOf(browser)).toBe(200);
    expect(service.asked.filter((path) => path === '/token')).toHaveLength(3);
  });

  it('is signed out when they are in no group any more, and can come back with one', async () => {
    const { browser, isIn, pass, service, setup } = await world();
    await signInAtService(service, browser);
    isIn('staff');
    await pass(15 * MINUTE);
    expect(await browser.status()).toBe(401);
    expect(setup.data.sessions.size).toBe(0);
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/?service=no-access']);
    isIn('users');
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
    expect(await whoIs(browser)).toMatchObject({ role: 'user', email: 'ada@example.org' });
  });

  it('is asked about as often as the operator has set', async () => {
    const { browser, isIn, pass, service } = await world({
      ...GROUPS,
      OIDC_ASK_AGAIN_MINUTES: '5',
    });
    await signInAtService(service, browser);
    isIn('users');
    await pass(5 * MINUTE);
    expect(await statusOf(browser)).toBe(403);
  });

  it('stays for an hour when the service is gone', async () => {
    const { browser, pass, service } = await world();
    await signInAtService(service, browser);
    await service.stop();
    await pass(HOUR - 1);
    expect(await statusOf(browser)).toBe(200);
    await pass(1);
    expect(await statusOf(browser)).toBe(401);
  });

  it('has no refresh token in an answer, in the log, on the page for admins or in what is kept', async () => {
    const { browser, pass, service, setup } = await world();
    await signInAtService(service, browser);
    const answers = [];
    for (let times = 0; times < 3; times += 1) {
      await pass(15 * MINUTE);
      answers.push(await browser.ask('GET', SESSION_ADDRESS));
    }
    answers.push(await browser.ask('GET', ROUTES.signInSettings.url));
    service.refusesRefreshWith = 'server_error';
    await pass(15 * MINUTE);
    answers.push(await browser.ask('GET', SESSION_ADDRESS));
    service.refusesRefreshWith = undefined;
    service.takeBackRefreshTokens();
    // So old that the answer has to be there first.
    await pass(HOUR);
    answers.push(await browser.ask('GET', SESSION_ADDRESS));

    const tokens = service.secrets.filter((secret) => secret.startsWith('refresh-'));
    expect(tokens).toHaveLength(4);
    const places = [
      answers.map(({ body, headers }) => JSON.stringify([body, headers])).join('\n'),
      JSON.stringify(setup.logger.entries),
      inspect(setup.data, { depth: 9 }),
    ];
    expect(setup.logger.entries.map(({ fields }) => fields['problemCode'])).toEqual([
      'SIGNIN-12',
      'SIGNIN-15',
    ]);
    for (const token of [...tokens, service.clientSecret]) {
      for (const place of places) expect(place).not.toContain(token);
    }
  });
});

describe('[service-sessions] signing out while the service cannot be asked', () => {
  const signOut = (browser: FakeBrowser) => browser.ask('DELETE', SESSION_ADDRESS);

  it.each([20 * MINUTE, 2 * HOUR])(
    'ends the session at once, and it is not back with the service: %i ms after the last answer',
    async (after) => {
      const { browser, pass, service, setup } = await world();
      await signInAtService(service, browser);
      await whoIs(browser);
      const copied = browser.copy();
      // Every question would wait for it, and no time goes by here.
      service.hangsAt('/token');
      await pass(after);
      const asked = service.asked.length;
      const out = await signOut(browser);
      // The browser can still go there to sign out.
      expect(out.statusCode).toBe(200);
      expect(out.json<{ goTo: string }>().goTo).toContain(service.addressOf('/end-session'));
      expect([...browser.cookies.keys()]).toEqual([]);
      expect(setup.data.sessions.size).toBe(0);
      // Not about the person: only, if at all, where a browser signs out.
      expect(service.asked.slice(asked)).not.toContain('/token');
      service.answersWith('/token', undefined);
      await pass(MINUTE);
      expect([await browser.status(), await copied.status()]).toEqual([401, 401]);
    },
  );

  it('works also right after nobody was let in, and needs the page for it', async () => {
    const { browser, pass, service, setup } = await world();
    await signInAtService(service, browser);
    await whoIs(browser);
    await service.stop();
    await pass(2 * HOUR);
    expect(await statusOf(browser)).toBe(401);
    expect(setup.data.sessions.size).toBe(1);
    const forged = await browser.ask('DELETE', SESSION_ADDRESS, undefined, { [PAGE_HEADER]: 'x' });
    expect([forged.statusCode, setup.data.sessions.size]).toEqual([403, 1]);
    expect((await signOut(browser)).statusCode).toBe(204);
    expect(setup.data.sessions.size).toBe(0);
    // Now there is nothing left to end.
    expect((await signOut(browser)).statusCode).toBe(401);
  });

  it('never says that it worked when it did not', async () => {
    const { browser, service, setup } = await world();
    await signInAtService(service, browser);
    await whoIs(browser);
    for (const step of ['find', 'remove'] as const) {
      const fails = vi.spyOn(setup.sessionRepository, step);
      fails.mockRejectedValue(new Error('made-up'));
      const answer = await signOut(browser);
      expect(answer.statusCode).toBe(500);
      expect(answer.headers).not.toHaveProperty('set-cookie');
      fails.mockRestore();
    }
    expect(await browser.status()).toBe(200);
  });
});

describe('[service-sessions] a no of the service', () => {
  it('ends the session, also when a question before it had no answer', async () => {
    const { browser, pass, service, setup } = await world();
    await signInAtService(service, browser);
    service.answersWith('/token', (_request, response) => {
      sendJson(response, 503, { error: 'invalid_grant' });
    });
    await pass(15 * MINUTE);
    expect(await statusOf(browser)).toBe(200);
    service.answersWith('/token', undefined);
    service.takeBackRefreshTokens();
    await pass(MINUTE);
    await statusOf(browser);
    await vi.waitFor(() => {
      expect(setup.data.sessions.size).toBe(0);
    });
    expect(await statusOf(browser)).toBe(401);
  });
});

describe('[service-sessions] a service that refuses to give a refresh token', () => {
  it.each([
    ['return', 'invalid_scope'],
    ['token', 'not_allowed'],
  ] as const)(
    'lets people in all the same, in a second go by itself: at the %s, %s',
    async (at, error) => {
      const { browser, isIn, pass, service, setup } = await world();
      isIn('users');
      service.refusesOfflineAccess = true;
      service.offlineAccessRefusal = { at, error };
      const back = await signInAtService(service, browser);
      const [status, address] = sentTo(back) as [number, string];
      expect(status).toBe(303);
      expect(address.startsWith(service.addressOf('/authorize'))).toBe(true);
      expect([...browser.cookies.keys()]).toEqual([LOGIN_COOKIE]);
      expect(sentTo(await comeBack(browser, service.visit(address)))).toEqual([303, '/']);
      expect([...browser.cookies.keys()]).toEqual([SESSION_COOKIE]);
      expect(setup.logger.entries.map(({ fields }) => fields)).toEqual([
        { problemCode: 'SIGNIN-14', problem: 'refresh-not-given', code: error.toUpperCase() },
        { problemCode: 'SIGNIN-14' },
      ]);
      await pass(8 * HOUR - 1);
      expect(await browser.status()).toBe(200);
      await pass(1);
      expect(await browser.status()).toBe(401);
    },
  );

  it('is not asked a third time when it refuses that too', async () => {
    const { browser, service } = await world();
    service.refusesOfflineAccess = true;
    const [, address] = sentTo(await signInAtService(service, browser)) as [number, string];
    service.refusesWith = 'invalid_scope';
    const back = await comeBack(browser, service.visit(address));
    expect(sentTo(back)).toEqual([303, '/?service=not-possible']);
    expect([...browser.cookies.keys()]).toEqual([]);
  });

  it('can only be answered by the browser that began, so nobody is sent there by a link', async () => {
    const { app, browser, service } = await world();
    service.refusesOfflineAccess = true;
    const other = new FakeBrowser(app);
    const back = await comeBack(other, { error: 'invalid_scope', state: 'made-up' });
    expect(sentTo(back)).toEqual([303, '/?service=again']);
    expect(await browser.status()).toBe(401);
  });
});
