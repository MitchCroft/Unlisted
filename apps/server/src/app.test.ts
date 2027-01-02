import { describe, expect, it } from 'vitest';
import { FakeClock } from '@unlisted/testing';
import { buildApp } from './app.js';
import { compose } from './compose.js';
import { loadConfig } from './config.js';
import { fakeAdapters } from './test-support.js';

function testContainer() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  return compose(config, {
    ...fakeAdapters(),
    clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
  });
}

describe('[deployment-health] GET /healthz', () => {
  it('answers ok and uses the injected clock', async () => {
    const app = buildApp(testContainer());
    const response = await app.inject({ method: 'GET', url: '/healthz' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok', time: '2026-12-29T01:02:03.000Z' });
  });
});

describe('[endpoint-coverage] routes open to anyone', () => {
  // Written out on purpose: a new public route must be a visible change in review.
  it('are exactly these', async () => {
    const app = buildApp(testContainer());
    await app.ready();
    const open = app.declaredRoutes.filter((route) => route.access === 'public');
    expect(open.map((route) => `${route.method} ${route.url}`).sort()).toEqual([
      'GET /api/door',
      'GET /api/oidc/callback',
      'GET /api/oidc/waiting',
      'GET /healthz',
      'HEAD /api/door',
      'HEAD /api/oidc/waiting',
      'HEAD /healthz',
      'POST /api/first-admin',
      'POST /api/links/invitation',
      'POST /api/links/look',
      'POST /api/links/password',
      'POST /api/oidc/connect',
      'POST /api/oidc/login',
      'POST /api/session',
    ]);
  });
});
