import { describe, expect, it } from 'vitest';
import {
  ROUTES,
  asAccountId,
  asPersonId,
  checkShape,
  type Actor,
  type Route,
} from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };

/** The real app with every shared route, as a feature adds one. Each answers with what it was given. */
async function started() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const accessRepository = new FakeAccessRepository().addPerson(
    asPersonId(PERSON),
    owner.accountId,
  );
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
      logger: new RecordingLogger(),
      ids: new SequentialIdGenerator(),
      timers: new FakeTimers(),
      jobRepository: new FakeJobRepository(),
      accessRepository,
      actorSource: { actorFor: () => Promise.resolve(owner) },
    }),
  );
  const routes: readonly Route[] = Object.values(ROUTES);
  for (const { method, url, access, body, query } of routes) {
    app.route({
      method,
      url,
      config: { access },
      schema: {
        ...(body === undefined ? {} : { body: body.schema }),
        ...(query === undefined ? {} : { querystring: query.schema }),
      },
      handler: (request) => ({ given: request.body ?? null }),
    });
  }
  await app.ready();
  return app;
}

describe('[http-messages] the shared routes on the real server', () => {
  it('[isolation-rule-2] all pass the start-up check of routes', async () => {
    const app = await started();
    expect(app.declaredRoutes.length).toBeGreaterThan(Object.keys(ROUTES).length);
    await app.close();
  });

  it.each([
    ['what fits', { displayName: 'Zoe' }, 200],
    ['one more field', { displayName: 'Zoe', more: 1 }, 400],
    ['a text too long', { displayName: 'x'.repeat(1001) }, 400],
    ['a wrong kind', { displayName: { first: 'Zoe' } }, 400],
  ])('take or refuse %s as the check does', async (_, payload, statusCode) => {
    const app = await started();
    const url = `/api/people/${PERSON}/choices`;
    const response = await app.inject({ method: 'PUT', url, payload });
    expect(response.statusCode).toBe(statusCode);
    expect(checkShape(ROUTES.saveChoices.body, payload).ok).toBe(statusCode === 200);
    await app.close();
  });
});
