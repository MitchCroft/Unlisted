import {
  ROUTES,
  asAccountId,
  asPersonId,
  checkShape,
  type Actor,
  type Route,
} from '@unlisted/core';
import { FakePersonRepository } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { as, fakeAdapters, fakeApp, signedInAs } from '../test-support.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };

/** The real app with every shared route. Those that no feature has added yet answer with what they were given. */
async function started() {
  const people = new FakePersonRepository().addWithoutProfile(asPersonId(PERSON), owner.accountId);
  const app = buildApp(
    compose(fakeApp().container.config, {
      ...fakeAdapters(),
      people,
      accessRepository: people,
      actorSource: signedInAs(owner),
    }),
  );
  const routes: readonly Route[] = Object.values(ROUTES);
  for (const { method, url, access, body, query } of routes) {
    if (app.hasRoute({ method, url })) continue;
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
    // Also those that a feature has added by itself: anybody else who may call one is a mistake.
    const declared = app.declaredRoutes.map(({ method, url, access }) => ({ method, url, access }));
    for (const { method, url, access } of Object.values(ROUTES) as readonly Route[]) {
      expect(declared).toContainEqual({ method, url, access });
    }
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
    const response = await app.inject({ method: 'PUT', url, payload, headers: as(owner) });
    expect(response.statusCode).toBe(statusCode);
    expect(checkShape(ROUTES.saveChoices.body, payload).ok).toBe(statusCode === 200);
    await app.close();
  });
});
