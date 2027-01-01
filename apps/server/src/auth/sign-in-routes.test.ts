import {
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  PAGE_HEADER,
  SESSION_ADDRESS,
  Secret,
  asAccountId,
  type AccountId,
} from '@unlisted/core';
import type { SignInSetup } from '@unlisted/testing';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Container } from '../compose.js';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';

/** All data is synthetic. */
const ANN = 'ann@example.org';
const BEN = 'ben@example.org';
const MARKER = 'marker-wrong-password';
const SESSION = 'unlisted-session';
const BROWSER = 'unlisted-browser';

let app: FastifyInstance;
let setup: SignInSetup;
let container: Container;
let ann: AccountId;
let browser: FakeBrowser;

/** All that somebody gets back, to the byte. */
const everythingIn = ({ statusCode, headers, body }: LightMyRequestResponse): unknown => {
  const { date: _, ...rest } = headers;
  return { statusCode, headers: rest, body };
};

beforeEach(async () => {
  ({ app, setup, container } = fakeApp());
  onTestFinished(() => app.close());
  ann = await setup.addAccount(ANN);
  browser = new FakeBrowser(app);
});

describe('[sessions] signing in', () => {
  it('says who that is, and gives the browser a session', async () => {
    const response = await browser.signIn(ANN, setup.password);
    const who = {
      id: ann,
      displayName: 'Ann Example',
      email: ANN,
      role: 'user',
      signedInWith: 'local',
      canChangePassword: true,
    };
    expect([response.statusCode, response.json()]).toEqual([200, who]);
    const asked = await browser.ask('GET', SESSION_ADDRESS);
    expect([asked.statusCode, asked.json()]).toEqual([200, who]);
    // The page needs the token again after it was loaded anew.
    expect(asked.headers[PAGE_HEADER]).toBe(response.headers[PAGE_HEADER]);
  });

  it('gives a new session each time, and ends the one that the browser had', async () => {
    await browser.signIn(ANN, setup.password);
    const before = browser.copy();
    const first = { ...browser.cookies.get(SESSION) };
    await browser.signIn(ANN, setup.password);
    expect(browser.cookies.get(SESSION)?.value).not.toBe(first.value);
    expect(await browser.status()).toBe(200);
    expect(await before.status()).toBe(401);
    expect(setup.data.sessions.size).toBe(1);
  });

  it('takes the place of the old one, so that no other session ends for it', async () => {
    const browsers = Array.from({ length: 20 }, () => new FakeBrowser(app));
    for (const each of browsers) {
      await each.signIn(ANN, setup.password);
      setup.clock.advanceMs(1000);
    }
    const [oldest, last] = [browsers[0], browsers[19]];
    // Fails, so nobody is signed out.
    expect((await last?.signIn(ANN, MARKER))?.statusCode).toBe(401);
    expect(setup.data.sessions.size).toBe(20);
    expect((await last?.signIn(ANN, setup.password))?.statusCode).toBe(200);
    expect(setup.data.sessions.size).toBe(20);
    for (const each of browsers) expect(await each.status()).toBe(200);
    // One more browser is one too many.
    await browser.signIn(ANN, setup.password);
    expect([await oldest?.status(), setup.data.sessions.size]).toEqual([401, 20]);
  });

  it('never takes over a session that somebody else has put into the browser', async () => {
    const stranger = new FakeBrowser(app);
    await setup.addAccount(BEN);
    await stranger.signIn(BEN, setup.password);
    for (const planted of [stranger.cookies.get(SESSION)?.value ?? '', 'chosen-by-a-stranger']) {
      const victim = new FakeBrowser(app);
      victim.cookies.set(SESSION, { value: planted, attributes: '' });
      await victim.signIn(ANN, setup.password);
      expect(victim.cookies.get(SESSION)?.value).not.toBe(planted);
      const other = new FakeBrowser(app);
      other.cookies.set(SESSION, { value: planted, attributes: '' });
      expect(await other.status()).toBe(401);
    }
  });

  it('leaves the session of the browser as it is when it fails', async () => {
    await browser.signIn(ANN, setup.password);
    const response = await browser.signIn(ANN, MARKER);
    expect(response.statusCode).toBe(401);
    expect(response.headers).not.toHaveProperty('set-cookie');
    expect(response.headers).not.toHaveProperty(PAGE_HEADER);
    expect(await browser.status()).toBe(200);
  });

  it('gives nothing when the old session cannot be ended or the account cannot be read', async () => {
    await browser.signIn(ANN, setup.password);
    for (const failing of [
      vi.spyOn(setup.sessionRepository, 'remove'),
      vi.spyOn(setup.accountRepository, 'find'),
    ]) {
      failing.mockRejectedValue(new Error(MARKER));
      const response = await browser.copy().signIn(ANN, setup.password);
      failing.mockRestore();
      expect(response.statusCode).toBe(500);
      expect(response.headers).not.toHaveProperty('set-cookie');
      expect(response.headers).not.toHaveProperty(PAGE_HEADER);
      expect(response.body).not.toContain(MARKER);
    }
    expect(setup.logger.contains(MARKER)).toBe(false);
  });
});

describe('[sessions] a session ends everywhere it should', () => {
  let other: FakeBrowser;
  beforeEach(async () => {
    other = new FakeBrowser(app);
    await browser.signIn(ANN, setup.password);
    await other.signIn(ANN, setup.password);
  });

  it('after signing out, for that browser and for whoever has copied its cookie', async () => {
    const copied = browser.copy();
    const response = await browser.ask('DELETE', SESSION_ADDRESS);
    expect([response.statusCode, response.body]).toEqual([204, '']);
    expect([...browser.cookies.keys()]).toEqual([BROWSER]);
    expect([await browser.status(), await copied.status()]).toEqual([401, 401]);
    expect(await other.status()).toBe(200);
  });

  it.each<[string, () => Promise<unknown>]>([
    ['the account is disabled', () => container.accounts.disable(setup.admin, ann)],
    [
      'its password is replaced',
      () => container.accounts.setPassword(ann, new Secret('another long password'), ann),
    ],
    ['it is signed out everywhere', () => container.sessions.endAll(ann)],
  ])('after %s, in every browser and at once', async (_what, change) => {
    await change();
    for (const each of [browser, other]) {
      expect(await each.status()).toBe(401);
      expect((await each.ask('DELETE', SESSION_ADDRESS)).statusCode).toBe(401);
    }
    expect(setup.data.sessions.size).toBe(0);
  });

  it('after the time in the settings', async () => {
    const HOUR = 60 * 60_000;
    const short = fakeApp({ SESSION_IDLE_HOURS: '2', SESSION_MAX_HOURS: '5' });
    onTestFinished(() => short.app.close());
    await short.setup.addAccount(ANN);
    const visitor = new FakeBrowser(short.app);
    await visitor.signIn(ANN, setup.password);
    expect(visitor.cookies.get(SESSION)?.attributes).toContain('Max-Age=18000;');
    for (let hour = 1; hour < 5; hour += 1) {
      short.setup.clock.advanceMs(HOUR);
      expect(await visitor.status()).toBe(200);
    }
    short.setup.clock.advanceMs(HOUR);
    expect(await visitor.status()).toBe(401);
    await visitor.signIn(ANN, setup.password);
    short.setup.clock.advanceMs(2 * HOUR);
    expect(await visitor.status()).toBe(401);
  });
});

describe('[sessions] a cookie that is no session', () => {
  it.each([
    ['empty', `${SESSION}=`],
    ['made up', `${SESSION}=made-up`],
    ['with other letters', `${SESSION}=a%20b`],
    ['very long', `${SESSION}=${'x'.repeat(5000)}`],
    ['with another name', 'other=token-1'],
    ['no cookie at all', ';;=;'],
  ])('is nobody: %s', async (_what, cookie) => {
    const response = await app.inject({ url: SESSION_ADDRESS, headers: { cookie } });
    expect(response.statusCode).toBe(401);
    expect(setup.logger.entries).toEqual([]);
  });

  it('is what there is when the browser sends two, whichever comes first', async () => {
    await browser.signIn(ANN, setup.password);
    const own = `${SESSION}=${browser.cookies.get(SESSION)?.value ?? ''}`;
    const ask = async (cookie: string): Promise<number> =>
      (await app.inject({ url: SESSION_ADDRESS, headers: { cookie } })).statusCode;
    expect(await ask(`x=1; ${own}; y=2`)).toBe(200);
    expect(await ask(`${own}; ${SESSION}=planted`)).toBe(401);
    expect(await ask(`${SESSION}=planted; ${own}`)).toBe(401);
    // Only the name of the other mode, which nothing gives out here.
    expect(await ask(own.replace(SESSION, `__Host-${SESSION}`))).toBe(401);
  });

  it('is also the mark of a known browser, which opens nothing', async () => {
    await browser.signIn(ANN, setup.password);
    const mark = browser.cookies.get(BROWSER)?.value ?? '';
    for (const cookie of [`${BROWSER}=${mark}`, `${SESSION}=${mark}`]) {
      const response = await app.inject({ url: SESSION_ADDRESS, headers: { cookie } });
      expect(response.statusCode).toBe(401);
    }
  });
});

describe('[session-cookie] the cookies', () => {
  const https = 'https://unlisted.example.org';
  const http = 'http://unlisted.example.org';
  const plain = { [SESSION]: 2_592_000, [BROWSER]: 7_776_000 };
  const protectedOnes = { [`__Host-${SESSION}`]: 2_592_000, [`__Host-${BROWSER}`]: 7_776_000 };

  it.each([
    [https, undefined, protectedOnes, '; Secure'],
    // The setting changes nothing here.
    [https, 'true', protectedOnes, '; Secure'],
    [origin, undefined, plain, ''],
    [origin, 'true', plain, ''],
    [http, 'true', plain, ''],
  ])('at %s with ALLOW_HTTP_SIGN_IN=%s', async (address, allowed, names, secure) => {
    const run = fakeApp({ BASE_URL: address, ALLOW_HTTP_SIGN_IN: allowed ?? '' });
    onTestFinished(() => run.app.close());
    await run.setup.addAccount(ANN);
    const visitor = new FakeBrowser(run.app, address);
    // What a proxy or a stranger says about the protocol counts for nothing.
    const said = { 'x-forwarded-proto': secure === '' ? 'https' : 'http' };
    const typed = { email: ANN, password: run.setup.password };
    const response = await visitor.ask('POST', SESSION_ADDRESS, typed, said);
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toEqual(
      Object.entries(names).map(
        ([name, seconds]) =>
          expect.stringMatching(
            new RegExp(
              `^${name}=[\\w-]+; Max-Age=${String(seconds)}; Path=/; HttpOnly; SameSite=Lax${secure}$`,
            ),
          ) as unknown,
      ),
    );
    // The browser has kept them, and they work.
    expect(await visitor.status()).toBe(200);
    const out = await visitor.ask('DELETE', SESSION_ADDRESS);
    const session = Object.keys(names)[0] ?? '';
    expect(out.headers['set-cookie']).toEqual(
      [session.replace('session', 'waiting'), session].map(
        (name) => `${name}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax${secure}`,
      ),
    );
    expect(await visitor.status()).toBe(401);
  });
});

describe('[abuse-limits] what a failed sign-in tells', () => {
  it('is the same for an unknown address, a wrong password and a disabled account', async () => {
    const cem = await setup.addAccount('cem@example.org');
    await container.accounts.disable(setup.admin, cem);
    const work = async (email: string, password: string): Promise<[unknown, number]> => {
      const before = setup.hasher.work;
      const answer = await new FakeBrowser(app).signIn(email, password);
      return [everythingIn(answer), setup.hasher.work - before];
    };
    const expected = await work('nobody@example.org', MARKER);
    expect(expected[0]).toMatchObject({ statusCode: 401 });
    expect(await work(ANN, MARKER)).toEqual(expected);
    expect(await work('cem@example.org', setup.password)).toEqual(expected);
    expect(await work('no address at all', MARKER)).toEqual(expected);
    expect(JSON.parse((expected[0] as { body: string }).body)).toEqual({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'The email address or the password is not right',
      reason: 'wrong-login',
      details: {},
    });
  });

  it('is the same wait after 5 tries, whether or not somebody has the address', async () => {
    const waits: unknown[] = [];
    for (const [index, email] of [ANN, 'nobody@example.org'].entries()) {
      const visitor = new FakeBrowser(app, origin, `203.0.113.${String(index)}`);
      for (let tries = 0; tries < 5; tries += 1) {
        expect((await visitor.signIn(email, MARKER)).statusCode).toBe(401);
      }
      const response = await visitor.signIn(email, setup.password);
      waits.push(everythingIn(response));
      expect(response.statusCode).toBe(429);
      expect(response.headers['retry-after']).toBe('180');
      expect(response.json()).toEqual({
        statusCode: 429,
        error: 'Too Many Requests',
        message: 'There were too many tries. Try again in 3 minutes',
        reason: 'wait',
        details: { seconds: 180 },
      });
    }
    expect(waits[0]).toEqual(waits[1]);
  });

  it('is a wait too when the app is too busy for one more', async () => {
    setup.hasher.isBusy = true;
    const response = await browser.signIn(ANN, setup.password);
    expect([response.statusCode, response.headers['retry-after']]).toEqual([429, '5']);
    expect(response.json()).toMatchObject({
      message: expect.stringContaining('in a minute') as unknown,
    });
  });
});

describe('[abuse-limits] who counts as one visitor', () => {
  const PROXY = '172.20.0.2';
  const tryFrom = (target: FastifyInstance, remoteAddress: string, forwarded: string) =>
    target
      .inject({
        method: 'POST',
        url: SESSION_ADDRESS,
        remoteAddress,
        headers: { origin, 'x-forwarded-for': forwarded },
        payload: { email: ANN, password: MARKER },
      })
      .then(({ statusCode }) => statusCode);

  it('is not changed by an address that the visitor writes', async () => {
    const answers: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      answers.push(await tryFrom(app, '203.0.113.9', `198.51.100.${String(index)}`));
    }
    expect(answers).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('is the address that a proxy in TRUSTED_PROXIES gives', async () => {
    const run = fakeApp({ TRUSTED_PROXIES: PROXY });
    onTestFinished(() => run.app.close());
    for (let index = 0; index < 5; index += 1) await tryFrom(run.app, PROXY, '198.51.100.1');
    expect(await tryFrom(run.app, PROXY, '198.51.100.1')).toBe(429);
    expect(await tryFrom(run.app, PROXY, '198.51.100.2')).toBe(401);
  });
});

describe('[sign-in-limits] a browser in which somebody has signed in', () => {
  /** Strangers at many places use up all tries for this address. */
  async function guess(target: FastifyInstance): Promise<void> {
    for (let index = 0; index < 60; index += 1) {
      const from = `198.51.100.${String(index)}`;
      await new FakeBrowser(target, origin, from).signIn(ANN, MARKER);
    }
  }

  it('still gets in from a new place, after signing out and after a restart', async () => {
    await browser.signIn(ANN, setup.password);
    await browser.ask('DELETE', SESSION_ADDRESS);
    const restarted = fakeApp({}, { setup }).app;
    onTestFinished(() => restarted.close());
    for (const target of [app, restarted]) {
      await guess(target);
      const elsewhere = new FakeBrowser(target, origin, '203.0.113.5');
      expect((await elsewhere.signIn(ANN, setup.password)).statusCode).toBe(429);
      elsewhere.cookies.set(BROWSER, browser.cookies.get(BROWSER) ?? { value: '', attributes: '' });
      expect((await elsewhere.signIn(ANN, setup.password)).statusCode).toBe(200);
    }
  });

  it('waits like everybody with a mark that is changed, or that is for another address', async () => {
    await setup.addAccount(BEN);
    await browser.signIn(ANN, setup.password);
    const own = browser.cookies.get(BROWSER)?.value ?? '';
    await browser.signIn(BEN, setup.password);
    const others = browser.cookies.get(BROWSER)?.value ?? '';
    await guess(app);
    const answers: unknown[] = [];
    for (const value of [undefined, `${own}x`, others, 'made-up']) {
      const elsewhere = new FakeBrowser(app, origin, '203.0.113.5');
      if (value !== undefined) elsewhere.cookies.set(BROWSER, { value, attributes: '' });
      answers.push(everythingIn(await elsewhere.signIn(ANN, setup.password)));
    }
    expect(answers[0]).toMatchObject({ statusCode: 429 });
    for (const answer of answers) expect(answer).toEqual(answers[0]);
  });
});

describe('[no-secrets-in-logs] what is typed to sign in', () => {
  it('is in no log and in no answer, whatever happens', async () => {
    const texts: string[] = [];
    const send = async (payload: object | string, headers = {}): Promise<void> => {
      for (const url of [SESSION_ADDRESS, FIRST_ADMIN_ADDRESS]) {
        const response = await app.inject({
          method: 'POST',
          url,
          headers: { origin, cookie: `${SESSION}=${MARKER}; ${BROWSER}=${MARKER}`, ...headers },
          payload,
        });
        texts.push(JSON.stringify(everythingIn(response)));
      }
    };
    await container.firstAdmin.open(undefined);
    const login = { email: `${MARKER}@example.org`, password: MARKER };
    const all = { ...login, code: MARKER, displayName: MARKER };
    await send(login);
    await send(all);
    await send({ ...all, [MARKER]: MARKER });
    await send({ email: MARKER, password: { [MARKER]: MARKER } });
    await send(`{"password":"${MARKER}`, { 'content-type': 'application/json' });
    await send(`password=${MARKER}`, { 'content-type': 'application/x-www-form-urlencoded' });
    for (let index = 0; index < 6; index += 1) await send(login);
    vi.spyOn(setup.accountRepository, 'findLogin').mockRejectedValue(new Error(MARKER));
    await new FakeBrowser(app, origin, '203.0.113.5').signIn(ANN, MARKER);
    expect(texts.join('\n')).not.toContain(MARKER);
    expect(setup.logger.entries.map(({ level }) => level)).toContain('error');
    expect(setup.logger.contains(MARKER)).toBe(false);
    await container.failedSignIns.stop();
    expect(JSON.stringify(setup.audit.written)).toContain('login-refused');
    expect(JSON.stringify(setup.audit.written)).not.toContain(MARKER);
  });

  it('never shows the token of a session, except in its cookie', async () => {
    const response = await browser.signIn(ANN, setup.password);
    const asked = await browser.ask('GET', SESSION_ADDRESS);
    const token = browser.cookies.get(SESSION)?.value ?? 'missing';
    const { 'set-cookie': cookies, ...headers } = response.headers;
    expect(JSON.stringify(cookies)).toContain(token);
    const shown = [headers, response.body, asked.headers, asked.body, setup.logger.entries];
    expect(JSON.stringify(shown)).not.toContain(token);
    // Nor what the database has of it, which the token of the page must not be either.
    const [stored = 'missing'] = setup.data.sessions.keys();
    expect(JSON.stringify([shown, cookies])).not.toContain(stored);
  });
});

describe('[sign-in] what the routes take', () => {
  it.each([
    ['no password', { email: ANN }],
    ['an empty password', { email: ANN, password: '' }],
    ['a password that is null', { email: ANN, password: null }],
    ['an empty address', { email: '', password: MARKER }],
    ['a very long address', { email: 'x'.repeat(255), password: MARKER }],
    ['a very long password', { email: ANN, password: 'x'.repeat(257) }],
    ['a field that is not known', { email: ANN, password: MARKER, remember: true }],
    ['a list', [ANN, MARKER]],
  ])('refuses %s, without counting it as a try', async (_what, payload) => {
    for (let index = 0; index < 10; index += 1) {
      const response = await browser.ask('POST', SESSION_ADDRESS, payload);
      expect(response.statusCode).toBe(400);
    }
    expect(setup.hasher.work).toBe(1); // For the account that this test has.
    expect((await browser.signIn(ANN, setup.password)).statusCode).toBe(200);
  });

  it('refuses more than 16 KB, before it is read as a whole', async () => {
    const payload = { email: ANN, password: 'x'.repeat(16 * 1024) };
    for (const url of [SESSION_ADDRESS, FIRST_ADMIN_ADDRESS]) {
      expect((await browser.ask('POST', url, payload)).statusCode).toBe(413);
    }
  });

  // The kinds that a form of another website can send without asking first.
  it.each(['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x'])(
    'takes no %s',
    async (type) => {
      const response = await app.inject({
        method: 'POST',
        url: SESSION_ADDRESS,
        headers: { origin, 'content-type': type },
        payload: JSON.stringify({ email: ANN, password: setup.password }),
      });
      expect([400, 415]).toContain(response.statusCode);
      expect(response.headers).not.toHaveProperty('set-cookie');
    },
  );
});

describe('[first-run] making the first admin in the browser', () => {
  const typed = {
    displayName: 'Dia Example',
    email: 'dia@example.org',
    password: 'a long password',
  };
  const door = async (): Promise<unknown> => (await browser.ask('GET', DOOR_ADDRESS)).json();
  const send = (code: string, changes: object = {}) =>
    browser.ask('POST', FIRST_ADMIN_ADDRESS, { ...typed, code, ...changes });
  const admins = () => [...setup.data.accounts.values()].filter(({ role }) => role === 'admin');

  it('works once with the code, and then the admin signs in like everybody', async () => {
    const code = (await container.firstAdmin.open(undefined))?.reveal() ?? '';
    expect(await door()).toEqual({
      needsFirstAdmin: true,
      takesCode: true,
      takesPasswords: true,
      needsHttps: false,
    });
    const response = await send(code);
    expect([response.statusCode, response.body]).toEqual([204, '']);
    expect(response.headers).not.toHaveProperty('set-cookie');
    expect(await door()).toEqual({
      needsFirstAdmin: false,
      takesCode: false,
      takesPasswords: true,
      needsHttps: false,
    });
    const second = await send(code, { email: 'eve@example.org' });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ reason: 'nothing-to-set-up', details: {} });
    expect(admins()).toHaveLength(1);
    const signedIn = await browser.signIn(typed.email, typed.password);
    expect(signedIn.json()).toMatchObject({ role: 'admin', displayName: 'Dia Example' });
  });

  it('refuses a wrong code and a missing one, and makes nothing', async () => {
    await container.firstAdmin.open(undefined);
    const wrong = await send('made-up');
    expect(wrong.statusCode).toBe(403);
    expect(wrong.json()).toMatchObject({ reason: 'wrong-code', details: {} });
    for (const code of ['', undefined]) {
      const response = await browser.ask('POST', FIRST_ADMIN_ADDRESS, { ...typed, code });
      expect(response.statusCode).toBe(400);
    }
    expect(admins()).toEqual([]);
  });

  it('[first-start] asks before it makes a second account, and only whoever has the code', async () => {
    const code = (await container.firstAdmin.open(undefined))?.reveal() ?? '';
    const { person } = setup.service;
    await setup.serviceAccountsWith().accountFor({ ...person, email: 'Dia@Example.org' });
    for (const evenIfSecond of [undefined, true]) {
      const guessed = await send('made-up', { evenIfSecond });
      expect([guessed.statusCode, guessed.json()]).toMatchObject([403, { reason: 'wrong-code' }]);
    }
    for (const evenIfSecond of [undefined, false]) {
      const asks = await send(code, { evenIfSecond });
      expect(asks.statusCode).toBe(409);
      expect(asks.json()).toMatchObject({ reason: 'will-be-second-account', details: {} });
      expect(asks.body).not.toMatch(/dia@/i);
    }
    expect(admins()).toEqual([]);
    expect(await door()).toMatchObject({ takesCode: true });
    expect((await send(code, { evenIfSecond: true })).statusCode).toBe(204);
    const signedIn = await browser.signIn(typed.email, typed.password);
    expect(signedIn.json()).toMatchObject({ role: 'admin', displayName: 'Dia Example' });
  });

  it('asks to wait after 5 wrong codes', async () => {
    await container.firstAdmin.open(undefined);
    for (let index = 0; index < 5; index += 1) await send('made-up');
    const response = await send('made-up');
    expect([response.statusCode, response.headers['retry-after']]).toEqual([429, '180']);
    expect(response.json()).toMatchObject({ reason: 'wait', details: { seconds: 180 } });
  });

  it('counts the wrong codes of each visitor behind a proxy in TRUSTED_PROXIES', async () => {
    const PROXY = '172.20.0.2';
    const run = fakeApp({ TRUSTED_PROXIES: PROXY });
    onTestFinished(() => run.app.close());
    const code = (await run.container.firstAdmin.open(undefined))?.reveal() ?? '';
    const proxy = new FakeBrowser(run.app, origin, PROXY);
    const tryFrom = async (visitor: string, typedCode = 'made-up') => {
      const body = { ...typed, code: typedCode };
      const headers = { 'x-forwarded-for': visitor };
      return (await proxy.ask('POST', FIRST_ADMIN_ADDRESS, body, headers)).statusCode;
    };
    const answers: number[] = [];
    for (let index = 0; index < 6; index += 1) answers.push(await tryFrom('198.51.100.1'));
    expect(answers).toEqual([403, 403, 403, 403, 403, 429]);
    // Somebody who guesses keeps only themselves waiting, and not the operator.
    expect(await tryFrom('198.51.100.1', code)).toBe(429);
    expect(await tryFrom('198.51.100.2', code)).toBe(204);
  });

  it('says what to change in each field, only to whoever has the code', async () => {
    const code = (await container.firstAdmin.open(undefined))?.reveal() ?? '';
    const bad = { displayName: ' ', email: 'no address', password: 'short' };
    const response = await send(code, bad);
    expect(response.statusCode).toBe(400);
    expect(response.json<{ problems: { field: string }[] }>().problems.map((p) => p.field)).toEqual(
      ['displayName', 'email', 'password'],
    );
    expect((await send('made-up', bad)).json()).not.toHaveProperty('problems');
    expect((await send(code)).statusCode).toBe(204);
  });

  it('is closed, and so is signing in, when passwords are switched off', async () => {
    const run = fakeApp({
      PASSWORD_SIGN_IN: 'false',
      OIDC_ISSUER: 'https://id.example.org',
      OIDC_CLIENT_ID: 'unlisted',
      OIDC_CLIENT_SECRET: 'made-up',
      OIDC_ADMIN_GROUP: 'admins',
    });
    onTestFinished(() => run.app.close());
    await run.setup.addAccount(ANN);
    expect(await run.container.firstAdmin.open(new Secret('chosen-by-operator'))).toBeUndefined();
    const visitor = new FakeBrowser(run.app);
    const asked = await visitor.ask('GET', DOOR_ADDRESS);
    expect(asked.json()).toEqual({
      needsFirstAdmin: false,
      takesCode: false,
      takesPasswords: false,
      service: {},
      needsHttps: false,
    });
    const made = await visitor.ask('POST', FIRST_ADMIN_ADDRESS, {
      ...typed,
      code: 'chosen-by-operator',
    });
    expect(made.statusCode).toBe(409);
    const signedIn = await visitor.signIn(ANN, run.setup.password);
    expect(signedIn.statusCode).toBe(403);
    expect(signedIn.json()).toMatchObject({ reason: 'passwords-off', details: {} });
    expect(signedIn.headers).not.toHaveProperty('set-cookie');
    expect(run.setup.data.accounts.size).toBe(1);
  });
});

describe('[session-cookie] the page to sign in', () => {
  it.each([
    [{ BASE_URL: 'https://unlisted.example.org' }, true],
    [{ BASE_URL: 'https://unlisted.example.org', ALLOW_HTTP_SIGN_IN: 'true' }, true],
    [{ BASE_URL: 'http://unlisted.example.org', ALLOW_HTTP_SIGN_IN: 'true' }, false],
    [{ BASE_URL: 'http://localhost:3000' }, false],
  ])('gets to know whether a password may only go over https: %o', async (settings, needsHttps) => {
    const run = fakeApp(settings);
    onTestFinished(() => run.app.close());
    const response = await new FakeBrowser(run.app).ask('GET', DOOR_ADDRESS);
    expect(response.json()).toMatchObject({ needsHttps });
    // Strangers can ask this, so it does not say where the app is.
    expect(response.body).not.toContain('example.org');
  });
});

describe('[sessions] an account that is gone', () => {
  it('is nobody, also when it goes between the check and the answer', async () => {
    await browser.signIn(ANN, setup.password);
    vi.spyOn(setup.accountRepository, 'find').mockResolvedValue(undefined);
    expect(await browser.status()).toBe(401);
    const response = await new FakeBrowser(app).signIn(ANN, setup.password);
    expect(response.statusCode).toBe(401);
    expect(response.headers).not.toHaveProperty('set-cookie');
    expect(asAccountId(ann)).toBe(ann);
  });
});
