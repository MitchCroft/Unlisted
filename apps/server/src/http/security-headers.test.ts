import { DOOR_ADDRESS, SESSION_ADDRESS } from '@unlisted/core';
import type { InjectOptions } from 'fastify';
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeApp, origin } from '../test-support.js';

const usual = {
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; " +
    "connect-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; " +
    "frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'same-origin',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'cache-control': 'no-store',
};

describe('[security-headers] every answer', () => {
  const answers: readonly (readonly [string, InjectOptions, number])[] = [
    ['of a route', { url: DOOR_ADDRESS }, 200],
    ['of the access check', { url: SESSION_ADDRESS }, 401],
    ['to a forged request', { url: SESSION_ADDRESS, method: 'DELETE' }, 403],
    ['at an address that is none', { url: '/nowhere' }, 404],
    ['at an address that cannot be read', { url: '/%zz' }, 400],
    [
      'to input that is wrong',
      { url: SESSION_ADDRESS, method: 'POST', headers: { origin }, payload: {} },
      400,
    ],
    ['of a route that fails', { url: '/fails' }, 500],
    ['of a route that breaks', { url: '/throws' }, 500],
  ];

  it.each(answers)('has them: %s', async (_what, request, statusCode) => {
    const { app } = fakeApp();
    onTestFinished(() => app.close());
    const open = { config: { access: 'public' } } as const;
    app.get('/fails', open, () => Promise.reject(new Error('made-up')));
    app.get('/throws', open, () => {
      throw new Error('made-up');
    });
    const response = await app.inject(request);
    expect(response.statusCode).toBe(statusCode);
    expect(response.headers).toMatchObject(usual);
    expect(response.headers).not.toHaveProperty('strict-transport-security');
  });

  it('asks for https only when BASE_URL has it, and only for the name of the app', async () => {
    const { app } = fakeApp({ BASE_URL: 'https://unlisted.example.org' });
    onTestFinished(() => app.close());
    const { headers } = await app.inject(DOOR_ADDRESS);
    expect(headers).toMatchObject({ ...usual, 'strict-transport-security': 'max-age=31536000' });
  });

  it('can say of a file that never changes that it may be kept', async () => {
    const { app } = fakeApp();
    onTestFinished(() => app.close());
    app.get('/file', { config: { access: 'public' } }, (_request, reply) =>
      reply.header('cache-control', 'public, max-age=60').send('x'),
    );
    expect((await app.inject('/file')).headers).toMatchObject({
      ...usual,
      'cache-control': 'public, max-age=60',
    });
  });
});
