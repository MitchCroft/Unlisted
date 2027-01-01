import { inspect } from 'node:util';
import {
  DOOR_ADDRESS,
  PAGE_HEADER,
  ROUTES,
  SERVICE_LOGIN_ADDRESS,
  SERVICE_RETURN_ADDRESS,
  SESSION_ADDRESS,
  type SignInSettingsAnswer,
  type SignOutAtService,
} from '@unlisted/core';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';
import { connectionRule } from './connection-rule.js';
import {
  LOGIN_COOKIE,
  SESSION_COOKIE,
  comeBack,
  press,
  sentTo,
  serviceWorld,
  settingsFor,
  signInAtService,
  visit,
  whoIs,
  type ServiceWorld,
} from './service-world.test-helper.js';

/** All data is synthetic. */
const MARKER = 'marker';
const MINUTE = 60_000;

async function world(...options: Parameters<typeof serviceWorld>) {
  const its = await serviceWorld(...options);
  onTestFinished(() => its.close());
  return { ...its, browser: new FakeBrowser(its.app) };
}
const problemsIn = ({ setup }: ServiceWorld): unknown =>
  setup.logger.entries.map(({ fields }) => fields['problem'] ?? fields['why']);

describe('[oidc-login] signing in through the service', () => {
  it('gives somebody new an account and a session, and nobody whose data is removed', async () => {
    const { browser, service, setup } = await world();
    const pressed = await press(browser);
    expect(pressed.statusCode).toBe(200);
    const login = browser.cookies.get(LOGIN_COOKIE);
    expect(login?.attributes).toBe('; Max-Age=900; Path=/; HttpOnly; SameSite=Lax');
    // What the cookie holds is for this browser alone, so the address must not have it.
    expect(pressed.body).not.toContain(login?.value);
    expect(pressed.json()).toEqual({ goTo: expect.stringContaining(service.issuer) as unknown });

    const back = await comeBack(browser, visit(service, pressed));
    expect(sentTo(back)).toEqual([303, '/']);
    expect(back.body).toBe('');
    for (const { headers } of [pressed, back]) expect(headers['cache-control']).toBe('no-store');
    expect([...browser.cookies.keys()]).toEqual([SESSION_COOKIE]);
    expect(await whoIs(browser)).toMatchObject({
      displayName: 'Ada Example',
      email: 'ada@example.org',
      role: 'user',
    });
    expect((await browser.ask('GET', ROUTES.people.url)).json()).toMatchObject({ people: [] });
    expect(setup.data.entries.map(({ action }) => action)).toEqual([
      'account-added',
      'login-with-service',
    ]);
  });

  it('gives a new session each time, and ends the one that the browser had', async () => {
    const { app, browser, service, setup } = await world();
    await setup.addAccount('ann@example.org');
    // Somebody else was signed in here.
    await browser.signIn('ann@example.org', setup.password);
    const before = browser.copy();
    const planted = browser.cookies.get(SESSION_COOKIE)?.value;
    await signInAtService(service, browser);
    expect(browser.cookies.get(SESSION_COOKIE)?.value).not.toBe(planted);
    expect([await browser.status(), await before.status()]).toEqual([200, 401]);
    const first = browser.copy();
    await signInAtService(service, browser);
    expect([await browser.status(), await first.status()]).toEqual([200, 401]);
    // One that a stranger has made up is no session, and does not become one.
    const victim = new FakeBrowser(app);
    victim.cookies.set(SESSION_COOKIE, { value: 'chosen-by-a-stranger', attributes: '' });
    await signInAtService(service, victim);
    const stranger = new FakeBrowser(app);
    stranger.cookies.set(SESSION_COOKIE, { value: 'chosen-by-a-stranger', attributes: '' });
    expect([await victim.status(), await stranger.status()]).toEqual([200, 401]);
  });

  it('lets somebody change things, such as signing out in every copy of this browser', async () => {
    const { browser, service } = await world();
    await signInAtService(service, browser);
    const asked = await browser.ask('GET', SESSION_ADDRESS);
    expect(asked.headers[PAGE_HEADER]).toBeTruthy();
    const copied = browser.copy();
    expect((await browser.ask('DELETE', SESSION_ADDRESS)).statusCode).toBe(200);
    expect([await browser.status(), await copied.status()]).toEqual([401, 401]);
  });

  it('works when nobody signs in with a password, and then no password does', async () => {
    const its = await world({ PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' });
    const { browser, service, setup } = its;
    service.person = { ...service.person, groups: [] };
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
    await setup.addAccount('ann@example.org', 'admin');
    const typed = await new FakeBrowser(its.app).signIn('ann@example.org', setup.password);
    expect([typed.statusCode, typed.json<{ reason: string }>().reason]).toEqual([
      403,
      'passwords-off',
    ]);
  });

  it('has no cookie that another website could set, when the app is at an https address', async () => {
    const address = 'https://unlisted.example.org';
    const { app, service } = await world({ BASE_URL: address });
    const browser = new FakeBrowser(app, address);
    const back = await signInAtService(service, browser);
    expect(sentTo(back)).toEqual([303, '/']);
    const pressed = await press(browser);
    const name = `__Host-${LOGIN_COOKIE}`;
    expect(pressed.headers['set-cookie']).toMatch(
      new RegExp(`^${name}=.*; Path=/; HttpOnly; SameSite=Lax; Secure$`),
    );
    expect([...browser.cookies.keys()]).toEqual([`__Host-${SESSION_COOKIE}`, name]);
  });
});

describe('[oidc-login] a login belongs to the browser in which it began', () => {
  it('so nobody can have somebody else work in their account', async () => {
    const its = await world();
    const { app, browser: victim, service } = its;
    const attacker = new FakeBrowser(app, origin, '192.0.2.66');
    const answerOfAttacker = async () => visit(service, await press(attacker));
    // With nothing begun there, and with a login of their own.
    for (const begins of [false, true]) {
      if (begins) await press(victim);
      const back = await comeBack(victim, await answerOfAttacker());
      expect(sentTo(back)).toEqual([303, '/?service=again']);
      expect([...victim.cookies.keys()]).toEqual([]);
      expect(await victim.status()).toBe(401);
    }
    expect(service.asked).not.toContain('/token');
    expect(problemsIn(its)).toEqual(['login-unknown', 'another-login']);
  });

  it('and the second one in a browser takes the place of the first', async () => {
    const { browser, service } = await world();
    const first = visit(service, await press(browser));
    const second = visit(service, await press(browser));
    for (const answer of [first, second]) {
      expect(sentTo(await comeBack(browser, answer))).toEqual([303, '/?service=again']);
      expect(browser.cookies.has(LOGIN_COOKIE)).toBe(false);
    }
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
  });

  it('and can be finished once', async () => {
    const { browser, service } = await world();
    const pressed = await press(browser);
    const copied = browser.copy();
    const returned = visit(service, pressed);
    expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/']);
    expect(sentTo(await comeBack(copied, returned))).toEqual([303, '/?service=again']);
    expect(await copied.status()).toBe(401);
    // Coming back again by accident signs nobody out.
    expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/?service=again']);
    expect(await browser.status()).toBe(200);
  });

  it('and is over after 15 minutes', async () => {
    const { browser, service, setup } = await world();
    const returned = visit(service, await press(browser));
    await setup.timers.advance(15 * MINUTE);
    expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/?service=again']);
  });

  it('and cannot be begun by another website, or by an address alone', async () => {
    const { browser, service } = await world();
    const elsewhere = { origin: 'https://evil.example.org' };
    const forged = await browser.ask('POST', SERVICE_LOGIN_ADDRESS, undefined, elsewhere);
    expect(forged.statusCode).toBe(403);
    expect((await browser.ask('GET', SERVICE_LOGIN_ADDRESS)).statusCode).toBe(404);
    expect(browser.cookies.size).toBe(0);
    expect(service.asked).toEqual([]);
  });

  it('and two cookies with its name are none', async () => {
    const { browser, service } = await world();
    const returned = visit(service, await press(browser));
    const own = browser.cookies.get(LOGIN_COOKIE)?.value ?? '';
    const back = await browser.ask(
      'GET',
      `${SERVICE_RETURN_ADDRESS}?${new URLSearchParams(returned).toString()}`,
      undefined,
      { cookie: `${LOGIN_COOKIE}=${own}; ${LOGIN_COOKIE}=planted` },
    );
    expect(sentTo(back)).toEqual([303, '/?service=again']);
  });
});

describe('[oidc-login] the return address', () => {
  it('leads only to a page of this app, whatever is in it', async () => {
    const { browser, service } = await world();
    const pressed = await press(browser);
    const elsewhere = {
      redirect_uri: '//evil.example.org',
      returnTo: 'https://evil.example.org',
      next: '/\\evil.example.org',
      session_state: 'x',
      __proto: 'x',
    };
    const back = await comeBack(browser, { ...visit(service, pressed), ...elsewhere });
    expect(sentTo(back)).toEqual([303, '/']);
    const nothing = await comeBack(browser, elsewhere);
    expect(sentTo(nothing)).toEqual([303, '/?service=again']);
  });

  it.each(['code', 'state', 'iss', 'error', 'error_description', 'error_uri'])(
    'takes %s once, and not too long',
    async (name) => {
      const { browser, service } = await world();
      const returned = visit(service, await press(browser));
      const good = new URLSearchParams(returned).toString();
      for (const wrong of [`${name}=x&${name}=y`, `${name}=${'x'.repeat(5000)}`]) {
        const back = await browser.ask('GET', `${SERVICE_RETURN_ADDRESS}?${good}&${wrong}`);
        expect(back.statusCode).toBe(400);
        expect(back.headers).not.toHaveProperty('set-cookie');
      }
      expect(service.asked).not.toContain('/token');
      // Nothing was used up by that.
      expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/']);
    },
  );

  it('checks which service the answer is from, when that is said', async () => {
    const { browser, service } = await world();
    service.metadata = { authorization_response_iss_parameter_supported: true };
    service.returns = (fields) => ({ ...fields, iss: 'https://evil.example.org/' });
    expect(sentTo(await signInAtService(service, browser))).toEqual([
      303,
      '/?service=not-possible',
    ]);
    service.returns = (fields) => fields;
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/']);
  });

  it('is there for GET alone, so that a look at it uses nothing up', async () => {
    const { browser, service } = await world();
    const returned = visit(service, await press(browser));
    const query = new URLSearchParams(returned).toString();
    for (const method of ['HEAD', 'POST'] as const) {
      const answer = await browser.ask(method, `${SERVICE_RETURN_ADDRESS}?${query}`);
      expect(answer.statusCode).toBe(404);
    }
    expect(sentTo(await comeBack(browser, returned))).toEqual([303, '/']);
  });
});

describe('[oidc-login] what somebody gets to know who does not get in', () => {
  const GROUPS = { OIDC_ADMIN_GROUP: 'admins', OIDC_USER_GROUP: 'users' };

  it('is one page for everything that they cannot change, and they are signed out', async () => {
    const { browser, service, setup } = await world(GROUPS);
    service.person = { ...service.person, groups: ['users'] };
    await signInAtService(service, browser);
    expect(await browser.status()).toBe(200);
    const answers: unknown[] = [];
    for (const groups of [['staff'], undefined, 'disabled'] as const) {
      service.person = { ...service.person, groups: groups === 'disabled' ? ['users'] : groups };
      if (groups === 'disabled') {
        const [id] = setup.data.accounts.keys();
        if (id !== undefined) await setup.accounts.disable(setup.admin, id);
      }
      const { statusCode, body, headers } = await signInAtService(service, browser);
      const { date: _, ...rest } = headers;
      answers.push({ statusCode, body, headers: rest });
      expect([...browser.cookies.keys()]).toEqual([]);
    }
    expect(answers[0]).toMatchObject({
      statusCode: 303,
      headers: { location: '/?service=no-access' },
    });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(setup.data.sessions.size).toBe(0);
    // Whoever runs the app finds the two that are about the settings.
    expect(setup.logger.entries.map(({ fields }) => fields['problemCode'])).toEqual([
      'SIGNIN-02',
      'SIGNIN-01',
    ]);
  });

  it('is the same page when the service sends the groups as one text', async () => {
    const its = await world({ OIDC_USER_GROUP: 'users' });
    its.service.person = { ...its.service.person, groups: 'users' };
    expect(sentTo(await signInAtService(its.service, its.browser))).toEqual([
      303,
      '/?service=no-access',
    ]);
    expect(problemsIn(its)).toEqual(['groups-missing']);
    expect(its.setup.data.accounts.size).toBe(0);
  });

  it('is that there is no account, or that their address has one', async () => {
    const { browser, service, setup } = await world({ OIDC_AUTO_ACCOUNTS: 'false' });
    expect(sentTo(await signInAtService(service, browser))).toEqual([303, '/?service=no-account']);
    await setup.addAccount('ada@example.org');
    expect(sentTo(await signInAtService(service, browser))).toEqual([
      303,
      '/?service=address-taken',
    ]);
    expect(setup.data.sessions.size).toBe(0);
  });

  it('is that the service said no, without its words, which can name them', async () => {
    const its = await world();
    const { browser, service, setup } = its;
    service.refusesWith = 'access_denied';
    const back = await signInAtService(service, browser);
    expect(sentTo(back)).toEqual([303, '/?service=denied']);
    expect(problemsIn(its)).toEqual(['denied']);
    expect(setup.logger.contains('ada@example.org')).toBe(false);
  });

  it('is little when the app itself is at fault, and the log has the kind of fault', async () => {
    const { browser, service, setup } = await world();
    vi.spyOn(setup.serviceAccountRepository, 'signIn').mockRejectedValue(new Error(MARKER));
    const back = await signInAtService(service, browser);
    expect(sentTo(back)).toEqual([303, '/?service=not-possible']);
    expect([...browser.cookies.keys()]).toEqual([]);
    expect(setup.logger.entries).toMatchObject([
      { level: 'error', fields: { problemCode: 'APP-01', error: 'Error' } },
    ]);
    expect(setup.logger.contains(MARKER)).toBe(false);
  });
});

describe('[oidc-login] beginning a login', () => {
  it('fails in one way, whatever is wrong with the service, and the log has the rest', async () => {
    const answers: unknown[] = [];
    const codes: unknown[] = [];
    for (const breaks of [
      ({ service }: ServiceWorld) => service.stop(),
      ({ service }: ServiceWorld) => {
        service.metadata = { issuer: `https://${MARKER}.example.org/` };
      },
      ({ names }: ServiceWorld) => {
        names.set('localhost', ['192.168.7.7', '169.254.169.254']);
      },
      ({ names }: ServiceWorld) => {
        names.set('localhost', []);
      },
    ]) {
      const switchOff = { OIDC_ALLOW_PRIVATE_ADDRESS: 'false' };
      const its = await world(answers.length === 2 ? switchOff : {});
      breaks(its);
      const { statusCode, body } = await press(its.browser);
      expect(its.browser.cookies.size).toBe(0);
      answers.push({ statusCode, body: JSON.parse(body) as unknown });
      codes.push(its.setup.logger.entries.map(({ fields }) => fields['problemCode']));
    }
    expect(answers[0]).toMatchObject({
      statusCode: 503,
      body: { reason: 'service-not-ready', problemCode: 'APP-01' },
    });
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(codes).toEqual([['SIGNIN-07'], ['SIGNIN-09'], ['SIGNIN-08'], ['SIGNIN-07']]);
  });

  it('[abuse-limits] is limited for each visitor, also when the service does not answer', async () => {
    const { app, browser, service } = await world();
    await service.stop();
    const answers: number[] = [];
    for (let index = 0; index < 31; index += 1) answers.push((await press(browser)).statusCode);
    expect(answers).toEqual([...Array<number>(30).fill(503), 429]);
    const waits = await press(browser);
    expect(waits.headers['retry-after']).toBe('30');
    expect(waits.json()).toMatchObject({ reason: 'wait', details: { seconds: 30 } });
    const other = new FakeBrowser(app, origin, '192.0.2.2');
    expect((await press(other)).statusCode).toBe(503);
  });

  it('[abuse-limits] is the limit for coming back too, because without it nothing is looked up', async () => {
    const { browser, service, setup } = await world();
    const accounts = vi.spyOn(setup.serviceAccountRepository, 'signIn');
    for (let index = 0; index < 40; index += 1) {
      browser.cookies.set(LOGIN_COOKIE, { value: `made-up-${String(index)}`, attributes: '' });
      const back = await comeBack(browser, { code: 'made-up', state: 'made-up' });
      expect(sentTo(back)).toEqual([303, '/?service=again']);
    }
    expect(service.asked).toEqual([]);
    expect(accounts).not.toHaveBeenCalled();
  });

  it('is refused without a service, and there is nothing to come back to', async () => {
    const { app } = fakeApp();
    onTestFinished(() => app.close());
    const browser = new FakeBrowser(app);
    for (const answer of [await press(browser), await comeBack(browser, { code: 'x' })]) {
      expect(answer.statusCode).toBe(409);
      expect(answer.json()).toMatchObject({ reason: 'no-service', details: {} });
      expect(answer.headers).not.toHaveProperty('set-cookie');
    }
  });
});

describe('[oidc-login] the secrets of a login', () => {
  it('are in no answer, in no entry of the log and nowhere that is kept', async () => {
    const { app, browser, service, setup } = await world({ LOG_LEVEL: 'debug' });
    const pressed = await press(browser);
    const login = browser.cookies.get(LOGIN_COOKIE)?.value ?? '';
    const returned = visit(service, pressed);
    const back = await comeBack(browser, returned);
    const after = [back, await browser.ask('GET', SESSION_ADDRESS), await press(browser)];
    // Then everything goes wrong.
    service.signsWithWrongKey = true;
    after.push(await signInAtService(service, browser));
    after.push(await app.inject(`${SERVICE_RETURN_ADDRESS}?code=${MARKER}&code=${MARKER}`));
    const secrets = [...service.secrets, login, returned['state'] ?? '', MARKER];
    expect(secrets.length).toBeGreaterThan(8);
    const places = [
      after.map(({ body, headers }) => JSON.stringify([body, headers.location])).join('\n'),
      JSON.stringify(setup.logger.entries),
      inspect(setup.data, { depth: 9 }),
    ];
    for (const secret of [...secrets, service.clientSecret]) {
      for (const place of places) expect(place).not.toContain(secret);
    }
    // With the next login, they are in the address of the service only, where the standard has them.
    expect(pressed.body).not.toContain(login);
    expect(pressed.body).not.toContain(encodeURIComponent(service.clientSecret));
  });
});

describe('[oidc-sign-out] signing out at the service too', () => {
  /** Somebody who came in through the service, and is about to sign out. */
  const signedIn = async (...options: Parameters<typeof serviceWorld>) => {
    const its = await world(...options);
    its.service.hasDetailsInProof = false;
    expect(sentTo(await signInAtService(its.service, its.browser))).toEqual([303, '/']);
    await its.browser.ask('GET', SESSION_ADDRESS);
    return its;
  };
  const signOut = (browser: FakeBrowser) => browser.ask('DELETE', SESSION_ADDRESS);

  it('says where, when the session here is over, with a way back to one page of the app', async () => {
    const { browser, service } = await signedIn();
    const questions = service.asked.length;
    const answer = await signOut(browser);
    expect(answer.statusCode).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    const { goTo, sentBackWith } = answer.json<Required<SignOutAtService>>();
    expect([...browser.cookies.keys()]).toEqual([]);
    expect(await browser.status()).toBe(401);
    expect(service.signOut(goTo)).toBe(`${origin}/signed-out?state=${sentBackWith}`);
    expect(service.signedOut).toEqual([
      {
        client_id: service.clientId,
        id_token_hint: expect.stringMatching(/^[\w-]+\.[\w-]+\.[\w-]+$/) as unknown,
        post_logout_redirect_uri: `${origin}/signed-out`,
        state: sentBackWith,
      },
    ]);
    // It asks once more where that is, and nothing else. So it knows that the service is there.
    expect(service.asked.slice(questions)).toEqual(['/.well-known/openid-configuration']);
  });

  it('ends the session here first, whatever the service does', async () => {
    const { browser, names, service, setup } = await signedIn();
    const copied = browser.copy();
    // The service takes the question and never answers.
    service.hangsAt('/.well-known/openid-configuration');
    const isAsked = service.isAsked('/.well-known/openid-configuration');
    const answer = signOut(browser);
    await isAsked;
    expect(await copied.status()).toBe(401);
    await setup.timers.advance(3_000);
    expect(await answer).toMatchObject({ statusCode: 204, body: '' });
    expect(browser.cookies.size).toBe(0);
    expect(setup.logger.entries).toMatchObject([
      { level: 'warn', fields: { problemCode: 'SIGNIN-07', problem: 'no-answer' } },
    ]);

    await setup.timers.advance(10_000);
    service.answersWith('/.well-known/openid-configuration', undefined);
    await signInAtService(service, browser);
    await browser.ask('GET', SESSION_ADDRESS);
    names.set('localhost', []);
    expect((await signOut(browser)).statusCode).toBe(204);
    expect(await browser.status()).toBe(401);
  });

  it('is over as before when the service names no address for it', async () => {
    const its = await world();
    its.service.metadata = { end_session_endpoint: undefined };
    await signInAtService(its.service, its.browser);
    await its.browser.ask('GET', SESSION_ADDRESS);
    expect(await signOut(its.browser)).toMatchObject({ statusCode: 204, body: '' });
    expect(await its.browser.status()).toBe(401);
  });

  it('asks for no way back after a restart, which has forgotten the proof', async () => {
    const { browser, service, setup, names } = await signedIn();
    const again = fakeApp(
      { ...settingsFor(service), OIDC_AUTO_ACCOUNTS: 'true' },
      { setup, adapters: { names } },
    );
    onTestFinished(() => again.app.close());
    const same = new FakeBrowser(again.app);
    for (const [name, kept] of browser.cookies) same.cookies.set(name, kept);
    await same.ask('GET', SESSION_ADDRESS);
    const { goTo, sentBackWith } = (await signOut(same)).json<SignOutAtService>();
    expect(sentBackWith).toBeUndefined();
    // The browser signs out there all the same, and stays.
    expect(service.signOut(goTo)).toBeUndefined();
    expect(service.signedOut).toEqual([{ client_id: service.clientId }]);
  });

  it('is not for a session with a password, also when there is a service', async () => {
    const { browser, service, setup } = await world();
    await setup.addAccount('ann@example.org');
    await browser.signIn('ann@example.org', setup.password);
    await browser.ask('GET', SESSION_ADDRESS);
    expect(await signOut(browser)).toMatchObject({ statusCode: 204, body: '' });
    expect(service.asked).toEqual([]);
  });

  it('cannot be begun by another website or a link, and takes no address from anybody', async () => {
    const { browser, service } = await signedIn();
    const evil = 'https://evil.example.org';
    const forged = await browser.ask('DELETE', SESSION_ADDRESS, undefined, { origin: evil });
    expect(forged.statusCode).toBe(403);
    const token = browser.pageToken;
    browser.pageToken = undefined;
    expect((await signOut(browser)).statusCode).toBe(403);
    browser.pageToken = token;
    for (const address of [
      `${SESSION_ADDRESS}?post_logout_redirect_uri=${evil}`,
      `${SESSION_ADDRESS}?goTo=${evil}`,
    ]) {
      expect((await browser.ask('DELETE', address)).statusCode).toBe(400);
    }
    expect((await browser.ask('GET', '/api/session/end')).statusCode).toBe(404);
    expect(await browser.status()).toBe(200);
    const answer = await browser.ask('DELETE', SESSION_ADDRESS, undefined, {
      referer: `${evil}/`,
      'x-forwarded-host': 'evil.example.org',
    });
    expect(answer.body).not.toContain('evil');
    expect(answer.json<SignOutAtService>().goTo.startsWith(service.issuer)).toBe(true);
  });

  it('leaves the proof and the state in no log and nowhere that is kept', async () => {
    const { browser, container, service, setup } = await signedIn({ LOG_LEVEL: 'debug' });
    const places = [inspect(setup.data, { depth: 9 }), inspect(container.serviceSignOut)];
    const { goTo } = (await signOut(browser)).json<SignOutAtService>();
    const secrets = [...service.secrets, ...new URL(goTo).searchParams.values()].filter(
      (text) => !text.startsWith(origin) && text !== service.clientId,
    );
    expect(secrets.length).toBeGreaterThan(4);
    places.push(inspect(setup.data, { depth: 9 }), JSON.stringify(setup.logger.entries));
    for (const secret of secrets) {
      for (const place of places) expect(place).not.toContain(secret);
    }
  });
});

describe('[outbound-urls] where the app goes for a sign-in', () => {
  const result = async (its: ServiceWorld) => {
    const pressed = await press(new FakeBrowser(its.app));
    return [pressed.statusCode, ...(problemsIn(its) as unknown[])];
  };

  it('is a private address only with the switch for it', async () => {
    const without = await world({ OIDC_ALLOW_PRIVATE_ADDRESS: 'false' });
    expect(await result(without)).toEqual([503, 'address-not-allowed']);
    expect(without.service.asked).toEqual([]);
    expect(await result(await world())).toEqual([200]);
  });

  it('is never one of another name than that in the settings', async () => {
    const its = await world();
    const { browser, service } = its;
    service.metadata = {
      jwks_uri: service.addressOf('/keys').replace('localhost', 'keys.localhost'),
    };
    const back = await signInAtService(service, browser);
    expect(sentTo(back)).toEqual([303, '/?service=not-possible']);
    expect(problemsIn(its)).toEqual(['address-not-allowed']);
    expect(service.asked).not.toContain('/keys');
  });

  it('is http only with the setting for it', () => {
    const plain = { ...SETTINGS, OIDC_ISSUER: 'http://id.example.org/' };
    expect(() => fakeApp(plain)).toThrow(/OIDC_ALLOW_HTTP/);
    expect(() => fakeApp({ ...plain, OIDC_ALLOW_PRIVATE_ADDRESS: 'true' })).toThrow();
  });

  it.each([
    // The setting, the switch, the name in the address, where it leads, and whether the app goes there.
    ['https://id.example.org/', false, 'id.example.org', '198.41.0.4', true],
    ['https://id.example.org/', false, 'keys.example.org', '198.41.0.4', true],
    ['https://id.example.org/', false, 'id.example.org', '192.168.7.7', false],
    ['https://id.example.org/', true, 'id.example.org', '192.168.7.7', true],
    ['https://id.example.org/', true, 'keys.example.org', '192.168.7.7', false],
    ['https://id.example.org/', true, 'id.example.org.evil.example', '192.168.7.7', false],
    ['https://ID.Example.org:9443/x', true, 'id.example.org', '::1', true],
    ['https://192.168.7.7/', true, '192.168.7.7', '192.168.7.7', true],
    ['https://192.168.7.7/', true, '192.168.7.8', '192.168.7.8', false],
    ['https://[fd00::7]/', true, 'fd00::7', 'fd00::7', true],
  ])('with %s and the switch %j, from %s to %s: %j', (issuer, allows, host, address, may) => {
    const rule = connectionRule({ issuer, allowsPrivateAddress: allows });
    expect(rule({ host, port: 443, address })).toBe(may);
  });
});

const SETTINGS = {
  OIDC_ISSUER: 'https://id.example.org/',
  OIDC_CLIENT_ID: 'unlisted-client',
  OIDC_CLIENT_SECRET: `${MARKER}-secret`,
};

describe('[oidc-login] what the page to sign in has to know', () => {
  const door = async (settings: Readonly<Record<string, string>>, open = false) => {
    const { app, container } = fakeApp(settings);
    onTestFinished(() => app.close());
    if (open) await container.firstAdmin.open(undefined);
    const asked = await app.inject(DOOR_ADDRESS);
    // Strangers can ask this.
    expect(asked.body).not.toMatch(/example\.org|unlisted-client|marker/);
    return asked.json<unknown>();
  };
  const usual = { needsHttps: false, needsFirstAdmin: false, takesCode: false };

  it('is whether there is a service, and the name that the operator gave it', async () => {
    expect(await door({})).toEqual({ ...usual, takesPasswords: true });
    expect(await door(SETTINGS)).toEqual({ ...usual, takesPasswords: true, service: {} });
    expect(await door({ ...SETTINGS, OIDC_NAME: 'Our home' })).toEqual({
      ...usual,
      takesPasswords: true,
      service: { name: 'Our home' },
    });
  });

  it('is whether the code from the log works, which it does not without passwords', async () => {
    expect(await door(SETTINGS, true)).toMatchObject({ needsFirstAdmin: true, takesCode: true });
    const only = { ...SETTINGS, PASSWORD_SIGN_IN: 'false', OIDC_ADMIN_GROUP: 'admins' };
    expect(await door(only, true)).toEqual({ ...usual, takesPasswords: false, service: {} });
  });
});

describe('[oidc-admin] what an admin sees of the settings', () => {
  const ask = async (settings: Readonly<Record<string, string>>, role: 'admin' | 'user') => {
    const { app, setup } = fakeApp(settings);
    onTestFinished(() => app.close());
    await setup.addAccount('ann@example.org', role);
    const browser = new FakeBrowser(app);
    await browser.signIn('ann@example.org', setup.password);
    const answer = await browser.ask('GET', ROUTES.signInSettings.url);
    expect(answer.body).not.toContain(MARKER);
    return answer;
  };

  it('is all of it but the secret, with the address to register at the service', async () => {
    const answer = await ask(
      {
        ...SETTINGS,
        OIDC_NAME: 'Our home',
        OIDC_USER_GROUP: 'users',
        OIDC_ALLOWED_DOMAINS: 'example.org',
        OIDC_AUTO_ACCOUNTS: 'true',
      },
      'admin',
    );
    expect(answer.json<SignInSettingsAnswer>()).toEqual({
      takesPasswords: true,
      service: {
        accountsOfOthers: 0,
        name: 'Our home',
        address: 'https://id.example.org/',
        clientId: 'unlisted-client',
        returnAddress: `${origin}${SERVICE_RETURN_ADDRESS}`,
        signedOutAddress: `${origin}/signed-out`,
        scopes: ['openid', 'profile', 'email', 'offline_access'],
        fields: {
          email: 'email',
          emailVerified: 'email_verified',
          name: 'name',
          groups: 'groups',
        },
        userGroup: 'users',
        makesAccounts: true,
        allowedDomains: ['example.org'],
        allowsHttp: false,
        allowsPrivateAddress: false,
        askAgainMinutes: 15,
      },
    });
  });

  it('is that there is no service, when there is none', async () => {
    expect((await ask({}, 'admin')).json()).toEqual({ takesPasswords: true });
  });

  it('says that nobody vouches for an address from another field, unless that is set too', async () => {
    const answer = await ask({ ...SETTINGS, OIDC_EMAIL_CLAIM: 'mail' }, 'admin');
    const { fields } = answer.json<SignInSettingsAnswer>().service ?? {};
    expect(fields).toEqual({ email: 'mail', name: 'name' });
  });

  it('is nothing for anybody else', async () => {
    const answer = await ask(SETTINGS, 'user');
    expect(answer.statusCode).toBe(403);
    expect(answer.body).not.toContain('id.example.org');
  });
});
