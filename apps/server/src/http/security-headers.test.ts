import {
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  ROUTES,
  SERVICE_LOGIN_ADDRESS,
  SERVICE_RETURN_ADDRESS,
  SESSION_ADDRESS,
  type Route,
} from '@unlisted/core';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { FakeBrowser, fakeApp, origin } from '../test-support.js';
import type { WebApp, WebFile } from '../web/read-web-app.js';

/** Letter by letter, so that no change of what a page may do goes unnoticed. */
const POLICY =
  "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; " +
  "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
const usual = {
  'content-security-policy': POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

const file = (isForever: boolean): WebFile => ({
  content: Buffer.from('made-up'),
  type: 'text/html',
  etag: '"x"',
  isForever,
});
const webApp: WebApp = {
  page: file(false),
  files: new Map([
    ['/made-up.js', file(false)],
    ['/assets/made-up.js', file(true)],
  ]),
};

function appAt(baseUrl: string): FastifyInstance {
  const { app } = fakeApp({ BASE_URL: baseUrl }, { webApp });
  onTestFinished(() => app.close());
  const open = { config: { access: 'public' } } as const;
  app.get('/api/fails', open, () => Promise.reject(new Error('made-up')));
  app.get('/api/throws', open, () => {
    throw new Error('made-up');
  });
  // The error reply fails too, so the last resort answers.
  app.get('/api/fails-twice', open, () => Promise.reject(new Error('made-up')));
  app.addHook('onSend', async (request) => {
    if (request.url === '/api/fails-twice') await Promise.reject(new Error('made-up'));
  });
  return app;
}

const AGAIN = 'no-cache';
const FOREVER = 'public, max-age=31536000, immutable';
const answers: readonly (readonly [string, string | InjectOptions, number, string])[] = [
  ['the page', '/', 200, AGAIN],
  ['the address of a screen', '/people', 200, AGAIN],
  ['a file', '/made-up.js', 200, AGAIN],
  ['a file whose name changes with it', '/assets/made-up.js', 200, FOREVER],
  ['a file that is not there', '/assets/old.js', 404, 'no-store'],
  [
    'a file that the browser has already',
    { url: '/', headers: { 'if-none-match': '"x"' } },
    304,
    AGAIN,
  ],
  ['the health check', '/healthz', 200, 'no-store'],
  ['a route', DOOR_ADDRESS, 200, 'no-store'],
  ['a refusal of the access check', SESSION_ADDRESS, 401, 'no-store'],
  ['a forged request', { url: SESSION_ADDRESS, method: 'DELETE' }, 403, 'no-store'],
  [
    'input that is wrong',
    { url: SESSION_ADDRESS, method: 'POST', headers: { origin }, payload: {} },
    400,
    'no-store',
  ],
  ['an address of the API that is none', '/api/made-up', 404, 'no-store'],
  ['an address that cannot be read', '/%zz', 400, 'no-store'],
  ['an address of the API that cannot be read', '/api/%zz', 400, 'no-store'],
  ['a route that fails', '/api/fails', 500, 'no-store'],
  ['a route that breaks', '/api/throws', 500, 'no-store'],
  ['an error reply that fails too', '/api/fails-twice', 500, 'no-store'],
];

describe('[transport] every answer has the headers that protect a page', () => {
  it.each(answers)('%s', async (_what, request, statusCode, cacheControl) => {
    const response = await appAt(origin).inject(request);
    expect(response.statusCode).toBe(statusCode);
    expect(response.headers).toMatchObject({ ...usual, 'cache-control': cacheControl });
  });

  it.each(answers)('and leaves HSTS to the reverse proxy: %s', async (_what, request) => {
    for (const address of [origin, 'https://unlisted.example.org']) {
      const { headers } = await appAt(address).inject(request);
      expect(headers).toMatchObject(usual);
      expect(headers).not.toHaveProperty('strict-transport-security');
    }
  });

  it('nothing under /api is kept, whoever asks', async () => {
    const { app, setup } = fakeApp({}, { webApp });
    onTestFinished(() => app.close());
    await app.ready();
    const ann = 'ann@example.org';
    await setup.addAccount(ann);
    const browser = new FakeBrowser(app);
    const signedIn = await browser.signIn(ann, setup.password);
    expect([signedIn.statusCode, signedIn.headers['cache-control']]).toEqual([200, 'no-store']);
    const strangers = Object.values(ROUTES) as readonly Route[];
    for (const { method, url } of strangers) {
      const { headers } = await app.inject({ method, url });
      expect(headers['cache-control'], `${method} ${url}`).toBe('no-store');
    }
    expect((await browser.ask('GET', SESSION_ADDRESS)).headers['cache-control']).toBe('no-store');
  });
});

describe('[isolation-rule-2] what is open to anybody', () => {
  it('is this, the page and its files, and nothing else', async () => {
    const { app } = fakeApp({}, { webApp });
    onTestFinished(() => app.close());
    await app.ready();
    const open = app.declaredRoutes.filter(({ access }) => access === 'public');
    expect(open.map(({ method, url }) => `${method} ${url}`).sort()).toEqual(
      [
        'GET /healthz',
        'HEAD /healthz',
        `GET ${DOOR_ADDRESS}`,
        `HEAD ${DOOR_ADDRESS}`,
        `POST ${SESSION_ADDRESS}`,
        `POST ${FIRST_ADMIN_ADDRESS}`,
        `POST ${SERVICE_LOGIN_ADDRESS}`,
        `GET ${SERVICE_RETURN_ADDRESS}`,
        `GET ${ROUTES.whoWaits.url}`,
        `HEAD ${ROUTES.whoWaits.url}`,
        `POST ${ROUTES.connectAndSignIn.url}`,
        // Whoever has a link, and is not signed in.
        `POST ${ROUTES.lookAtLink.url}`,
        `POST ${ROUTES.acceptInvitation.url}`,
        `POST ${ROUTES.usePasswordLink.url}`,
      ].sort(),
    );
    // What no route has: the page or a file for a GET, and otherwise nothing.
    for (const url of ['/', '/people', '/made-up.js', '/assets/made-up.js']) {
      expect((await app.inject(url)).body).toBe('made-up');
      const sent = await app.inject({ method: 'POST', url, headers: { origin } });
      expect([sent.statusCode, sent.json()]).toEqual([
        404,
        { statusCode: 404, error: 'Not Found', message: 'Not found' },
      ]);
    }
  });
});
