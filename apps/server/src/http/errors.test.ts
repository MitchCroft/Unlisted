import { connect } from 'node:net';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { FastifySchema, RouteHandlerMethod } from 'fastify';
import { asAccountId } from '@unlisted/core';
import {
  FakeAccessRepository,
  FakeClock,
  FakeUpstreamGateway,
  RecordingLogger,
  SequentialIdGenerator,
} from '@unlisted/testing';
import { buildApp } from '../app.js';
import { compose } from '../compose.js';
import { loadConfig } from '../config.js';
import { nobodySignedIn, type ActorSource } from './access/access-gate.js';

/** Stands for anything private: a stored value, SQL, a secret or what the person sent. */
const MARKER = 'made-up-private-value';

const open = { config: { access: 'public' } } as const;

/** The real app. Unless told otherwise, nobody is signed in. */
function setup(actorSource: ActorSource = nobodySignedIn) {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const logger = new RecordingLogger();
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
      logger,
      ids: new SequentialIdGenerator(),
      upstream: new FakeUpstreamGateway(),
      accessRepository: new FakeAccessRepository(),
      actorSource,
    }),
  );
  return { app, logger };
}

type Response = Awaited<ReturnType<ReturnType<typeof setup>['app']['inject']>>;

const everythingIn = (response: Response) => JSON.stringify(response.headers) + response.body;

/** Asks a route with this handler, and checks what holds for every error reply. */
async function answerOf(handler: RouteHandlerMethod) {
  const { app, logger } = setup();
  app.get('/thing/:id', open, handler);
  const response = await app.inject(`/thing/${MARKER}`);
  expect(everythingIn(response)).not.toContain(MARKER);
  expect(logger.contains(MARKER)).toBe(false);
  return { response, logger };
}

const wentWrong = {
  statusCode: 500,
  error: 'Internal Server Error',
  message: 'Something went wrong',
};

class MadeUpQueryError extends Error {}

const queryError = () =>
  new MadeUpQueryError(`Failed query: select "${MARKER}"`, {
    cause: Object.assign(new Error(MARKER), { code: '23505', detail: MARKER }),
  });

const throws = (error: unknown): RouteHandlerMethod => {
  return () => {
    throw error;
  };
};

describe('[error-replies] an unexpected error', () => {
  it('is answered without its message, and logged by its kind only', async () => {
    const { response, logger } = await answerOf(throws(queryError()));
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual(wentWrong);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: 'A request failed',
        fields: { method: 'GET', route: '/thing/:id', error: 'MadeUpQueryError', code: '23505' },
      },
    ]);
  });

  it.each([
    ['a text', MARKER],
    ['an object', { message: MARKER, statusCode: 400, code: MARKER }],
    ['nothing', undefined],
    ['null', null],
    ['an error with odd parts', Object.assign(new Error(MARKER), { name: MARKER, code: MARKER })],
    ['an error with headers', Object.assign(new Error(MARKER), { headers: { 'x-odd': MARKER } })],
    // Libraries put the answer of another server there. It says nothing about this request.
    ['the error of another server', Object.assign(new Error(MARKER), { status: 401 })],
    ['an error with an impossible status', Object.assign(new Error(MARKER), { statusCode: 200 })],
  ])('that is %s is answered the same way', async (_name, thrown) => {
    for (const handler of [throws(thrown), () => Promise.reject(thrown as Error)]) {
      const { response, logger } = await answerOf(handler);
      expect(response.json()).toEqual(wentWrong);
      expect(logger.entries).toHaveLength(1);
    }
  });

  const unreadable = (name: string) =>
    Object.defineProperty(new MadeUpQueryError(MARKER), name, {
      get: () => {
        throw new Error(MARKER);
      },
    });

  it.each([
    ['names a class of its own', Object.assign(queryError(), { constructor: { name: MARKER } })],
    ['has no constructor', Object.assign(queryError(), { constructor: undefined })],
    ['has a status that cannot be read', unreadable('statusCode')],
    ['has a code that cannot be read', unreadable('code')],
    ['has a cause that cannot be read', unreadable('cause')],
  ])('that %s is still logged once, by its real class', async (_name, error) => {
    const { response, logger } = await answerOf(throws(error));
    expect(response.json()).toEqual(wentWrong);
    expect(logger.entries).toMatchObject([
      { message: 'A request failed', fields: { error: 'MadeUpQueryError', route: '/thing/:id' } },
    ]);
  });

  it('is answered the same way when a hook throws it', async () => {
    const { app } = setup();
    app.get('/thing', { ...open, preHandler: () => Promise.reject(queryError()) }, () => 'x');
    expect((await app.inject('/thing')).json()).toEqual(wentWrong);
  });

  it('is answered the same way inside a plug-in that passes errors on', async () => {
    const { app } = setup();
    app.register((plugin, _options, done) => {
      plugin.setErrorHandler((error, _request, reply) => reply.send(error));
      plugin.get('/thing', open, throws(queryError()));
      done();
    });
    expect((await app.inject('/thing')).json()).toEqual(wentWrong);
  });
});

describe("[error-replies] Fastify's own logger", () => {
  it('stays off, because it writes whole addresses and error messages', () => {
    // A logger that writes has a level. The one that Fastify uses when it is off has none.
    expect(setup().app.log).not.toHaveProperty('level');
  });
});

describe('[error-replies] an error that carries a status code', () => {
  it.each([
    [400, 'Bad Request', 'The request is not valid'],
    [401, 'Unauthorized', 'Sign in first'],
    [403, 'Forbidden', 'You may not do this'],
    [404, 'Not Found', 'Not found'],
    [409, 'Conflict', 'The request was refused'],
    [413, 'Payload Too Large', 'The request is too large'],
    [429, 'Too Many Requests', 'Too many requests. Try again later'],
    [499, 'Error', 'The request was refused'],
  ])('%i keeps the status, with words of our own', async (statusCode, error, message) => {
    const { response, logger } = await answerOf(
      throws(Object.assign(new Error(MARKER), { statusCode })),
    );
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual({ statusCode, error, message });
    expect(logger.entries).toEqual([]);
  });

  it('503 is a failure of the server, so it is logged too', async () => {
    const { response, logger } = await answerOf(
      throws(Object.assign(new Error(MARKER), { statusCode: 503 })),
    );
    expect(response.json()).toEqual({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Something went wrong',
    });
    expect(logger.entries).toHaveLength(1);
  });
});

describe('[error-replies] input that fails its check', () => {
  const object = (properties: object, rest: object = {}) => ({
    type: 'object',
    additionalProperties: false,
    properties,
    ...rest,
  });
  const body = object(
    {
      email: { type: 'string', format: 'email', maxLength: 40 },
      code: { type: 'string', minLength: 4 },
      kind: { enum: ['a', 'b'] },
      list: { type: 'array', items: object({ size: { type: 'integer' } }) },
      properties: { type: 'boolean' },
      home: { $ref: '#/definitions/place' },
    },
    { definitions: { place: object({ street: { type: 'integer' } }) } },
  );

  it.each([
    [
      'a missing field',
      { schema: object({ name: { type: 'string' } }, { required: ['name'] }) },
      {},
      '"name" is missing',
    ],
    ['a wrong format', { schema: body }, { email: MARKER }, '"email" is not valid'],
    [
      'a long text',
      { schema: body },
      { email: `${MARKER.repeat(3)}@example.org` },
      '"email" is too long',
    ],
    ['a short text', { schema: body }, { code: 'x' }, '"code" is too short'],
    ['a value that is not on the list', { schema: body }, { kind: MARKER }, '"kind" is not valid'],
    ['a nested field', { schema: body }, { list: [{ size: MARKER }] }, '"list.size" is not valid'],
    [
      'a field named like a keyword',
      { schema: body },
      { properties: MARKER },
      '"properties" is not valid',
    ],
    [
      'a field behind a reference',
      { schema: body },
      { home: { street: MARKER } },
      '"street" is not valid',
    ],
    [
      'an unknown field',
      { schema: body },
      { [MARKER]: 'x' },
      'The request has a field that is not accepted',
    ],
    [
      'an unknown nested field',
      { schema: body },
      { list: [{ [MARKER]: 1 }] },
      '"list" has a field that is not accepted',
    ],
    ['the wrong kind of body', { schema: body }, [MARKER], 'The request is not valid'],
  ])(
    '%s: the reply names the field, not what was sent',
    async (_name, { schema }, sent, message) => {
      const { app, logger } = setup();
      app.post('/thing', { ...open, schema: { body: schema } }, () => 'x');
      const response = await app.inject({ method: 'POST', url: '/thing', payload: sent });
      expect(response.json()).toEqual({ statusCode: 400, error: 'Bad Request', message });
      expect(response.statusCode).toBe(400);
      expect(everythingIn(response)).not.toContain(MARKER);
      expect(logger.entries).toEqual([]);
    },
  );

  it.each<[string, FastifySchema, object]>([
    ['query', { querystring: object({ page: { type: 'integer' } }) }, { query: { page: MARKER } }],
    ['address', { params: object({ page: { type: 'integer' } }) }, {}],
    [
      'headers',
      { headers: { type: 'object', properties: { page: { type: 'integer' } } } },
      { headers: { page: MARKER } },
    ],
  ])('names a bad field of the %s', async (_name, schema, input) => {
    const { app } = setup();
    app.get('/thing/:page', { ...open, schema }, () => 'x');
    const response = await app.inject({ url: `/thing/${MARKER}`, ...input });
    expect(response.json()).toMatchObject({ statusCode: 400, message: '"page" is not valid' });
    expect(everythingIn(response)).not.toContain(MARKER);
  });

  it('does not repeat a field name that the person made up', async () => {
    const { app } = setup();
    const headers = { type: 'object', additionalProperties: { type: 'integer' } };
    app.get('/thing', { ...open, schema: { headers } }, () => 'x');
    const response = await app.inject({ url: '/thing', headers: { [MARKER]: MARKER } });
    expect(response.json()).toMatchObject({ statusCode: 400, message: 'The request is not valid' });
  });

  it('does not repeat the message of a check that a route brings itself', async () => {
    const { app } = setup();
    const schema = { params: object({ id: { type: 'string' } }) };
    const validatorCompiler = () => () => ({ error: new Error(MARKER) });
    app.get('/thing/:id', { ...open, schema, validatorCompiler }, () => 'x');
    const response = await app.inject('/thing/1');
    expect(response.json()).toMatchObject({ statusCode: 400, message: 'The request is not valid' });
  });
});

describe('[error-replies] a request that cannot be read', () => {
  it.each([
    ['broken JSON', 'application/json', `{"name": ${MARKER}`, 400, 'The request is not valid'],
    ['an empty JSON body', 'application/json', '', 400, 'The request is not valid'],
    ['a forbidden key', 'application/json', '{"__proto__": 1}', 400, 'The request is not valid'],
    ['a type nobody reads', `text/${MARKER}`, MARKER, 415, 'This type of content is not accepted'],
    ['too much', 'application/json', `"${MARKER.repeat(60_000)}"`, 413, 'The request is too large'],
  ])('%s', async (_name, type, payload, statusCode, message) => {
    const { app, logger } = setup();
    const schema = { body: { type: 'string' } };
    app.post('/thing', { ...open, schema }, () => 'x');
    const response = await app.inject({
      method: 'POST',
      url: '/thing',
      headers: { 'content-type': type },
      payload,
    });
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toMatchObject({ statusCode, message });
    expect(everythingIn(response)).not.toContain(MARKER);
    expect(logger.entries).toEqual([]);
  });

  it('is answered without its text when it is not even HTTP', async () => {
    const { app } = setup();
    await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const { port } = app.server.address() as { port: number };
      const socket = connect(port, '127.0.0.1');
      socket.end(`${MARKER}\r\n\r\n`);
      let answer = '';
      for await (const part of socket) answer += String(part);
      expect(answer).toMatch(/^HTTP\/1\.1 400 /);
      expect(answer).not.toContain(MARKER);
    } finally {
      await app.close();
    }
  });
});

describe('[error-replies] an unknown address', () => {
  it.each([
    ['is not found', `/${MARKER}?email=${MARKER}`, 404, 'Not found'],
    ['with a broken escape is not valid', `/${MARKER}%zz`, 400, 'The request is not valid'],
    [
      'with a very long part is refused',
      `/thing/${MARKER.repeat(9)}`,
      414,
      'The request is too large',
    ],
  ])('%s, without repeating the address', async (_name, url, statusCode, message) => {
    const { app, logger } = setup();
    app.get('/thing/:id', open, () => 'x');
    const response = await app.inject(url);
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toMatchObject({ statusCode, message });
    expect(Object.keys(response.json<object>())).toEqual(['statusCode', 'error', 'message']);
    expect(everythingIn(response)).not.toContain(MARKER);
    expect(logger.entries).toEqual([]);
  });

  it('gets the same answer as a person that the access check hides', async () => {
    const { app } = setup();
    const response = await app.inject('/nowhere');
    expect(response.json()).toEqual({ statusCode: 404, error: 'Not Found', message: 'Not found' });
  });
});

describe('[error-replies] an error while replying', () => {
  it('when the answer cannot be turned into JSON', async () => {
    const { response } = await answerOf(() => ({
      toJSON: () => {
        throw queryError();
      },
    }));
    expect(response.json()).toEqual(wentWrong);
  });

  it('when a stream fails before its first part, without the headers that described it', async () => {
    const { response } = await answerOf((_request, reply) =>
      reply
        .header('content-disposition', `attachment; filename="${MARKER}.zip"`)
        .header('content-encoding', 'gzip')
        .header('etag', `"${MARKER}"`)
        .header('content-length', 5000)
        .header('set-cookie', 'kept=1')
        .send(
          new Readable({
            read() {
              this.destroy(queryError());
            },
          }),
        ),
    );
    expect(response.json()).toEqual(wentWrong);
    expect(response.headers).not.toHaveProperty('content-encoding');
    expect(response.headers['set-cookie']).toBe('kept=1');
  });

  it('when a hook fails for every answer, the error reply included', async () => {
    for (const statusCode of [undefined, 400]) {
      const { app, logger } = setup();
      const onSend = () => Promise.reject(Object.assign(queryError(), { statusCode }));
      app.get('/thing', { ...open, onSend }, () => 'x');
      const response = await app.inject('/thing');
      expect(response.statusCode).toBe(500);
      expect(response.json()).toEqual(wentWrong);
      expect(logger.contains(MARKER)).toBe(false);
      expect(logger.entries.at(-1)).toMatchObject({
        message: 'An error reply could not be sent as usual',
        fields: { error: 'MadeUpQueryError', code: '23505' },
      });
    }
  });

  it('when a header cannot be sent', async () => {
    const { response } = await answerOf((_request, reply) =>
      reply.header('x-odd', `${MARKER}\n`).send('x'),
    );
    expect(response.json()).toEqual(wentWrong);
  });

  it('when the route describes its error replies in a way that ours does not fit', async () => {
    const { app } = setup();
    const response = {
      500: { type: 'object', required: ['detail'], properties: { detail: { type: 'string' } } },
    };
    app.get('/thing', { ...open, schema: { response } }, throws(queryError()));
    expect((await app.inject('/thing')).json()).toEqual(wentWrong);
  });

  it('when the route has a serializer of its own', async () => {
    const { response } = await answerOf((_request, reply) => {
      reply.serializer(() => {
        throw queryError();
      });
      return { a: 1 };
    });
    expect(response.json()).toEqual(wentWrong);
  });

  it('when a handler wrote part of the answer itself, the connection is cut', async () => {
    const { app, logger } = setup();
    app.get('/thing', open, async (_request, reply) => {
      reply.raw.writeHead(200).write('first');
      await new Promise((resolve) => setTimeout(resolve, 20));
      throw queryError();
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/thing`, { signal: AbortSignal.timeout(2_000) });
      await expect(response.text()).rejects.toThrow('terminated');
      expect(logger.entries[0]).toMatchObject({
        message: 'A request failed',
        fields: { error: 'MadeUpQueryError', code: '23505' },
      });
      expect(logger.contains(MARKER)).toBe(false);
    } finally {
      app.server.closeAllConnections();
      await app.close();
    }
  });

  it('when part of the answer is on its way, the connection is cut', async () => {
    const { app } = setup();
    app.get('/thing', open, (_request, reply) =>
      reply.send(
        Readable.from(
          (async function* () {
            yield 'first';
            await new Promise((resolve) => setTimeout(resolve, 20));
            throw queryError();
          })(),
        ),
      ),
    );
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/thing`);
      await expect(response.text()).rejects.toThrow('terminated');
    } finally {
      await app.close();
    }
  });
});

describe('[error-replies] the refusals of the access check', () => {
  const user: ActorSource = {
    actorFor: () => Promise.resolve({ accountId: asAccountId('someone'), role: 'user' }),
  };
  const broken: ActorSource = { actorFor: () => Promise.reject(queryError()) };
  const person = '/people/00000000-0000-4000-8000-000000000000';

  it.each([
    ['not signed in', nobodySignedIn, '/mine', 401, 'Unauthorized', 'Sign in first'],
    ['not allowed', user, '/admin', 403, 'Forbidden', 'You may not do this'],
    ['no such person', user, person, 404, 'Not Found', 'Not found'],
    ['undeclared', user, '/mine?a=1', 400, 'Bad Request', 'This address takes no query fields'],
    ['failed', broken, '/mine', 500, 'Internal Server Error', 'Something went wrong'],
  ])('are as they were: %s', async (_name, source, url, statusCode, error, message) => {
    const { app } = setup(source);
    app.get('/mine', { config: { access: 'signed-in' } }, () => 'x');
    app.get('/admin', { config: { access: 'admin' } }, () => 'x');
    app.get('/people/:personId', { config: { access: { person: 'view' } } }, () => 'x');
    const response = await app.inject(url);
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual({ statusCode, error, message });
  });
});
