import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import type { WebApp } from '../web/read-web-app.js';

const usual = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; " +
    "connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};

const page = { content: Buffer.from('made-up'), type: 'text/html', etag: '"x"', isForever: false };
const webApp: WebApp = { page, files: new Map([['/made-up.js', page]]) };

function appAt(baseUrl: string): FastifyInstance {
  const config = loadConfig({
    BASE_URL: baseUrl,
    DATA_ROOT: '/made-up-folder',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-31T01:02:03Z')),
      logger: new RecordingLogger(),
      ids: new SequentialIdGenerator(),
      jobRepository: new FakeJobRepository(),
      accessRepository: new FakeAccessRepository(),
      webApp,
    }),
  );
  onTestFinished(() => app.close());
  const open = { config: { access: 'public' } } as const;
  app.get('/fails', open, () => Promise.reject(new Error('made-up')));
  app.get('/private', { config: { access: 'signed-in' } }, () => 'made-up');
  // The error reply fails too, so the last resort answers.
  app.get('/fails-twice', open, () => Promise.reject(new Error('made-up')));
  app.addHook('onSend', async (request) => {
    if (request.url === '/fails-twice') await Promise.reject(new Error('made-up'));
  });
  return app;
}

const answers = [
  ['the page', '/', 200],
  ['the address of a screen', '/people', 200],
  ['a file', '/made-up.js', 200],
  ['a route', '/healthz', 200],
  ['a refusal of the access check', '/private', 401],
  ['an address of the API that is none', '/api/made-up', 404],
  ['an address that cannot be read', '/%zz', 400],
  ['a route that fails', '/fails', 500],
  ['an error reply that fails too', '/fails-twice', 500],
] as const;

describe('[transport] every answer has the headers that protect a page', () => {
  it.each(answers)('%s', async (_what, url, statusCode) => {
    const response = await appAt('http://localhost:3000').inject(url);
    expect(response.statusCode).toBe(statusCode);
    expect(response.headers).toMatchObject(usual);
  });

  // It would count for every service under the same host name, so it is left to the reverse proxy.
  it.each(answers)('never tells the browser to insist on https: %s', async (_what, url) => {
    for (const baseUrl of ['http://localhost:3000', 'https://unlisted.example.org']) {
      const { headers } = await appAt(baseUrl).inject(url);
      expect(headers).toMatchObject(usual);
      expect(headers).not.toHaveProperty('strict-transport-security');
    }
  });

  it('also when the browser has the file already', async () => {
    const headers = { 'if-none-match': '"x"' };
    const response = await appAt('http://localhost:3000').inject({ url: '/', headers });
    expect(response.statusCode).toBe(304);
    expect(response.headers).toMatchObject(usual);
  });
});
