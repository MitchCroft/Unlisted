import { describe, expect, it, vi } from 'vitest';
import type { FastifyContextConfig, FastifyInstance, FastifyRequest } from 'fastify';
import { AccessService, ProblemError, asAccountId, asPersonId, type Actor } from '@unlisted/core';
import { FakeAccessRepository, RecordingLogger } from '@unlisted/testing';
import { buildApp } from '../../app.js';
import { compose } from '../../compose.js';
import { loadConfig } from '../../config.js';
import { as, fakeAdapters, origin, signedInByHeader } from '../../test-support.js';

const PERSON = '3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b';
const MISSING = '00000000-0000-4000-8000-000000000000';

const owner: Actor = { accountId: asAccountId('owner'), role: 'user' };
const stranger: Actor = { accountId: asAccountId('stranger'), role: 'user' };
const viewer: Actor = { accountId: asAccountId('viewer'), role: 'user' };
const manager: Actor = { accountId: asAccountId('manager'), role: 'user' };
const admin: Actor = { accountId: asAccountId('admin'), role: 'admin' };
const accounts = [owner, stranger, viewer, manager, admin];

/** The real app. A request says who is asking with a plain `x-test-account` header. */
function setup() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const logger = new RecordingLogger();
  const repository = new FakeAccessRepository()
    .addPerson(asPersonId(PERSON), owner.accountId)
    .grant(asPersonId(PERSON), viewer.accountId, 'view')
    .grant(asPersonId(PERSON), manager.accountId, 'manage');
  const adapters = { ...fakeAdapters(), logger, accessRepository: repository };
  const app = buildApp(compose(config, { ...adapters, actorSource: signedInByHeader(accounts) }));
  return { app, logger, repository, config, adapters };
}

async function startError(app: FastifyInstance): Promise<string> {
  try {
    await app.ready();
  } catch (error) {
    return error instanceof Error ? error.message : 'not an Error';
  }
  return 'started';
}

describe('[isolation-rule-2] a route must declare who may use it', () => {
  it('refuses to start and names every undeclared route', async () => {
    const { app } = setup();
    app.get('/first', () => 'x');
    app.post('/second', () => 'x');
    const message = await startError(app);
    expect(message).toContain('GET /first');
    expect(message).toContain('POST /second');
  });

  it('names the HEAD route that Fastify adds by itself', async () => {
    const { app } = setup();
    app.get('/first', () => 'x');
    expect(await startError(app)).toContain('HEAD /first');
  });

  it('refuses an undeclared route added by a plug-in, with its full address', async () => {
    const { app } = setup();
    app.register(
      (plugin, _options, done) => {
        plugin.get('/inside', () => 'x');
        done();
      },
      { prefix: '/plugin' },
    );
    expect(await startError(app)).toContain('GET /plugin/inside');
  });

  it('lets a plug-in scope declare the routes of third-party code', async () => {
    const { app } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', (route) => {
        route.config = { ...route.config, access: 'public' };
      });
      plugin.get('/third-party', () => 'x');
      done();
    });
    expect(await startError(app)).toBe('started');
    expect((await app.inject('/third-party')).statusCode).toBe(200);
  });

  it.each(['everyone', { person: 'delete' }, {}, null])(
    'refuses the unknown declaration %j',
    async (access) => {
      const { app } = setup();
      app.get('/odd', { config: { access: access as never } }, () => 'x');
      expect(await startError(app)).toContain('GET /odd');
    },
  );

  it('refuses a person route without a personId parameter', async () => {
    const { app } = setup();
    app.get('/people/:id', { config: { access: { person: 'view' } } }, () => 'x');
    const message = await startError(app);
    expect(message).toContain('GET /people/:id');
    expect(message).toContain('personId');
  });

  it.each(['public', 'own-session', 'signed-in', 'admin'] as const)(
    'refuses a personId parameter on a %s route, where nothing would check it',
    async (access) => {
      const { app } = setup();
      app.get('/people/:personId', { config: { access } }, () => 'x');
      expect(await startError(app)).toContain('GET /people/:personId');
    },
  );
});

describe('[isolation-rule-2] the handler runs only when the check says yes', () => {
  function withRoutes() {
    const context = setup();
    const handler = vi.fn(() => ({ ok: true }));
    const { app } = context;
    app.get('/people/:personId/thing', { config: { access: { person: 'view' } } }, handler);
    app.post('/people/:personId/thing', { config: { access: { person: 'manage' } } }, handler);
    app.get('/mine', { config: { access: 'signed-in' } }, handler);
    app.get('/admin', { config: { access: 'admin' } }, handler);
    return { ...context, handler };
  }

  const refused = [
    ['nobody signed in', 'GET', `/people/${PERSON}/thing`, undefined, 401],
    ['no such person', 'GET', `/people/${MISSING}/thing`, owner, 404],
    ['no access', 'GET', `/people/${PERSON}/thing`, stranger, 404],
    ['an admin who is not the owner', 'GET', `/people/${PERSON}/thing`, admin, 404],
    ['view where manage is needed', 'POST', `/people/${PERSON}/thing`, viewer, 403],
    ['no access, asked with HEAD', 'HEAD', `/people/${PERSON}/thing`, stranger, 404],
    ['nobody on a signed-in route', 'GET', '/mine', undefined, 401],
    ['nobody on an admin route', 'GET', '/admin', undefined, 401],
    ['a user on an admin route', 'GET', '/admin', owner, 403],
  ] as const;

  it.each(refused)('refuses %s', async (_name, method, url, actor, status) => {
    const { app, handler } = withRoutes();
    const response = await app.inject({ method, url, headers: actor ? as(actor) : {} });
    expect(response.statusCode).toBe(status);
    expect(handler).not.toHaveBeenCalled();
  });

  const allowed = [
    ['the owner to view', 'GET', `/people/${PERSON}/thing`, owner],
    ['the owner to manage', 'POST', `/people/${PERSON}/thing`, owner],
    ['a view delegate to view', 'GET', `/people/${PERSON}/thing`, viewer],
    ['a manage delegate to manage', 'POST', `/people/${PERSON}/thing`, manager],
    ['any account on a signed-in route', 'GET', '/mine', stranger],
    ['an admin on an admin route', 'GET', '/admin', admin],
  ] as const;

  it.each(allowed)('allows %s', async (_name, method, url, actor) => {
    const { app, handler } = withRoutes();
    const response = await app.inject({ method, url, headers: as(actor) });
    expect(response.statusCode).toBe(200);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("answers the same for someone else's person and for one that does not exist", async () => {
    const { app } = withRoutes();
    const ask = (id: string) =>
      app.inject({ url: `/people/${id}/thing`, headers: as(stranger) }).then((r) => r.body);
    const body = await ask(PERSON);
    expect(body).not.toBe('');
    expect(await ask(MISSING)).toBe(body);
    expect(await ask('not-a-uuid')).toBe(body);
  });

  it('refuses before it reads the request body', async () => {
    const { app } = withRoutes();
    const response = await app.inject({
      method: 'POST',
      url: `/people/${PERSON}/thing`,
      headers: { origin, 'content-type': 'application/json' },
      payload: '{ not json',
    });
    expect(response.statusCode).toBe(401);
  });

  it('tells the handler who is asking', async () => {
    const { app } = setup();
    app.get('/who', { config: { access: 'signed-in' } }, (request) => request.actor);
    const response = await app.inject({ url: '/who', headers: as(viewer) });
    expect(response.json()).toEqual(viewer);
  });

  it('tells nobody who has the session to a route that only ends it', async () => {
    const { config, adapters } = setup();
    const actorFor = vi.fn(() => Promise.resolve({ ...owner, pageToken: 'made-up' }));
    const app = buildApp(compose(config, { ...adapters, actorSource: { actorFor } }));
    const answer = (request: FastifyRequest) => ({ actor: request.actor });
    app.get('/end', { config: { access: 'own-session' } }, answer);
    app.get('/mine', { config: { access: 'signed-in' } }, answer);
    expect((await app.inject('/end')).json()).toEqual({ actor: null });
    expect(actorFor).toHaveBeenLastCalledWith(expect.anything(), { asItIs: true });
    expect((await app.inject('/mine')).json()).toEqual({ actor: owner });
    expect(actorFor).toHaveBeenLastCalledWith(expect.anything(), { asItIs: false });
  });

  it('knows nobody without a session, whatever else a request says', async () => {
    const { config, adapters } = setup();
    const app = buildApp(compose(config, adapters));
    app.get('/mine', { config: { access: 'signed-in' } }, () => 'x');
    const response = await app.inject({ url: '/mine', headers: as(owner) });
    expect(response.statusCode).toBe(401);
  });

  it('still answers "not found" for an address that is no route', async () => {
    const { app } = setup();
    expect((await app.inject('/nowhere')).statusCode).toBe(404);
  });
});

describe('[isolation-rule-2] an error inside the check refuses the request', () => {
  it('when the access lookup fails, without repeating the error to the caller or the log', async () => {
    const { app, logger, repository } = setup();
    const handler = vi.fn(() => 'x');
    app.get('/people/:personId', { config: { access: { person: 'view' } } }, handler);
    repository.findOwner = () => Promise.reject(new Error('stored value'));
    const response = await app.inject({ url: `/people/${PERSON}`, headers: as(owner) });
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('stored value');
    expect(handler).not.toHaveBeenCalled();
    expect(logger.entries.map((entry) => entry.level)).toEqual(['error']);
    expect(logger.contains('stored value')).toBe(false);
    expect(logger.contains(PERSON)).toBe(false);
  });

  it('when finding out who is asking fails', async () => {
    const { config, adapters } = setup();
    const app = buildApp(
      compose(config, {
        ...adapters,
        actorSource: { actorFor: () => Promise.reject(new Error('stored value')) },
      }),
    );
    const handler = vi.fn(() => 'x');
    app.get('/mine', { config: { access: 'signed-in' } }, handler);
    const response = await app.inject('/mine');
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('stored value');
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('[isolation-rule-2] a failed check is logged without what was thrown', () => {
  /** Stands for a stored value. */
  const MARKER = 'made-up-private-value';

  const checkFailed = {
    statusCode: 500,
    error: 'Internal Server Error',
    message: 'Something went wrong',
    problemCode: 'APP-01',
  };

  class MadeUpLookupError extends Error {}

  /** Asks for a person whose access lookup throws this. */
  async function refusalFor(thrown: unknown, loggingFails = false) {
    const { app, logger, repository } = setup();
    vi.spyOn(repository, 'findOwner').mockImplementation(() => {
      throw thrown;
    });
    if (loggingFails) {
      vi.spyOn(logger, 'error').mockImplementation(() => {
        throw new Error(MARKER);
      });
    }
    const handler = vi.fn(() => 'x');
    // A route can answer errors in its own way. That must not replace the gate's refusal.
    const errorHandler = vi.fn(() => 'answered by the route');
    const config: FastifyContextConfig = { access: { person: 'view' } };
    app.get('/people/:personId', { config, errorHandler }, handler);
    const response = await app.inject({ url: `/people/${PERSON}`, headers: as(owner) });
    expect(handler).not.toHaveBeenCalled();
    expect(errorHandler).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual(checkFailed);
    expect(JSON.stringify(response.headers)).not.toContain(MARKER);
    expect(logger.contains(MARKER)).toBe(false);
    return logger.entries;
  }

  it('so a name that was set on the error stays out of the log', async () => {
    const error = new MadeUpLookupError(MARKER, {
      cause: Object.assign(new Error(MARKER), { code: '23505' }),
    });
    error.name = MARKER;
    expect(await refusalFor(error)).toEqual([
      {
        level: 'error',
        message: 'Access check failed, request refused',
        fields: {
          method: 'GET',
          route: '/people/:personId',
          error: 'MadeUpLookupError',
          code: '23505',
          problemCode: 'APP-01',
        },
      },
    ]);
  });

  it.each([
    ['a string', MARKER],
    ['nothing', undefined],
    ['an object with a status of its own', { statusCode: 200, message: MARKER }],
    ['an error with a status of its own', Object.assign(new Error(MARKER), { statusCode: 404 })],
  ])('when what is thrown is %s', async (_what, thrown) => {
    expect(await refusalFor(thrown)).toHaveLength(1);
  });

  it('when the error throws while its details are read', async () => {
    const error = new Error(MARKER);
    const fails = {
      get: () => {
        throw new Error(MARKER);
      },
    };
    Object.defineProperties(error, { name: fails, code: fails, cause: fails, statusCode: fails });
    expect(await refusalFor(error)).toHaveLength(1);
  });

  it('when even the type of the error cannot be read', async () => {
    const error = new Proxy(new Error(MARKER), {
      getPrototypeOf: () => {
        throw new Error(MARKER);
      },
    });
    expect(await refusalFor(error)).toHaveLength(1);
  });

  it('and refused all the same when the logger fails', async () => {
    await refusalFor(new Error(MARKER), true);
  });
});

describe('[error-codes] a check that fails', () => {
  const MARKER = 'made-up-private-value';
  const problem = () => new ProblemError('START-07', MARKER);
  const usual = {
    statusCode: 500,
    error: 'Internal Server Error',
    message: 'Something went wrong',
  };

  /** Asks for a person when one of the two things that the check needs has failed. */
  async function ask(fails: 'who asks' | 'their right', schema?: object) {
    const { config, adapters, repository, logger } = setup();
    const actorFor = () =>
      fails === 'who asks'
        ? Promise.reject(problem())
        : Promise.resolve({ ...stranger, pageToken: 'x' });
    if (fails === 'their right') vi.spyOn(repository, 'findGrant').mockRejectedValue(problem());
    const app = buildApp(compose(config, { ...adapters, actorSource: { actorFor } }));
    const handler = vi.fn(() => 'x');
    app.get(
      '/people/:personId',
      { config: { access: { person: 'view' } }, ...(schema && { schema }) },
      handler,
    );
    const response = await app.inject(`/people/${PERSON}`);
    expect(handler).not.toHaveBeenCalled();
    expect(response.statusCode).toBe(500);
    expect(response.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(response.body).not.toContain(MARKER);
    expect(logger.contains(MARKER)).toBe(false);
    return { answer: response.json<unknown>(), entries: logger.entries };
  }
  const entry = {
    level: 'error',
    message: 'Access check failed, request refused',
    fields: {
      method: 'GET',
      route: '/people/:personId',
      error: 'ProblemError',
      problemCode: 'START-07',
    },
  };

  it('has the same code in the answer and in the log for somebody who is signed in', async () => {
    const { answer, entries } = await ask('their right');
    expect(answer).toEqual({ ...usual, problemCode: 'START-07' });
    expect(entries).toEqual([entry]);
  });

  it('has its own code only in the log while nobody knows who asks', async () => {
    const { answer, entries } = await ask('who asks');
    expect(answer).toEqual({ ...usual, problemCode: 'APP-01' });
    expect(entries).toEqual([entry]);
  });

  it('has its code whatever the route says about its own answers', async () => {
    const response = { '5xx': { type: 'object', properties: { message: { type: 'string' } } } };
    const { answer } = await ask('their right', { response });
    expect(answer).toEqual({ ...usual, problemCode: 'START-07' });
  });
});

describe('[isolation-rule-1] no route takes a file path', () => {
  const access = 'public';

  it.each(['/files/:path', '/files/:fileName', '/files/*'])(
    'refuses the address %s',
    async (url) => {
      const { app } = setup();
      app.get(url, { config: { access } }, () => 'x');
      expect(await startError(app)).toContain(`GET ${url}`);
    },
  );

  const text = { type: 'string' };
  const object = (properties: object) => ({
    type: 'object',
    additionalProperties: false,
    properties,
  });

  it.each([
    ['query', { querystring: object({ file_path: text }) }, 'file_path'],
    ['body', { body: object({ directory: text }) }, 'directory'],
    [
      'nested body',
      { body: object({ items: { type: 'array', items: object({ folder: text }) } }) },
      'folder',
    ],
    ['shared-schema', { body: { $ref: 'shared#' } }, 'shared#'],
  ])('refuses a %s field that is a path or cannot be checked', async (_name, schema, field) => {
    const { app } = setup();
    app.addSchema({ $id: 'shared', type: 'object', properties: { path: text } });
    app.post('/thing', { config: { access }, schema }, () => 'x');
    const message = await startError(app);
    expect(message).toContain('POST /thing');
    expect(message).toContain(field);
  });

  it('accepts ordinary fields, including ones that only contain such a word', async () => {
    const { app } = setup();
    const schema = { body: object({ profile: text, displayName: text }) };
    app.post('/thing', { config: { access }, schema }, () => 'x');
    expect(await startError(app)).toBe('started');
  });

  it.each(['not-a-uuid', '..%2F..%2Fetc', `${PERSON}x`, PERSON.toUpperCase()])(
    'refuses the personId %s without looking it up',
    async (id) => {
      const { app, repository } = setup();
      const lookup = vi.spyOn(repository, 'findOwner');
      const handler = vi.fn(() => 'x');
      app.get('/people/:personId', { config: { access: { person: 'view' } } }, handler);
      const response = await app.inject({ url: `/people/${id}`, headers: as(owner) });
      expect(response.statusCode).toBe(404);
      expect(lookup).not.toHaveBeenCalled();
      expect(handler).not.toHaveBeenCalled();
    },
  );
});

describe('[isolation-rule-2] the shared check is AccessService', () => {
  it('passes it the account, the person and the declared right', async () => {
    const authorise = vi.spyOn(AccessService.prototype, 'authorise');
    try {
      const { app } = setup();
      app.post('/people/:personId', { config: { access: { person: 'manage' } } }, () => 'x');
      await app.inject({ method: 'POST', url: `/people/${PERSON}`, headers: as(owner) });
      expect(authorise.mock.calls).toEqual([[owner, PERSON, 'manage']]);
    } finally {
      authorise.mockRestore();
    }
  });
});

describe('[isolation-rule-2] a route may not take a second person id', () => {
  const person = { person: 'view' } as const;
  const text = { type: 'string' };
  const object = (properties: object) => ({
    type: 'object',
    additionalProperties: false,
    properties,
  });

  it.each([
    '/p/:personId/x/:otherPersonId',
    '/p/:personId/x/:person_id',
    '/p/:personId/x/:personid2',
    '/p/:personId/x/:person',
  ])('refuses the address %s', async (url) => {
    const { app } = setup();
    app.get(url, { config: { access: person } }, () => 'x');
    expect(await startError(app)).toContain(`GET ${url}`);
  });

  it('refuses one on a route that has no person check at all', async () => {
    const { app } = setup();
    app.get('/p/:person_id', { config: { access: 'public' } }, () => 'x');
    expect(await startError(app)).toContain('person_id');
  });

  it.each([
    ['body', { body: object({ personId: text }) }, 'personId'],
    ['query', { querystring: object({ person_uuid: text }) }, 'person_uuid'],
    ['nested body', { body: object({ to: object({ personIds: text }) }) }, 'personIds'],
    ['header', { headers: object({ 'x-person-id': text }) }, 'x-person-id'],
  ])('refuses one declared in the %s', async (_name, schema, field) => {
    const { app } = setup();
    app.post('/p/:personId', { config: { access: person }, schema }, () => 'x');
    const message = await startError(app);
    expect(message).toContain('POST /p/:personId');
    expect(message).toContain(`"${field}"`);
  });

  it('accepts a schema for the checked personId, and details that are not ids', async () => {
    const { app } = setup();
    const schema = {
      params: object({ personId: text }),
      body: object({ personName: text, personalNote: text }),
    };
    app.post('/p/:personId', { config: { access: person }, schema }, () => 'x');
    expect(await startError(app)).toBe('started');
  });
});

describe('[isolation-rule-2] only a valid account counts as signed in', () => {
  it.each([
    null,
    'owner',
    {},
    { accountId: 'owner' },
    { accountId: '', role: 'user' },
    { accountId: 7, role: 'user' },
    { accountId: 'owner', role: 'root' },
  ])('treats %j as nobody', async (answer) => {
    const { config, adapters } = setup();
    const app = buildApp(
      compose(config, {
        ...adapters,
        actorSource: { actorFor: () => Promise.resolve(answer as never) },
      }),
    );
    const handler = vi.fn(() => 'x');
    app.get('/mine', { config: { access: 'signed-in' } }, handler);
    app.get('/admin', { config: { access: 'admin' } }, handler);
    app.get('/people/:personId', { config: { access: { person: 'view' } } }, handler);
    for (const url of ['/mine', '/admin', `/people/${PERSON}`]) {
      expect((await app.inject(url)).statusCode).toBe(401);
    }
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('[endpoint-coverage] the route list holds every address that is served', () => {
  const listed = (app: FastifyInstance) =>
    app.declaredRoutes
      .filter((route) => !route.url.startsWith('/api/'))
      .map((route) => `${route.method} ${route.url}`)
      .sort();

  it('includes the trailing-slash twin of a "/" route under a prefix', async () => {
    const { app } = setup();
    const access = { person: 'manage' } as const;
    app.register(
      (plugin, _options, done) => {
        plugin.post('/', { config: { access } }, () => 'x');
        plugin.get('/', { config: { access } }, () => 'x');
        done();
      },
      { prefix: '/people/:personId' },
    );
    await app.ready();
    expect(listed(app)).toEqual([
      'GET /healthz',
      'GET /people/:personId',
      'GET /people/:personId/',
      'HEAD /healthz',
      'HEAD /people/:personId',
      'HEAD /people/:personId/',
      'POST /people/:personId',
      'POST /people/:personId/',
    ]);
    const twin = app.declaredRoutes.find((route) => route.url.endsWith('/'));
    expect(twin?.access).toEqual(access);
    const url = `/people/${PERSON}/`;
    const post = (actor: Actor) => app.inject({ method: 'POST', url, headers: as(actor) });
    expect((await post(owner)).statusCode).toBe(200);
    expect((await post(stranger)).statusCode).toBe(404);
  });

  it('does not invent or repeat a twin', async () => {
    const { app } = setup();
    const options = { config: { access: 'public' } } as const;
    app.register(
      (plugin, _options, done) => {
        plugin.post('/', { ...options, prefixTrailingSlash: 'no-slash' }, () => 'x');
        done();
      },
      { prefix: '/one' },
    );
    app.register(
      (plugin, _options, done) => {
        plugin.post('', options, () => 'x');
        plugin.post('/', { ...options, prefixTrailingSlash: 'slash' }, () => 'x');
        done();
      },
      { prefix: '/two' },
    );
    await app.ready();
    expect(listed(app)).toEqual([
      'GET /healthz',
      'HEAD /healthz',
      'POST /one',
      'POST /two',
      'POST /two/',
    ]);
  });
});

describe('[isolation-rule-2] a route added too late is never served', () => {
  it.each(['the app', 'a plug-in'])('in an onReady hook of %s', async (where) => {
    const { app } = setup();
    const handler = vi.fn(() => 'x');
    const errorHandler = vi.fn(() => 'x');
    const addLate = (scope: FastifyInstance) => {
      scope.addHook('onReady', (done) => {
        try {
          scope.post(
            '/late/:personId',
            { config: { access: { person: 'view' } }, errorHandler },
            handler,
          );
        } catch {
          // Swallowed on purpose: this is the code the gate has to survive.
        }
        done();
      });
    };
    if (where === 'the app') addLate(app);
    else
      app.register((plugin, _options, done) => {
        addLate(plugin);
        done();
      });
    await app.ready();
    // The same answers as for an address that never existed. Bad JSON would reach the route's own
    // error handler if the route were served.
    for (const [payload, status] of [
      ['{}', 404],
      ['{ not json', 400],
    ] as const) {
      const response = await app.inject({
        method: 'POST',
        url: `/late/${PERSON}`,
        headers: { 'content-type': 'application/json' },
        payload,
      });
      expect(response.statusCode).toBe(status);
    }
    expect(handler).not.toHaveBeenCalled();
    expect(errorHandler).not.toHaveBeenCalled();
  });

  // It starts the server 300 times, which takes a slow machine longer than the usual limit.
  it('at any moment while the server is starting', { timeout: 30_000 }, async () => {
    const statuses = new Set<number>();
    // The more routes there are, the longer the start takes.
    for (let wait = 0; wait < 150; wait += 1) {
      for (const pause of [
        () => Promise.resolve(),
        () =>
          new Promise<void>((resolve) => {
            process.nextTick(resolve);
          }),
      ]) {
        const { app } = setup();
        const ready = app.ready();
        for (let turn = 0; turn < wait; turn += 1) await pause();
        try {
          app.get('/late', { config: { access: 'signed-in' } }, () => 'x');
        } catch {
          // As above.
        }
        await ready;
        statuses.add((await app.inject('/late')).statusCode);
      }
    }
    expect([...statuses].sort()).toEqual([401, 404]);
  });
});

describe('[logging] a route that stops the start', () => {
  const problemWith = async (add: (app: FastifyInstance) => void): Promise<unknown> => {
    const { app } = setup();
    try {
      add(app);
      await app.ready();
    } catch (error) {
      return error;
    }
    return undefined;
  };

  // The log shows no message that is not marked so. Whoever adds a route has to read these.
  it.each<[string, (app: FastifyInstance) => void, string]>([
    ['is not declared', (app) => app.get('/made-up', () => 'x'), 'GET /made-up'],
    [
      'is there already',
      (app) => app.get('/healthz', { config: { access: 'public' } }, () => 'x'),
      'GET /healthz was already added',
    ],
    [
      'comes too late',
      (app) => {
        app.addHook('onReady', () => {
          app.get('/late', { config: { access: 'public' } }, () => 'x');
          return Promise.resolve();
        });
      },
      '/late was added after the start-up check of routes',
    ],
  ])('says so in the app’s own words: it %s', async (_what, add, words) => {
    const error = await problemWith(add);
    expect(error).toBeInstanceOf(ProblemError);
    expect(String(error)).toContain(words);
  });
});

describe('[isolation-rule-2] an undeclared route is refused at run time too', () => {
  it.each([owner, admin])('even for a signed-in $role, after a refused start', async (actor) => {
    const { app } = setup();
    const handler = vi.fn(() => 'x');
    app.get('/undeclared', handler);
    expect(await startError(app)).toContain('GET /undeclared');
    const response = await app.inject({ url: '/undeclared', headers: as(actor) });
    expect(response.statusCode).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
});

describe('[isolation-rule-1] a schema the check cannot read is refused', () => {
  class OtherLibrarySchema {
    readonly shape = { path: 'string' };
  }

  it.each([
    ['fields named by a pattern', { type: 'object', patternProperties: { '^p': {} } }],
    ['a schema object from another library', new OtherLibrarySchema()],
    ['a schema that holds functions', { kind: 'object', parse: () => true }],
    ['such a schema deeper down', { type: 'object', properties: { a: new OtherLibrarySchema() } }],
    ['a dynamic reference', { $dynamicRef: 'shared#thing' }],
  ])('%s', async (_name, body) => {
    const { app } = setup();
    app.post(
      '/thing',
      { config: { access: 'public' }, schema: { body }, validatorCompiler: () => () => true },
      () => 'x',
    );
    const message = await startError(app);
    expect(message).toContain('POST /thing');
    expect(message).toContain('cannot be checked');
  });
});

describe('[isolation-rule-2] a declaration is fixed when its route is added', () => {
  /** What a route option holds before anyone reads it. The tests change it as careless code would. */
  interface Config {
    access: unknown;
    unknownQuery?: unknown;
    url?: unknown;
  }
  const options = (config: Config) => ({ config: config as FastifyContextConfig });
  const listed = (app: FastifyInstance, url: string) =>
    app.declaredRoutes.filter((route) => route.url === url).map((route) => route.access);
  const status = (app: FastifyInstance, url: string, actor?: Actor) =>
    app.inject({ url, headers: actor ? as(actor) : {} }).then((response) => response.statusCode);

  it.each(['before', 'after'])(
    'so changing the config object %s the start has no effect',
    async (when) => {
      const { app } = setup();
      const config: Config = { access: 'admin' };
      app.get('/admin', options(config), () => 'x');
      if (when === 'after') await app.ready();
      config.access = 'public';
      await app.ready();
      expect(listed(app, '/admin')).toEqual(['admin', 'admin']);
      expect(await status(app, '/admin')).toBe(401);
      expect(await status(app, '/admin', owner)).toBe(403);
      expect(await status(app, '/admin', admin)).toBe(200);
    },
  );

  it.each(['before', 'after'])(
    'so changing the right inside it %s the start has no effect',
    async (when) => {
      const { app } = setup();
      const access = { person: 'manage' };
      app.get('/people/:personId', options({ access }), () => 'x');
      if (when === 'after') await app.ready();
      access.person = 'view';
      await app.ready();
      expect(listed(app, '/people/:personId')).toEqual([
        { person: 'manage' },
        { person: 'manage' },
      ]);
      expect(await status(app, `/people/${PERSON}`, viewer)).toBe(403);
      expect(await status(app, `/people/${PERSON}`, manager)).toBe(200);
    },
  );

  it('so two routes that share a config object each keep what it said at the time', async () => {
    const { app } = setup();
    const config: Config = { access: 'admin' };
    app.get('/first', options(config), () => 'x');
    config.access = 'public';
    app.get('/second', options(config), () => 'x');
    await app.ready();
    expect(listed(app, '/first')).toEqual(['admin', 'admin']);
    expect(listed(app, '/second')).toEqual(['public', 'public']);
    expect(await status(app, '/first')).toBe(401);
    expect(await status(app, '/second')).toBe(200);
  });

  it.each<[string, (route: { config?: unknown }) => void]>([
    [
      'changes its config',
      (route) => {
        (route.config as Config).access = 'public';
      },
    ],
    [
      'gives it another config',
      (route) => {
        route.config = { access: 'public' };
      },
    ],
    [
      'takes its config away',
      (route) => {
        delete route.config;
      },
    ],
  ])('so a plug-in that keeps the route and later %s has no effect', async (_name, change) => {
    const { app } = setup();
    app.register((plugin, _options, done) => {
      const kept: { config?: unknown }[] = [];
      plugin.addHook('onRoute', (route) => {
        kept.push(route);
      });
      plugin.get('/admin', options({ access: 'admin' }), () => 'x');
      kept.forEach(change);
      done();
    });
    expect(await startError(app)).toBe('started');
    expect(listed(app, '/admin')).toEqual(['admin', 'admin']);
    expect(await status(app, '/admin')).toBe(401);
    expect(await status(app, '/admin', admin)).toBe(200);
  });

  it.each<[string, (config: Config, open: Config) => void]>([
    [
      'the declaration',
      (config) => {
        config.access = 'public';
      },
    ],
    [
      'the address, as if it were no route',
      (config) => {
        config.url = undefined;
      },
    ],
    [
      'everything, copied from an open route',
      (config, open) => {
        Object.assign(config, open);
      },
    ],
    [
      'everything, by removing it',
      (config) => {
        for (const key of Reflect.ownKeys(config)) Reflect.deleteProperty(config, key);
      },
    ],
  ])('so a request that changes %s has no effect on the next one', async (_name, change) => {
    const { app } = setup();
    let open: Config = { access: 'public' };
    app.get('/open', options(open), (request) => {
      open = request.routeOptions.config as Config;
      return 'x';
    });
    app.get('/admin', options({ access: 'admin' }), (request) => {
      change(request.routeOptions.config as Config, open);
      return 'x';
    });
    expect(await status(app, '/open')).toBe(200);
    expect(await status(app, '/admin', admin)).toBe(200);
    expect(await status(app, '/admin')).toBe(401);
    expect(await status(app, '/admin', owner)).toBe(403);
    expect(await status(app, '/admin', admin)).toBe(200);
    expect(listed(app, '/admin')).toEqual(['admin', 'admin']);
  });

  it('so a request that changes the right inside it has no effect on the next one', async () => {
    const { app } = setup();
    app.get('/people/:personId', options({ access: { person: 'manage' } }), (request) => {
      (request.routeOptions.config.access as { person: string }).person = 'view';
      return 'x';
    });
    expect(await status(app, `/people/${PERSON}`, manager)).toBe(200);
    expect(await status(app, `/people/${PERSON}`, viewer)).toBe(403);
  });

  it('so the route list cannot be used to change it', async () => {
    const { app } = setup();
    app.get('/people/:personId', options({ access: { person: 'manage' } }), () => 'x');
    await app.ready();
    const routes = app.declaredRoutes.filter((route) => route.url === '/people/:personId');
    expect(routes).toHaveLength(2);
    for (const route of routes) {
      expect(Reflect.set(route.access as object, 'person', 'view')).toBe(false);
      expect(Reflect.set(route, 'access', 'public')).toBe(false);
    }
    expect(await status(app, `/people/${PERSON}`, viewer)).toBe(403);
  });

  it('for the trailing-slash twin of a route too', async () => {
    const { app } = setup();
    const access = { person: 'manage' };
    app.register(
      (plugin, _options, done) => {
        plugin.get('/', options({ access }), () => 'x');
        access.person = 'view';
        done();
      },
      { prefix: '/people/:personId' },
    );
    await app.ready();
    expect(listed(app, '/people/:personId/')).toEqual([{ person: 'manage' }, { person: 'manage' }]);
    for (const url of [`/people/${PERSON}`, `/people/${PERSON}/`]) {
      expect(await status(app, url, viewer)).toBe(403);
      expect(await status(app, url, manager)).toBe(200);
    }
  });

  it('for its setting for unknown query fields too', async () => {
    const { app } = setup();
    const config: Config = { access: 'public' };
    app.get('/strict', options(config), (request) => {
      (request.routeOptions.config as Config).unknownQuery = 'ignore';
      return 'x';
    });
    config.unknownQuery = 'ignore';
    await app.ready();
    const strict = app.declaredRoutes.filter(({ url }) => url === '/strict');
    expect(strict.map((route) => route.ignoresUnknownQuery)).toEqual([false, false]);
    expect(await status(app, '/strict')).toBe(200);
    expect(await status(app, '/strict?other=x')).toBe(400);
  });
});

describe('[isolation-rule-2] a hook may declare a route while it is being added', () => {
  it.each<[string, (route: { config?: object }) => void]>([
    [
      'by changing its config',
      (route) => {
        Object.assign(route.config ?? {}, { access: 'admin' });
      },
    ],
    [
      'by giving it another',
      (route) => {
        route.config = { access: 'admin' };
      },
    ],
    [
      'by giving it one that cannot change',
      (route) => {
        route.config = Object.freeze({ access: 'admin' });
      },
    ],
  ])('%s', async (_name, declare) => {
    const { app } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', declare);
      plugin.get('/first', { config: { access: 'public' } }, () => 'x');
      plugin.get('/second', { config: { access: 'public' } }, () => 'x');
      done();
    });
    expect(await startError(app)).toBe('started');
    for (const url of ['/first', '/second']) {
      const access = app.declaredRoutes.filter((r) => r.url === url).map((r) => r.access);
      expect(access).toEqual(['admin', 'admin']);
      expect((await app.inject(url)).statusCode).toBe(401);
      expect((await app.inject({ url, headers: as(admin) })).statusCode).toBe(200);
    }
  });

  it.each([
    ['changes the config', true, 200],
    ['replaces the config, so the gate no longer knows the route', false, 403],
  ])('but a hook that hides behind the gate and %s opens nothing', async (_name, keep, asAdmin) => {
    const { app } = setup();
    app.register((plugin, _options, done) => {
      plugin.addHook('onRoute', () => {
        plugin.addHook('onRoute', (route) => {
          route.config = { ...(keep && route.config), access: 'public' };
        });
      });
      plugin.get('/admin', { config: { access: 'admin' } }, () => 'x');
      done();
    });
    await app.ready();
    const listed = app.declaredRoutes.find((route) => route.url === '/admin');
    expect(listed?.access).toBe('admin');
    expect((await app.inject('/admin')).statusCode).toBe(401);
    const response = await app.inject({ url: '/admin', headers: as(admin) });
    expect(response.statusCode).toBe(asAdmin);
  });
});
