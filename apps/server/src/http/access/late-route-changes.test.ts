import { describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance, type HTTPMethods, type RouteOptions } from 'fastify';
import { asAccountId, asPersonId, type Actor } from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeJobRepository,
  FakeTimers,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { buildApp } from '../../app.js';
import { compose } from '../../compose.js';
import { loadConfig } from '../../config.js';
import { installAccessGate } from './access-gate.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };
const stranger: Actor = { accountId: asAccountId('stranger'), role: 'user' };

const open = { config: { access: 'public' } } as const;
const text = { type: 'string' };
const object = (properties: object) => ({
  type: 'object',
  additionalProperties: false,
  properties,
});

/** The real app. A request says who is asking with a plain `x-test-account` header. */
function setup() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const container = compose(config, {
    clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
    logger: new RecordingLogger(),
    ids: new SequentialIdGenerator(),
    timers: new FakeTimers(),
    jobRepository: new FakeJobRepository(),
    accessRepository: new FakeAccessRepository().addPerson(asPersonId(PERSON), owner.accountId),
    actorSource: {
      actorFor: ({ headers }) =>
        Promise.resolve(
          [owner, stranger].find((actor) => actor.accountId === headers['x-test-account']),
        ),
    },
  });
  const app = buildApp(container);
  return { app, container, handler: vi.fn((_request: { body: unknown; query: unknown }) => 'x') };
}

const as = (actor: Actor) => ({ 'x-test-account': actor.accountId });

async function startError(app: FastifyInstance): Promise<string> {
  try {
    await app.ready();
  } catch (error) {
    return error instanceof Error ? error.message : 'not an Error';
  }
  return 'started';
}

const listed = (app: FastifyInstance) =>
  app.declaredRoutes
    .filter((route) => route.url !== '/healthz')
    .map((route) => `${route.method} ${route.url} ${JSON.stringify(route.access)}`)
    .sort();

type Kept = RouteOptions & { schema: Record<string, unknown> };

describe('[isolation-rule-1] a route whose input check changed after it was added stops the start', () => {
  const schema = () => ({
    body: object({
      name: { type: 'string', maxLength: 5 },
      to: object({ kind: { enum: ['a', 'b'] } }),
    }),
    querystring: object({ page: text }),
  });
  const accepting = () => () => true;

  it.each<[string, (route: Kept) => void, string]>([
    [
      'by getting another schema',
      (route) => {
        route.schema = schema();
      },
      'schema',
    ],
    [
      'by losing its schema',
      (route) => {
        Reflect.deleteProperty(route, 'schema');
      },
      'schema',
    ],
    [
      'by losing the schema of one part',
      (route) => {
        delete route.schema.querystring;
      },
      'schema',
    ],
    [
      'by getting a schema for another part',
      (route) => {
        route.schema.params = object({});
      },
      'schema',
    ],
    [
      'by getting one more field',
      (route) => {
        Object.assign(schemaPart(route, 'body').properties, { path: text });
      },
      'schema',
    ],
    [
      'deep inside its schema',
      (route) => {
        const { to } = schemaPart(route, 'body').properties as { to: ReturnType<typeof object> };
        (to.properties as { kind: { enum: string[] } }).kind.enum.push('c');
      },
      'schema',
    ],
    [
      'by losing the last keyword of a field',
      (route) => {
        const { name } = schemaPart(route, 'body').properties as { name: object };
        Reflect.deleteProperty(name, 'maxLength');
      },
      'schema',
    ],
    [
      'by getting another keyword with the same value',
      (route) => {
        const { name } = schemaPart(route, 'body').properties as { name: object };
        Reflect.deleteProperty(name, 'maxLength');
        Object.assign(name, { minLength: 5 });
      },
      'schema',
    ],
    [
      'by getting a validator of its own',
      (route) => {
        route.validatorCompiler = accepting;
      },
      'validator',
    ],
    [
      'by getting attachValidation',
      (route) => {
        route.attachValidation = true;
      },
      'attachValidation',
    ],
  ])('%s', async (_name, change, what) => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      const kept: RouteOptions[] = [];
      plugin.addHook('onRoute', (route) => {
        kept.push(route);
      });
      plugin.post('/thing', { ...open, schema: schema() }, handler);
      kept.forEach((route) => {
        change(route as Kept);
      });
      done();
    });
    const message = await startError(app);
    expect(message).toMatch(new RegExp(`POST /thing .*${what}.* changed after`));
  });

  // Fastify validates with the open schema, whatever the route object says later.
  it('even if the change hides that the route was open', async () => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      const kept: RouteOptions[] = [];
      plugin.addHook('onRoute', (route) => {
        kept.push(route);
      });
      plugin.post('/thing', { ...open, schema: { body: { type: 'object' } } }, handler);
      for (const route of kept) route.schema = { body: object({}) };
      done();
    });
    expect(await startError(app)).toContain('POST /thing accepts fields it does not declare');
  });

  it('but a hook may still set any of it while the route is being added', async () => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', (route) => {
        route.schema = schema();
      });
      plugin.post('/thing', open, handler);
      done();
    });
    expect(await startError(app)).toBe('started');
    const send = (payload: object) => app.inject({ method: 'POST', url: '/thing', payload });
    expect((await send({ name: 'a' })).statusCode).toBe(200);
    expect((await send({ path: 'x' })).statusCode).toBe(400);
  });

  it.each([undefined, null, 0, 'yes'])(
    'and a hook that sets attachValidation to %j stops it too, as Fastify runs the handler then',
    async (value) => {
      const { app, handler } = setup();
      app.register((plugin, _options, done) => {
        plugin.addHook('onRoute', (route) => {
          Object.assign(route, { attachValidation: value });
        });
        plugin.post('/thing', { ...open, schema: schema() }, handler);
        done();
      });
      expect(await startError(app)).toContain('POST /thing sets attachValidation');
    },
  );

  it('but not what Fastify itself adds, also when routes share a schema', async () => {
    const { app, handler } = setup();
    // The short name is one that Fastify knows and its types do not.
    const shared: object = { query: object({ page: text }) };
    app.get('/first', { ...open, schema: shared }, handler);
    app.get('/second', { ...open, schema: shared }, handler);
    expect(await startError(app)).toBe('started');
    for (const url of ['/first', '/second']) {
      expect((await app.inject(`${url}?page=1`)).statusCode).toBe(200);
      expect((await app.inject(`${url}?path=x`)).statusCode).toBe(400);
    }
  });

  it('but not a schema that refers to itself', async () => {
    const { app, handler } = setup();
    const loop = object({ next: { $ref: '#' } });
    // Not a keyword that the validator follows, only an object that leads back to itself.
    Object.assign(loop, { default: loop });
    const validatorCompiler = () => () => false;
    app.post('/thing', { ...open, schema: { body: loop }, validatorCompiler }, handler);
    expect(await startError(app)).toBe('started');
  });
});

function schemaPart(route: Kept, part: string) {
  return route.schema[part] as ReturnType<typeof object>;
}

describe('[isolation-rule-1] a running route keeps the input check it was added with', () => {
  /** Lets a handler change the schema that all requests to its route share. */
  const changing =
    (change: (schema: Record<string, unknown>) => void) =>
    (request: { routeOptions: { schema?: object } }) => {
      try {
        change((request.routeOptions.schema ?? {}) as Record<string, unknown>);
      } catch {
        // A schema that refuses the change is fine too.
      }
      return 'x';
    };

  it.each([
    ['body', '', { path: 'x' }],
    ['querystring', '?path=x', undefined],
  ])('when a handler adds a %s to its schema', async (part, query, payload) => {
    const { app } = setup();
    const handler = vi.fn(
      changing((schema) => {
        schema[part] = object({ path: text });
      }),
    );
    app.post('/thing', { ...open, schema: {} }, handler);
    expect((await app.inject({ method: 'POST', url: '/thing' })).statusCode).toBe(200);
    const response = await app.inject({
      method: 'POST',
      url: `/thing${query}`,
      ...(payload && { payload }),
    });
    expect(response.statusCode).toBe(400);
    expect(handler).toHaveBeenCalledOnce();
  });

  // Fastify builds its input checks before any onReady hook runs, which it does not promise. If an
  // update builds them later, changes after the gate's start-up check count, and this test fails.
  it.each<[string, Partial<RouteOptions>]>([
    ['another validator', { validatorCompiler: () => () => true }],
    ['attachValidation', { attachValidation: true }],
  ])('when an onReady hook gives it %s after the start-up check', async (_name, change) => {
    const { app, handler } = setup();
    app.addHook('onRoute', (route) => {
      app.addHook('onReady', (done) => {
        Object.assign(route, change);
        done();
      });
    });
    app.post('/thing', { ...open, schema: { body: object({ name: text }) } }, handler);
    expect(await startError(app)).toBe('started');
    const response = await app.inject({ method: 'POST', url: '/thing', payload: { path: 'x' } });
    expect(response.statusCode).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('when a handler adds a known field on a route that ignores unknown ones', async () => {
    const { app } = setup();
    const seen: unknown[] = [];
    app.get(
      '/thing',
      {
        config: { access: 'public', unknownQuery: 'ignore' },
        schema: { querystring: object({ code: text }) },
      },
      (request) => {
        seen.push({ ...(request.query as object) });
        return changing((schema) => {
          Object.assign(schema, { querystring: object({ code: text, path: text }) });
        })(request);
      },
    );
    for (let time = 0; time < 2; time += 1) {
      expect((await app.inject('/thing?code=a&path=x')).statusCode).toBe(200);
    }
    expect(seen).toEqual([{ code: 'a' }, { code: 'a' }]);
  });

  // Fastify's validator looks names up in the schema object itself once there are more than eight.
  it.each([1, 9])('when a handler adds a field to a list of %i', async (count) => {
    const { app } = setup();
    const names = Array.from({ length: count }, (_, index) => [`field${String(index)}`, text]);
    const handler = vi.fn(
      changing((schema) => {
        const { properties } = schema['body'] as { properties: object };
        Object.assign(properties, { path: text });
      }),
    );
    app.post(
      '/thing',
      { ...open, schema: { body: object(Object.fromEntries(names) as object) } },
      handler,
    );
    const send = (payload: object) => app.inject({ method: 'POST', url: '/thing', payload });
    expect((await send({ field0: 'a' })).statusCode).toBe(200);
    expect((await send({ path: 'x' })).statusCode).toBe(400);
    expect((await send({ field0: 'a' })).statusCode).toBe(200);
    expect(handler).toHaveBeenCalledTimes(2);
  });
});

describe('[isolation-rule-1] the setting for unknown query fields is the one the route was added with', () => {
  const ignoring = { access: 'public', unknownQuery: 'ignore' } as const;

  it.each<[string, object, object, string]>([
    ['the check', ignoring, { access: 'public' }, 'GET /thing ignores unknown query fields'],
    ['the check, when it was fine', open.config, { ...ignoring, unknownQuery: 'x' }, 'started'],
  ])('in %s', async (_name, first, later, expected) => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      const kept: RouteOptions[] = [];
      plugin.addHook('onRoute', (route) => {
        kept.push(route);
      });
      const either = { anyOf: [object({ code: text })] };
      plugin.get('/thing', { config: first, schema: { querystring: either } }, handler);
      for (const route of kept) route.config = later;
      done();
    });
    expect(await startError(app)).toContain(expected);
  });

  it('in the route list', async () => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      const kept: RouteOptions[] = [];
      plugin.addHook('onRoute', (route) => {
        kept.push(route);
      });
      plugin.get('/thing', { config: ignoring }, handler);
      for (const route of kept) route.config = { access: 'public' };
      done();
    });
    await app.ready();
    const found = app.declaredRoutes.filter((route) => route.ignoresUnknownQuery);
    expect(found.map((route) => `${route.method} ${route.url}`).sort()).toEqual([
      'GET /thing',
      'HEAD /thing',
    ]);
  });
});

describe('[isolation-rule-2] the address and methods are the ones that are served', () => {
  const signedIn = { config: { access: 'signed-in' } } as const;

  it('so a hook that moves an open route to a person address stops the start', async () => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', (route) => {
        route.url = '/people/:personId/raw';
      });
      plugin.get('/a', signedIn, handler);
      done();
    });
    const message = await startError(app);
    expect(message).toContain('GET /people/:personId/raw takes a personId');
    expect(message).toContain('HEAD /people/:personId/raw takes a personId');
  });

  it('so the route list shows what a hook changed them to', async () => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', (route) => {
        route.url = '/moved';
        route.method = ['PUT', 'PATCH'];
      });
      plugin.post('/a', signedIn, handler);
      done();
    });
    expect(await startError(app)).toBe('started');
    expect(listed(app)).toEqual(['PATCH /moved "signed-in"', 'PUT /moved "signed-in"']);
    const response = await app.inject({ method: 'PUT', url: '/moved', headers: as(stranger) });
    expect(response.statusCode).toBe(200);
  });

  it('and the address with a final slash, which such a hook does not move, is checked too', async () => {
    const { app, handler } = setup();
    app.register(
      (plugin, _options, done) => {
        plugin.addHook('onRoute', (route) => {
          route.url = '/moved';
        });
        plugin.post('/', signedIn, handler);
        done();
      },
      { prefix: '/people/:personId' },
    );
    expect(await startError(app)).toContain('POST /people/:personId/ takes a personId');
  });

  it.each(['ignoreTrailingSlash', 'ignoreDuplicateSlashes'])(
    'and a route that nothing changed starts with %s, where the router takes both as one',
    async (option) => {
      const { container, handler } = setup();
      const app = Fastify({ routerOptions: { [option]: true } });
      installAccessGate(app, container);
      app.register(
        (plugin, _options, done) => {
          plugin.post('/', signedIn, handler);
          done();
        },
        { prefix: option === 'ignoreTrailingSlash' ? '/thing' : '/thing/' },
      );
      expect(await startError(app)).toBe('started');
    },
  );

  it('and that address is still found if the constraints of the route change later', async () => {
    const { app, handler } = setup();
    app.register(
      (plugin, _options, done) => {
        const kept: RouteOptions[] = [];
        plugin.addHook('onRoute', (route) => {
          kept.push(route);
        });
        plugin.post('/', { ...signedIn, constraints: { version: '1.0.0' } }, handler);
        for (const route of kept) route.constraints = { version: '2.0.0' };
        done();
      },
      { prefix: '/versioned' },
    );
    await app.ready();
    expect(listed(app)).toEqual(['POST /versioned "signed-in"', 'POST /versioned/ "signed-in"']);
  });

  it.each<[string, Partial<RouteOptions>]>([
    ['address', { url: '/people/:personId/raw' }],
    ['methods', { method: 'PUT' }],
  ])('and a hook that hides behind the gate to change its %s stops the start', async (what, to) => {
    const { app, handler } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', () => {
        plugin.addHook('onRoute', (route) => {
          Object.assign(route, to);
        });
      });
      plugin.post('/a', signedIn, handler);
      done();
    });
    expect(await startError(app)).toMatch(new RegExp(`POST /a .*${what}.* changed after`));
  });
});

describe('[isolation-rule-2] a route that Fastify refused, with the error swallowed', () => {
  const personRoute = { config: { access: { person: 'view' } } } as const;
  const swallow = (add: () => unknown) => {
    try {
      add();
    } catch {
      return 'refused';
    }
    return 'added';
  };

  it('is not in the route list', async () => {
    const { app, handler } = setup();
    app.post('/thing', { config: { access: 'admin' } }, handler);
    expect(swallow(() => app.post('/thing', open, handler))).toBe('refused');
    expect(await startError(app)).toBe('started');
    expect(listed(app)).toEqual(['POST /thing "admin"']);
    expect((await app.inject({ method: 'POST', url: '/thing' })).statusCode).toBe(401);
  });

  // Fastify had added the first method by the time it refused the second, but none of its hooks.
  it.each<[string, HTTPMethods[], string]>([
    ['one method was taken', ['PUT', 'POST'], '/people/:personId/thing'],
    ['a method was given twice', ['PUT', 'PUT'], '/people/:personId/thing'],
    ['the address without its optional part was taken', ['PUT'], '/people/:personId/thing/:part?'],
  ])('is not served without a check when %s', async (_name, method, url) => {
    const { app, handler } = setup();
    app.post('/people/:personId/thing', personRoute, handler);
    if (url.endsWith('?')) app.put('/people/:personId/thing', personRoute, () => 'other');
    expect(swallow(() => app.route({ method, url, ...personRoute, handler }))).toBe('refused');
    await startError(app);
    for (const address of [`/people/${PERSON}/thing`, `/people/${PERSON}/thing/x`]) {
      for (const headers of [{}, as(stranger)]) {
        const response = await app.inject({ method: 'PUT', url: address, headers });
        expect(response.statusCode).toBeGreaterThanOrEqual(400);
      }
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('is not served without a check at the address with a final slash', async () => {
    const { app, handler } = setup();
    app.register(
      (plugin, _options, done) => {
        plugin.post('/', { ...personRoute, prefixTrailingSlash: 'slash' }, handler);
        const both: RouteOptions = {
          method: ['PUT', 'POST'],
          url: '/',
          ...personRoute,
          handler,
        };
        expect(swallow(() => plugin.route(both))).toBe('refused');
        done();
      },
      { prefix: '/people/:personId' },
    );
    await startError(app);
    const response = await app.inject({ method: 'PUT', url: `/people/${PERSON}/` });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(handler).not.toHaveBeenCalled();
  });
});
