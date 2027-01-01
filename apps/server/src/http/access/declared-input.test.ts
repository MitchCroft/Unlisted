import { describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../app.js';
import { compose } from '../../compose.js';
import { loadConfig } from '../../config.js';
import { fakeAdapters, origin } from '../../test-support.js';

const open = { config: { access: 'public' } } as const;
const text = { type: 'string' };
const object = (properties: object) => ({
  type: 'object',
  additionalProperties: false,
  properties,
});

/** The real app, with nobody signed in. */
function setup() {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const app = buildApp(
    compose(config, {
      ...fakeAdapters(),
    }),
  );
  return { app, handler: vi.fn((_request: { body: unknown; query: unknown }) => 'x') };
}

async function startError(app: FastifyInstance): Promise<string> {
  try {
    await app.ready();
  } catch (error) {
    return error instanceof Error ? error.message : 'not an Error';
  }
  return 'started';
}

describe('[isolation-rule-1] a request with input the route does not declare is refused', () => {
  const withSchema = { querystring: object({ page: text }), body: object({ name: text }) };

  it.each([
    ['a query field, on a route with no schema', undefined, '?path=x', undefined],
    ['a body field, on a route with no schema', undefined, '', { path: 'x' }],
    [
      'a query field, on a route that declares only a body',
      { body: withSchema.body },
      '?path=x',
      { name: 'a' },
    ],
    [
      'a body field, on a route that declares only a query',
      { querystring: withSchema.querystring },
      '',
      { path: 'x' },
    ],
    ['a query field, next to a declared one', withSchema, '?page=1&path=x', { name: 'a' }],
    ['a body field, next to a declared one', withSchema, '', { name: 'a', path: 'x' }],
    [
      'a nested body field',
      { body: object({ list: { type: 'array', items: object({ name: text }) } }) },
      '',
      { list: [{ name: 'a', path: 'x' }] },
    ],
  ])('%s', async (_name, schema, query, payload) => {
    const { app, handler } = setup();
    app.post('/thing', { ...open, ...(schema && { schema }) }, handler);
    const response = await app.inject({
      method: 'POST',
      url: `/thing${query}`,
      headers: { origin },
      ...(payload && { payload }),
    });
    expect(response.statusCode).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each(['GET', 'HEAD', 'DELETE'] as const)('a query or a body on %s', async (method) => {
    const { app, handler } = setup();
    app.route({ method, url: '/thing', ...open, handler });
    const query = await app.inject({ method, url: '/thing?path=x', headers: { origin } });
    const body = await app.inject({
      method,
      url: '/thing',
      headers: { origin },
      payload: { path: 'x' },
    });
    expect([query.statusCode, body.statusCode]).toEqual([400, 400]);
    expect(handler).not.toHaveBeenCalled();
  });

  it('a body of unstated length, without reading it', async () => {
    const { app, handler } = setup();
    app.post('/thing', open, handler);
    // Over a real connection, because `inject` does not send chunks as a client would.
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/thing`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: new Blob(['{ not json']).stream(),
        duplex: 'half',
      });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        message: 'This address takes no request body',
      });
      expect(handler).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });

  it('but someone who may not use the route hears only that', async () => {
    const { app, handler } = setup();
    app.get('/mine', { config: { access: 'signed-in' } }, handler);
    expect((await app.inject('/mine?path=x')).statusCode).toBe(401);
  });

  it('and declared input, or none, still reaches the handler', async () => {
    const { app, handler } = setup();
    app.post('/none', open, handler);
    app.post('/both', { ...open, schema: withSchema }, handler);
    const post = { method: 'POST', headers: { origin } } as const;
    expect((await app.inject({ ...post, url: '/none' })).statusCode).toBe(200);
    const url = '/both?page=1';
    const both = await app.inject({ ...post, url, payload: { name: 'a' } });
    expect(both.statusCode).toBe(200);
    expect(handler.mock.calls[1]?.[0]).toMatchObject({ query: { page: '1' }, body: { name: 'a' } });
  });
});

describe('[isolation-rule-1] a route may ignore query fields it does not know', () => {
  const ignoring = { config: { access: 'public', unknownQuery: 'ignore' } } as const;
  const querystring = object({ code: text, state: text });

  it('and no route of the app does, except the ones listed here', async () => {
    const { app } = setup();
    await app.ready();
    const found = app.declaredRoutes.filter((route) => route.ignoresUnknownQuery);
    expect(found.map((route) => `${route.method} ${route.url}`)).toEqual([
      // Services add fields of their own to the address at which a login ends.
      'GET /api/oidc/callback',
    ]);
  });

  it('and the route list says which routes do', async () => {
    const { app, handler } = setup();
    app.get('/ignores', ignoring, handler);
    app.get('/strict', open, handler);
    await app.ready();
    const found = app.declaredRoutes.filter((route) => route.ignoresUnknownQuery);
    expect(found.map((route) => `${route.method} ${route.url}`).sort()).toEqual([
      // The one of the app itself.
      'GET /api/oidc/callback',
      'GET /ignores',
      'HEAD /ignores',
    ]);
  });

  it.each([
    ['keeps the declared ones', { querystring }, { code: 'a', state: 'b' }],
    ['keeps none if none is declared', undefined, {}],
  ])('so its handler never sees them: it %s', async (_name, schema, expected) => {
    const { app, handler } = setup();
    // Copied when the handler runs, which is what the handler gets to see.
    const seen: unknown[] = [];
    handler.mockImplementation((request) => {
      seen.push({ ...(request.query as object) });
      return 'x';
    });
    app.get('/ignores', { ...ignoring, ...(schema && { schema }) }, handler);
    app.get('/strict', { ...open, ...(schema && { schema }) }, handler);
    const query = '?code=a&session_state=x&state=b&path=x&path=y&__proto__=x&toString=x';
    expect((await app.inject(`/ignores${query}`)).statusCode).toBe(200);
    expect(seen).toEqual([expected]);
    expect((await app.inject(`/strict${query}`)).statusCode).toBe(400);
    expect(handler).toHaveBeenCalledOnce();
  });

  it.each([
    ['a declared field with a wrong value', '?page=x&other=x', undefined],
    ['a missing field that is required', '?other=x', undefined],
    ['a body field it does not declare', '?page=1&other=x', { name: 'a', path: 'x' }],
  ])('but still refuses %s', async (_name, query, payload) => {
    const { app, handler } = setup();
    const schema = {
      querystring: { ...object({ page: { type: 'integer' } }), required: ['page'] },
      body: object({ name: text }),
    };
    app.post('/thing', { ...ignoring, schema }, handler);
    const send = (url: string, body: object) =>
      app
        .inject({ method: 'POST', url, headers: { origin }, payload: body })
        .then((response) => response.statusCode);
    expect(await send('/thing?page=1&other=x', { name: 'a' })).toBe(200);
    expect(await send(`/thing${query}`, payload ?? { name: 'a' })).toBe(400);
    expect(handler).toHaveBeenCalledOnce();
  });

  it('but still refuses any body if it declares none', async () => {
    const { app, handler } = setup();
    app.post('/thing', ignoring, handler);
    const response = await app.inject({
      method: 'POST',
      url: '/thing',
      headers: { origin },
      payload: { path: 'x' },
    });
    expect(response.statusCode).toBe(400);
    expect(handler).not.toHaveBeenCalled();
  });

  it('and may put conditions on the fields it lists', async () => {
    const { app, handler } = setup();
    const conditions = { anyOf: [{ required: ['code'] }, { required: ['state'] }] };
    app.get(
      '/thing',
      { ...ignoring, schema: { querystring: { ...querystring, ...conditions } } },
      handler,
    );
    expect((await app.inject('/thing?code=a&other=x')).statusCode).toBe(200);
    expect((await app.inject('/thing?other=x')).statusCode).toBe(400);
  });

  it.each([
    ['in alternatives', { anyOf: [querystring] }],
    ['in a definition', { $ref: '#/definitions/a', definitions: { a: querystring } }],
  ])(
    'but does not start if it lists its fields %s, where they are not found',
    async (_n, query) => {
      const { app, handler } = setup();
      app.get('/thing', { ...ignoring, schema: { querystring: query } }, handler);
      expect(await startError(app)).toContain('GET /thing ignores unknown query fields, so');
    },
  );

  // The likeliest way to lose `iss`: a login answer is either a success, which has it, or an error.
  const login = (listed: object) => ({
    ...object({ state: text, code: text, error: text, ...listed }),
    oneOf: [
      { type: 'object', required: ['code'], properties: { code: text, iss: text } },
      { type: 'object', required: ['error'], properties: { error: text } },
    ],
  });
  const iss = { type: 'object', properties: { iss: text } };

  it.each<[string, object]>([
    ['one alternative', login({})],
    ['an added condition', { ...querystring, allOf: [iss] }],
    ['a condition', { ...querystring, if: { required: ['code'] }, then: iss }],
    ['a list of required fields', { ...querystring, not: { required: ['iss'] } }],
    ['a list of fields that need others', { ...querystring, dependencies: { code: ['iss'] } }],
    ['the fields that need others', { ...querystring, dependencies: { iss: ['code'] } }],
    ['a schema for when a field is there', { ...querystring, dependencies: { code: iss } }],
    [
      'a definition',
      {
        ...querystring,
        allOf: [{ $ref: '#/definitions/a' }],
        definitions: { a: object({ code: text, state: text, iss: text }) },
      },
    ],
    [
      'a reference to another field',
      {
        ...object({ code: object({ iss: text }) }),
        allOf: [{ $ref: '#/properties/code' }],
      },
    ],
    ['one fixed value for all fields', { ...querystring, not: { const: { iss: 'x' } } }],
    ['a list of values for all fields', { ...querystring, not: { enum: [{ iss: 'x' }, 'y'] } }],
  ])('but does not start if only %s names a field, which would be lost', async (_name, query) => {
    const strict = setup();
    strict.app.get('/thing', { ...open, schema: { querystring: query } }, strict.handler);
    expect(await startError(strict.app)).toBe('started');

    const { app, handler } = setup();
    app.get('/thing', { ...ignoring, schema: { querystring: query } }, handler);
    expect(await startError(app)).toContain(
      'GET /thing ignores unknown query fields, so it would lose "iss"',
    );
  });

  // The names can be behind a reference or a pattern, so the keyword itself is refused.
  it.each<[string, object]>([
    ['at the top', { propertyNames: { enum: ['code', 'state', 'iss'] } }],
    ['by reference', { propertyNames: { $ref: '#/definitions/names' } }],
    ['in an alternative', { anyOf: [{ propertyNames: { const: 'iss' } }, { required: ['code'] }] }],
  ])('but does not start if it limits the names of its fields %s', async (_name, extra) => {
    const definitions = { names: { enum: ['code', 'state', 'iss'] } };
    const query = { ...querystring, definitions, ...extra };
    const strict = setup();
    strict.app.get('/thing', { ...open, schema: { querystring: query } }, strict.handler);
    expect(await startError(strict.app)).toBe('started');

    const { app, handler } = setup();
    app.get('/thing', { ...ignoring, schema: { querystring: query } }, handler);
    expect(await startError(app)).toContain(
      'GET /thing ignores unknown query fields, so its query schema may not use propertyNames',
    );
  });

  it('and may have definitions, as long as it lists every field itself', async () => {
    const { app, handler } = setup();
    const query = {
      ...object({ code: { $ref: '#/definitions/short' }, propertyNames: text }),
      allOf: [{ $ref: '#/definitions/answer' }],
      definitions: {
        short: { enum: ['a', 'b'] },
        answer: object({ code: text, propertyNames: text }),
      },
    };
    app.get('/thing', { ...ignoring, schema: { querystring: query } }, handler);
    expect(await startError(app)).toBe('started');
    expect((await app.inject('/thing?code=a&other=x')).statusCode).toBe(200);
    expect((await app.inject('/thing?code=c&other=x')).statusCode).toBe(400);
    expect(handler.mock.calls[0]?.[0].query).toEqual({ code: 'a' });
  });

  it('and keeps a field that is named in an alternative and listed too', async () => {
    const { app, handler } = setup();
    app.get('/thing', { ...ignoring, schema: { querystring: login({ iss: text }) } }, handler);
    const response = await app.inject('/thing?code=a&iss=https://id.example.org&other=x');
    expect(response.statusCode).toBe(200);
    expect(handler.mock.calls[0]?.[0].query).toEqual({ code: 'a', iss: 'https://id.example.org' });
  });

  it('but does not start if only an alternative, not the schema itself, is closed', async () => {
    const query = { ...querystring, additionalProperties: true, anyOf: [querystring] };
    const strict = setup();
    strict.app.get('/thing', { ...open, schema: { querystring: query } }, strict.handler);
    expect(await startError(strict.app)).toBe('started');

    const { app, handler } = setup();
    app.get('/thing', { ...ignoring, schema: { querystring: query } }, handler);
    expect(await startError(app)).toContain('GET /thing ignores unknown query fields, so its');
  });

  it.each(['refuse', true, null])(
    'and does not start with the unknown setting %j',
    async (value) => {
      const { app, handler } = setup();
      app.get('/thing', { config: { access: 'public', unknownQuery: value as never } }, handler);
      expect(await startError(app)).toContain('GET /thing has an unknownQuery setting other than');
    },
  );
});

describe('[isolation-rule-1] a schema that lets undeclared fields through stops the start', () => {
  const loose = { type: 'object', properties: { name: text } };

  it.each<[string, object, string]>([
    ['an open body', { body: loose }, 'body'],
    ['an open query', { querystring: loose }, 'querystring'],
    ['an open query under its short name', { query: loose }, 'querystring'],
    ['additionalProperties: true', { body: { ...loose, additionalProperties: true } }, 'body'],
    ['no type, so a list gets through', { body: { ...object({}), type: undefined } }, 'body'],
    ['a schema that accepts anything', { body: true }, 'body'],
    ['an open nested object', { body: object({ to: loose }) }, 'body.to'],
    ['a field with no type', { body: object({ to: {} }) }, 'body.to'],
    ['open list items', { body: object({ to: { type: 'array', items: loose } }) }, 'body.to[]'],
    ['a list with no items schema', { body: object({ to: { type: 'array' } }) }, 'body.to[]'],
    ['an open alternative', { body: { anyOf: [object({}), loose] } }, 'body'],
    [
      'an open definition',
      { body: { ...object({ to: { $ref: '#/definitions/a' } }), definitions: { a: loose } } },
      'body#/definitions/a',
    ],
    [
      'an open definition under its newer name',
      { body: { ...object({ to: { $ref: '#/$defs/a' } }), $defs: { a: loose } } },
      'body#/$defs/a',
    ],
    [
      'a reference to something other than a definition',
      { body: object({ to: { $ref: '#/properties/name' }, name: text }) },
      'body.to',
    ],
  ])('%s', async (_name, schema, place) => {
    const { app, handler } = setup();
    app.post('/thing', { ...open, schema }, handler);
    const message = await startError(app);
    expect(message).toContain(`POST /thing accepts fields it does not declare, in ${place}:`);
  });

  it.each([
    ['nullable and listed values', object({ a: { type: ['string', 'null'] }, b: { enum: [1] } })],
    ['one fixed value, or none at all', object({ a: { const: 1 }, b: false })],
    ['alternatives that are all closed', { oneOf: [object({ a: text }), object({ b: text })] }],
    ['conditions on a closed object', { ...object({ a: text }), anyOf: [{ required: ['a'] }] }],
    ['an added condition', { allOf: [object({ a: text }), { required: ['a'] }] }],
    [
      'a definition that refers to itself',
      {
        ...object({ to: { $ref: '#/definitions/a' } }),
        definitions: { a: object({ next: { $ref: '#/definitions/a' } }) },
      },
    ],
  ])('but not %s', async (_name, body) => {
    const { app, handler } = setup();
    app.post('/thing', { ...open, schema: { body } }, handler);
    expect(await startError(app)).toBe('started');
  });

  it('a list whose first items are described apart, which only some validators know', async () => {
    const { app, handler } = setup();
    const body = { type: 'array', items: false, prefixItems: [{}] };
    // Fastify's own validator does not know the keyword. This one refuses every input.
    app.post(
      '/thing',
      { ...open, schema: { body }, validatorCompiler: () => () => false },
      handler,
    );
    const message = await startError(app);
    expect(message).toContain('POST /thing accepts fields it does not declare, in body[]:');
  });

  it('a body described by content type, because other types would not be checked', async () => {
    const { app, handler } = setup();
    const body = { ...object({}), content: { 'application/json': { schema: object({}) } } };
    app.post('/thing', { ...open, schema: { body } }, handler);
    expect(await startError(app)).toContain('POST /thing describes its body by content type');
  });

  it('a schema with an $id, which Fastify may swap for another schema', async () => {
    const { app, handler } = setup();
    app.addSchema({ $id: 'same', ...loose });
    app.post('/thing', { ...open, schema: { body: { $id: 'same', ...object({}) } } }, handler);
    const message = await startError(app);
    expect(message).toContain('POST /thing has a schema with an $id');
  });

  it('a route that runs its handler even when the input is wrong', async () => {
    const { app, handler } = setup();
    const schema = { body: object({}) };
    app.post('/thing', { ...open, schema, attachValidation: true }, handler);
    expect(await startError(app)).toContain('POST /thing sets attachValidation');
  });

  it.each(['route', 'plug-in'])('a validator of the %s that lets them through', async (where) => {
    const { app, handler } = setup();
    const validatorCompiler = () => () => true;
    const schema = { querystring: object({}) };
    app.register((plugin, _options, done) => {
      if (where === 'plug-in') plugin.setValidatorCompiler(validatorCompiler);
      plugin.get(
        '/thing',
        { ...open, schema, ...(where === 'route' && { validatorCompiler }) },
        handler,
      );
      // Gives the plug-in a validator of its own, so the route's is what gets refused.
      plugin.get('/ordinary', { ...open, schema }, handler);
      done();
    });
    expect(await startError(app)).toContain('GET /thing has a validator that does not refuse');
  });

  // Validators of other libraries answer with an object instead of true or false.
  it.each<[string, object, string]>([
    ['drops them', { value: {}, error: undefined }, 'has a validator that does not refuse'],
    ['refuses them', { error: new Error('refused') }, 'started'],
  ])('a validator that answers with an object, if it %s', async (_name, answer, expected) => {
    const { app, handler } = setup();
    const schema = { body: object({}) };
    app.post('/thing', { ...open, schema, validatorCompiler: () => () => answer }, handler);
    expect(await startError(app)).toContain(expected);
  });
});

describe('[isolation-rule-2] each part of a schema is looked at by itself', () => {
  const shared = object({ personId: text });

  it.each([
    ['the whole schema', { params: shared, body: shared }],
    ['a part of it', { params: object({ personId: shared }), body: object({ to: shared }) }],
  ])('when params and body share %s', async (_name, schema) => {
    const { app, handler } = setup();
    app.post('/p/:personId', { config: { access: { person: 'view' } }, schema }, handler);
    const message = await startError(app);
    expect(message).toContain('POST /p/:personId has a field "personId"');
  });
});
