import {
  FIRST_ADMIN_ADDRESS,
  PAGE_HEADER,
  SESSION_ADDRESS,
  type ProblemCode,
  type WhoIsSignedIn,
} from '@unlisted/core';
import type { SignInSetup } from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { DeclaredRoute } from './route-access.js';
import { FakeBrowser, fakeApp, origin } from '../../test-support.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const CHANGING = ['POST', 'PUT', 'PATCH', 'DELETE'] as const;
type Changing = (typeof CHANGING)[number];

const isChanging = ({ method }: DeclaredRoute): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method);
/** An address of this route, as somebody would ask for it. */
const addressOf = ({ url }: DeclaredRoute): string =>
  url.replace(':personId', PERSON).replaceAll(/:\w+/g, 'x');

const CODE: ProblemCode = 'ADDRESS-01';

let app: FastifyInstance;
let setup: SignInSetup;
/** Somebody who is signed in, in the app itself. */
let browser: FakeBrowser;
beforeEach(async () => {
  ({ app, setup } = fakeApp());
  onTestFinished(() => app.close());
  await setup.addAccount('ann@example.org', 'admin');
  browser = new FakeBrowser(app);
});

const signIn = () => browser.signIn('ann@example.org', setup.password);
const cookieOf = (from: FakeBrowser): string =>
  [...from.cookies].map(([name, { value }]) => `${name}=${value}`).join('; ');

/** Other addresses, some of them as close to the right one as they can be. */
const FOREIGN = [
  'https://evil.example.net',
  'https://localhost:3000',
  'http://localhost',
  'http://localhost:30000',
  'http://localhost:3000.evil.example.net',
  'http://evil.example.net/http://localhost:3000',
  'http://127.0.0.1:3000',
  'http://LOCALHOST:3000',
  'http://localhost:3000/',
  `${origin}, ${origin}`,
  ` ${origin}, https://evil.example.net`,
];

describe('[csrf] every route of the app that changes something', () => {
  // From the list of the server itself, so that no new route can be left out.
  it('refuses a request from elsewhere, from nowhere, and without the token of the page', async () => {
    await signIn();
    await app.ready();
    const routes = app.declaredRoutes.filter(isChanging);
    expect(routes.map(({ method, url }) => `${method} ${url}`)).toEqual(
      expect.arrayContaining([
        `POST ${SESSION_ADDRESS}`,
        `DELETE ${SESSION_ADDRESS}`,
        `POST ${FIRST_ADMIN_ADDRESS}`,
      ]),
    );
    const cookie = cookieOf(browser);
    const token = browser.pageToken ?? '';
    for (const route of routes) {
      const ask = async (headers: Record<string, string>): Promise<number> => {
        const url = addressOf(route);
        const method = route.method as Changing;
        return (await app.inject({ method, url, headers: { cookie, ...headers } })).statusCode;
      };
      const name = `${route.method} ${route.url}`;
      for (const foreign of [...FOREIGN, 'null', '']) {
        expect(await ask({ origin: foreign, [PAGE_HEADER]: token }), name).toBe(403);
      }
      expect(await ask({ [PAGE_HEADER]: token }), name).toBe(403);
      // Whoever is not signed in has no token yet, and another website cannot send this for them.
      if (route.access === 'public') continue;
      for (const wrong of ['', 'made-up', `${token}x`, token.slice(1), `${token}, ${token}`]) {
        expect(await ask({ origin, [PAGE_HEADER]: wrong }), name).toBe(403);
      }
      expect(await ask({ origin }), name).toBe(403);
    }
    expect(await browser.status()).toBe(200);
  });
});

describe('[csrf] a route that somebody adds later', () => {
  it.each(['public', 'own-session', 'signed-in', 'admin', 'person'] as const)(
    'is protected without doing anything, for any method, when it is for: %s',
    async (who) => {
      const handler = vi.fn(() => 'done');
      const access = who === 'person' ? ({ person: 'manage' } as const) : who;
      app.route({
        method: [...CHANGING],
        url: who === 'person' ? '/people/:personId/thing' : '/thing',
        config: { access },
        handler,
      });
      await signIn();
      const url = who === 'person' ? `/people/${PERSON}/thing` : '/thing';
      const cookie = cookieOf(browser);
      for (const method of CHANGING) {
        for (const headers of [{ cookie }, { cookie, origin: 'https://evil.example.net' }]) {
          expect((await app.inject({ method, url, headers })).statusCode).toBe(403);
        }
      }
      expect(handler).not.toHaveBeenCalled();
      const right = { cookie, origin, [PAGE_HEADER]: browser.pageToken ?? '' };
      const response = await app.inject({ method: 'POST', url, headers: right });
      expect(response.statusCode).toBe(who === 'person' ? 404 : 200);
    },
  );

  it('is protected for a method that the app does not know as one that only reads', async () => {
    app.addHttpMethod('PROPFIND');
    const handler = vi.fn(() => 'done');
    app.route({ method: 'PROPFIND', url: '/thing', config: { access: 'public' }, handler });
    const response = await app.inject({ method: 'PROPFIND' as 'GET', url: '/thing' });
    expect(response.statusCode).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it('needs none of it to read', async () => {
    await signIn();
    const headers = { cookie: cookieOf(browser), origin: 'https://evil.example.net' };
    const response = await app.inject({ url: SESSION_ADDRESS, headers });
    expect(response.statusCode).toBe(200);
    // The other website cannot read the answer: nothing here allows it to.
    expect(Object.keys(response.headers).join()).not.toMatch(/access-control/i);
    const asksFirst = await app.inject({ method: 'OPTIONS', url: SESSION_ADDRESS, headers });
    expect(asksFirst.statusCode).toBe(404);
    expect(Object.keys(asksFirst.headers).join()).not.toMatch(/access-control/i);
  });
});

describe('[csrf] the token of the page', () => {
  it('is another one for each session, and works for no other', async () => {
    await signIn();
    const other = new FakeBrowser(app);
    await other.signIn('ann@example.org', setup.password);
    expect(other.pageToken).toBeTruthy();
    expect(other.pageToken).not.toBe(browser.pageToken);
    other.pageToken = browser.pageToken;
    expect((await other.ask('DELETE', SESSION_ADDRESS)).statusCode).toBe(403);
    expect(await other.status()).toBe(200);
    // Asking who is signed in has given it the right one again.
    expect((await other.ask('DELETE', SESSION_ADDRESS)).statusCode).toBe(204);
  });

  it('of a session before says so, so that the page can get the new one and go on', async () => {
    await signIn();
    const old = browser.pageToken ?? '';
    // The same person signs in again in another tab.
    const now = (await signIn()).json<WhoIsSignedIn>();
    const refused = await browser.ask('DELETE', SESSION_ADDRESS, undefined, { [PAGE_HEADER]: old });
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({
      statusCode: 403,
      error: 'Forbidden',
      message: 'This page is not up to date any more. Load it again',
      reason: 'page-out-of-date',
      details: {},
    });
    // The new token is not in the refusal. The page asks who is signed in now, which can be somebody else.
    expect(refused.headers).not.toHaveProperty(PAGE_HEADER);
    expect((await browser.ask('GET', SESSION_ADDRESS)).json()).toEqual(now);
    expect((await browser.ask('DELETE', SESSION_ADDRESS)).statusCode).toBe(204);
  });

  it('is not what is wrong when a request comes from elsewhere, or nobody is signed in', async () => {
    await signIn();
    const cookie = cookieOf(browser);
    const ask = async (headers: Record<string, string>): Promise<unknown> =>
      (await app.inject({ method: 'DELETE', url: SESSION_ADDRESS, headers })).json();
    for (const from of [{}, { origin: 'null' }, { origin: 'https://evil.example.net' }]) {
      expect(await ask({ cookie, ...from })).not.toHaveProperty('reason');
    }
    expect(await ask({ origin })).toMatchObject({ statusCode: 401 });
    expect(await ask({ origin })).not.toHaveProperty('reason');
  });

  it('is refused for an actor source that gives none', async () => {
    const { container } = fakeApp();
    const { accountId } = setup.admin;
    const source = { actorFor: () => Promise.resolve({ accountId, role: 'admin' } as never) };
    const { buildApp } = await import('../../app.js');
    const careless = buildApp({ ...container, actorSource: source });
    onTestFinished(() => careless.close());
    careless.post('/thing', { config: { access: 'admin' } }, () => 'done');
    for (const token of [undefined, '', 'undefined', 'null']) {
      const headers = { origin, ...(token === undefined ? {} : { [PAGE_HEADER]: token }) };
      const response = await careless.inject({ method: 'POST', url: '/thing', headers });
      expect(response.statusCode).toBe(403);
    }
  });
});

describe('[csrf] behind a reverse proxy', () => {
  const PROXY = '172.20.0.2';
  const address = 'https://unlisted.example.org';

  it('only BASE_URL counts, whatever the proxy or a visitor says about the host', async () => {
    const run = fakeApp({ BASE_URL: address, TRUSTED_PROXIES: PROXY });
    onTestFinished(() => run.app.close());
    await run.setup.addAccount('ann@example.org');
    const evil = 'evil.example.net';
    const ask = async (from: string, headers: Record<string, string>): Promise<number> => {
      const response = await run.app.inject({
        method: 'POST',
        url: SESSION_ADDRESS,
        remoteAddress: PROXY,
        headers: { 'x-forwarded-for': '203.0.113.9', origin: from, ...headers },
        payload: { email: 'ann@example.org', password: run.setup.password },
      });
      return response.statusCode;
    };
    // The proxy speaks http with the app, and may name the app by another host.
    for (const headers of [
      {},
      { host: 'app:3000' },
      { host: evil, 'x-forwarded-host': evil, 'x-forwarded-proto': 'http' },
      { forwarded: `host=${evil};proto=http` },
    ]) {
      expect(await ask(address, headers)).toBe(200);
      expect(await ask(`https://${evil}`, headers)).toBe(403);
      expect(await ask(`http://${evil}`, headers)).toBe(403);
      expect(await ask('http://app:3000', headers)).toBe(403);
      expect(await ask('http://unlisted.example.org', headers)).toBe(403);
    }
  });
});

describe('[error-codes] the app is opened at another address', () => {
  const ask = (from: string) =>
    app.inject({
      method: 'POST',
      url: SESSION_ADDRESS,
      headers: { origin: from },
      payload: { email: 'ann@example.org', password: 'marker password' },
    });

  it('which the answer and the log say, with the code and without the address', async () => {
    const response = await ask('http://marker.example.net');
    expect(response.json()).toEqual({
      statusCode: 403,
      error: 'Forbidden',
      message: 'This works only at the address that is set as BASE_URL. Open the app there',
      problemCode: CODE,
    });
    expect(setup.logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('BASE_URL is not the address') as unknown,
        fields: { problemCode: CODE },
      },
    ]);
    expect(setup.logger.contains('marker')).toBe(false);
  });

  it('which is logged once an hour at most, because strangers can bring it about', async () => {
    for (let index = 0; index < 20; index += 1) await ask(`http://${String(index)}.example.net`);
    expect(setup.logger.entries).toHaveLength(1);
    await setup.timers.advance(60 * 60_000);
    await ask('http://marker.example.net');
    expect(setup.logger.entries).toHaveLength(2);
  });

  it('which nobody can tell when the browser does not say from where', async () => {
    for (const from of ['null', '']) {
      expect((await ask(from)).json()).toEqual({
        statusCode: 403,
        error: 'Forbidden',
        message: 'This did not come from a page of the app. Load the page again',
      });
    }
    expect(setup.logger.entries).toEqual([]);
  });
});
