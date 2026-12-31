import { EventEmitter } from 'node:events';
import { connect } from 'node:net';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setImmediate as nextTurn, setTimeout as wait } from 'node:timers/promises';
import { describe, expect, it, vi } from 'vitest';
import {
  LogController,
  type FastifyRequest,
  type FastifySchema,
  type RouteHandlerMethod,
  type RouteShorthandOptions,
} from 'fastify';
import { ProblemError, asAccountId } from '@unlisted/core';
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
import { nobodySignedIn, type ActorSource } from './access/access-gate.js';
import { describeError } from './errors.js';

/** Stands for anything private: a stored value, SQL, a secret or what the person sent. */
const MARKER = 'made-up-private-value';

const open = { config: { access: 'public' } } as const;

/** The real app. Unless told otherwise, nobody is signed in. */
function setup(actorSource: ActorSource = nobodySignedIn, logger = new RecordingLogger()) {
  const config = loadConfig({
    BASE_URL: 'http://localhost:3000',
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });
  const app = buildApp(
    compose(config, {
      clock: new FakeClock(new Date('2026-12-29T01:02:03Z')),
      logger,
      ids: new SequentialIdGenerator(),
      timers: new FakeTimers(),
      jobRepository: new FakeJobRepository(),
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
  problemCode: 'APP-01',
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
        fields: {
          method: 'GET',
          route: '/thing/:id',
          error: 'MadeUpQueryError',
          code: '23505',
          problemCode: 'APP-01',
        },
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

describe('[error-replies] the description of an error for the log', () => {
  const request = { method: 'GET', routeOptions: { url: '/thing/:id' } } as FastifyRequest;
  const trap = (): never => {
    throw new Error(MARKER);
  };
  const withGetter = (name: string) =>
    Object.defineProperty(new MadeUpQueryError(MARKER), name, { get: trap });
  class Unnamed extends Error {
    static override get name(): string {
      return trap();
    }
  }
  class OddlyNamed extends Error {
    static override readonly name = { text: MARKER } as unknown as string;
  }
  let asked = 0;
  const unreadableLater = new Proxy(new Error(MARKER), {
    getPrototypeOf: () => (asked++ === 0 ? Error.prototype : trap()),
  });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();

  it.each<[string, unknown, string, string?]>([
    ['an error', queryError(), 'MadeUpQueryError', '23505'],
    ['a text', MARKER, 'string'],
    ['nothing', undefined, 'undefined'],
    ['null', null, 'object'],
    ['a symbol', Symbol(MARKER), 'symbol'],
    ['a function', trap, 'function'],
    ['an object without a class', Object.create(null), 'object'],
    [
      'an object with a getter that throws',
      {
        get code() {
          return trap();
        },
      },
      'object',
    ],
    ['a name that cannot be read', withGetter('name'), 'MadeUpQueryError'],
    ['a code that cannot be read', withGetter('code'), 'MadeUpQueryError'],
    ['a cause that cannot be read', withGetter('cause'), 'MadeUpQueryError'],
    ['a type that cannot be read', withGetter('constructor'), 'MadeUpQueryError'],
    ['a class whose name cannot be read', new Unnamed(MARKER), 'Error'],
    ['a class whose name is not a text', new OddlyNamed(MARKER), 'Error'],
    [
      'a proxy that fails for everything',
      new Proxy({}, { get: trap, getPrototypeOf: trap }),
      'object',
    ],
    ['a proxy that fails when asked again', unreadableLater, 'Error'],
    ['a proxy that was revoked', revoked.proxy, 'object'],
  ])('can be made of %s', (_name, thrown, error, code) => {
    const description = describeError(thrown, request);
    expect(description).toEqual({
      method: 'GET',
      route: '/thing/:id',
      error,
      code,
      problemCode: 'APP-01',
    });
    expect(JSON.stringify(description)).not.toContain(MARKER);
  });
});

describe('[error-replies] the length of what is logged about an error', () => {
  const request = { method: 'GET', routeOptions: { url: '/thing/:id' } } as FastifyRequest;
  const long = 'A'.repeat(1_000_000);

  it('is limited for the name of the class', () => {
    const LongName = { [long]: class extends Error {} }[long] ?? Error;
    expect(describeError(new LongName(), request).error).toBe('A'.repeat(64));
  });

  it('is limited for the code, where a longer text is not a code', () => {
    const withCode = (code: string, cause?: Error) =>
      Object.assign(new Error(MARKER, { cause }), { code });
    expect(describeError(withCode('A'.repeat(64)), request).code).toBe('A'.repeat(64));
    expect(describeError(withCode('A'.repeat(65)), request).code).toBeUndefined();
    expect(describeError(withCode(long, withCode('23505')), request).code).toBe('23505');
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
      problemCode: 'APP-01',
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

describe('[error-replies] a failure once the answer is on its way', () => {
  type Reply = Parameters<RouteHandlerMethod>[1];

  const refusal = () => Object.assign(new MadeUpQueryError(MARKER), { statusCode: 404 });

  /** Sends one part, and then fails. */
  const failing = (error: unknown = queryError()) =>
    Readable.from(
      (async function* () {
        yield 'first';
        await wait(20);
        throw error;
      })(),
    );
  /** Sends one part, and then stops without an error of its own. */
  const stopping = () => {
    const stream = new Readable({ read: () => undefined });
    stream.push('first');
    setTimeout(() => stream.destroy(), 20);
    return stream;
  };
  const endless = () =>
    Readable.from(
      (async function* () {
        for (;;) {
          yield 'part';
          await wait(5);
        }
      })(),
    );

  /** Asks over a real connection, as only that can break off. The body is undefined if it does. */
  async function ask(
    handler: RouteHandlerMethod,
    options: { method?: string; hook?: object } = {},
  ) {
    const { app, logger } = setup();
    app.get('/thing/:id', { ...open, ...options.hook }, handler);
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/thing/${MARKER}`, {
        method: options.method ?? 'GET',
        signal: AbortSignal.timeout(2_000),
      });
      const body = await response.text().catch((error: unknown) => {
        expect(error).toMatchObject({ message: 'terminated' });
        return undefined;
      });
      // Whatever would be logged a second time gets the time for it.
      await wait(50);
      expect(logger.contains(MARKER)).toBe(false);
      return { status: response.status, body, entries: logger.entries };
    } finally {
      app.server.closeAllConnections();
      await app.close();
    }
  }

  const entry = (message: string, fields: object = {}) => ({
    level: 'error',
    message,
    fields: {
      method: 'GET',
      route: '/thing/:id',
      error: 'MadeUpQueryError',
      code: '23505',
      problemCode: 'APP-01',
      ...fields,
    },
  });
  const brokenOff = 'An answer broke off halfway';
  const afterAnswer = 'A request failed after it was answered';
  const stopped = { error: 'Error', code: 'ERR_STREAM_PREMATURE_CLOSE' };

  const answersAndThrows: RouteHandlerMethod = (_request, reply) => {
    void reply.send('done');
    throw queryError();
  };
  const answersAndRejects: RouteHandlerMethod = async (_request, reply) => {
    void reply.send('done');
    await wait(5);
    throw queryError();
  };

  it.each<[string, () => unknown, object]>([
    ['fails', failing, {}],
    ['fails with a status for the person', () => failing(refusal()), { code: undefined }],
    ['stops too early', stopping, stopped],
    ['is a web stream that fails', () => Readable.toWeb(failing()), {}],
  ])('is logged once when a stream %s after its first part', async (_name, stream, fields) => {
    const { status, body, entries } = await ask((_request, reply) => reply.send(stream()));
    expect([status, body]).toEqual([200, undefined]);
    expect(entries).toEqual([entry(brokenOff, fields)]);
  });

  it('is logged when the answer to HEAD leaves out a stream that fails', async () => {
    const { status, entries } = await ask((_request, reply) => reply.send(failing()), {
      method: 'HEAD',
    });
    expect(status).toBe(200);
    expect(entries).toEqual([entry(afterAnswer, { method: 'HEAD' })]);
  });

  it.each<[string, RouteHandlerMethod]>([
    ['throws', answersAndThrows],
    ['rejects', answersAndRejects],
  ])('is logged once when a handler %s after it has answered', async (_name, handler) => {
    const { status, body, entries } = await ask(handler);
    expect([status, body]).toEqual([200, 'done']);
    expect(entries).toEqual([entry(afterAnswer)]);
  });

  it.each<[string, (reply: Reply) => Promise<unknown>, object]>([
    [
      'rejects while its stream is on its way',
      async (reply) => {
        void reply.send(endless());
        await wait(20);
        throw queryError();
      },
      {},
    ],
    [
      'writes a part itself and rejects with a status for the person',
      async (reply) => {
        reply.raw.writeHead(200).write('first');
        await wait(20);
        throw refusal();
      },
      { code: undefined },
    ],
    ['writes a stream itself that fails', (reply) => pipeline(failing(), reply.raw), {}],
    ['writes a stream itself that stops', (reply) => pipeline(stopping(), reply.raw), stopped],
  ])('is logged once when a handler %s', async (_name, handler, fields) => {
    const { status, body, entries } = await ask((_request, reply) => handler(reply));
    expect([status, body]).toEqual([200, undefined]);
    expect(entries).toEqual([entry('A request failed', fields)]);
  });

  /** Work of a route that has nothing to do with its answer, such as writing a file. */
  const ownWork = () =>
    pipeline(
      stopping(),
      new Writable({
        write: (_part, _encoding, done) => {
          done();
        },
      }),
    );

  /** What a stream gives when another one that feeds it stops too early. */
  const closedEarly = () => Object.assign(new Error(MARKER), { code: stopped.code });

  // The same code as when the person leaves, but the whole answer had arrived.
  it.each<[string, RouteHandlerMethod, { method?: string; hook?: object }]>([
    [
      'work that a handler goes on with',
      async (_request, reply) => {
        void reply.send('done');
        await ownWork();
      },
      {},
    ],
    ['work of a hook', () => 'done', { hook: { onResponse: ownWork } }],
    [
      'a stream that HEAD leaves out',
      (_request, reply) => reply.send(failing(closedEarly())),
      { method: 'HEAD' },
    ],
  ])('is logged when %s stops too early after the answer', async (_name, handler, options) => {
    const { status, body, entries } = await ask(handler, options);
    const method = options.method ?? 'GET';
    expect([status, body]).toEqual([200, method === 'HEAD' ? '' : 'done']);
    expect(entries).toEqual([entry(afterAnswer, { method, ...stopped })]);
  });

  it('is logged once, by the first error, when the handler of a broken stream rejects too', async () => {
    const { entries } = await ask(async (_request, reply) => {
      void reply.send(failing());
      await wait(40);
      throw new Error(MARKER);
    });
    expect(entries).toEqual([entry(brokenOff)]);
  });

  it('is logged once when a handler throws and also wrote too much', async () => {
    const { entries } = await ask(
      (_request, reply) => {
        // Large, so that it is still being sent when Node reports the second write.
        reply.raw.end('x'.repeat(5_000_000));
        reply.raw.write('more');
        throw queryError();
      },
      // Fastify listens for errors of the answer itself only for a route with a time limit or a hook.
      { hook: { handlerTimeout: 5_000 } },
    );
    expect(entries).toEqual([entry(afterAnswer)]);
  });

  it('does not cut off a complete answer that is still being sent', async () => {
    const whole = 'x'.repeat(5_000_000);
    const onError = (_request: unknown, reply: Reply) => {
      reply.raw.end(whole);
      return Promise.resolve();
    };
    const { status, body, entries } = await ask(throws(queryError()), { hook: { onError } });
    expect([status, body?.length]).toEqual([200, whole.length]);
    expect(entries).toEqual([entry('A request failed')]);
  });

  it('is not made up when a hook runs after an answer without a failure', async () => {
    const { body, entries } = await ask(() => 'done', {
      hook: { onResponse: () => Promise.resolve() },
    });
    expect([body, entries]).toEqual(['done', []]);
  });

  it('is logged once when a handler rejects before its stream has started', async () => {
    const { status, body, entries } = await ask((_request, reply) => {
      void reply.send(endless());
      return Promise.reject(queryError());
    });
    expect([status, JSON.parse(body ?? '')]).toEqual([500, wentWrong]);
    expect(entries).toEqual([entry('A request failed')]);
  });

  it('is logged when a hook fails after the answer, also after a failed request', async () => {
    const hook = { onResponse: () => Promise.reject(queryError()) };
    expect((await ask(() => 'done', { hook })).entries).toEqual([entry(afterAnswer)]);
    expect((await ask(throws(queryError()), { hook })).entries).toEqual([
      entry('A request failed'),
      entry(afterAnswer),
    ]);
  });

  /** Unlike `once` of Node, this does not fail when there is an error first. */
  const until = (source: EventEmitter, event: string) =>
    new Promise((resolve) => source.once(event, resolve));

  /** Waits for what is still to be logged, however slow the machine is. */
  const logged = (entries: readonly object[], expected: readonly object[]) =>
    vi.waitFor(
      () => {
        expect(entries).toEqual(expected);
      },
      { timeout: 3_000 },
    );

  const get = `GET /thing/${MARKER} HTTP/1.1\r\nhost: localhost\r\n\r\n`;
  const post =
    `POST /thing/${MARKER} HTTP/1.1\r\nhost: localhost\r\n` +
    'content-type: application/json\r\ncontent-length: 2\r\n\r\n""';
  /** The first part of an upload whose rest never comes. */
  const halfAnUpload =
    `POST /thing/${MARKER} HTTP/1.1\r\nhost: localhost\r\n` +
    `content-type: application/octet-stream\r\ncontent-length: 100000\r\n\r\n${MARKER}`;

  /**
   * Asks and leaves, before the answer or in the middle of it, and gives what is logged. With `resume`,
   * the person stays until the server cuts the connection.
   */
  async function leave(
    hook: object,
    handler: RouteHandlerMethod,
    when: 'before' | 'during' = 'before',
    {
      how = 'destroy',
      text = get,
    }: { how?: 'destroy' | 'resetAndDestroy' | 'resume'; text?: string } = {},
  ) {
    const { app, logger } = setup();
    let gone: Promise<unknown> = Promise.resolve();
    // Leaves the reading of an upload to the handler.
    app.addContentTypeParser('application/octet-stream', (_request, _upload, done) => {
      done(null, null);
    });
    app.route({
      ...open,
      ...hook,
      method: text.startsWith('POST') ? 'POST' : 'GET',
      url: '/thing/:id',
      handler(request, reply) {
        gone = until(request.raw, 'close');
        if (when === 'before') socket[how]();
        return handler.call(this, request, reply);
      },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const socket = connect(port, '127.0.0.1');
    socket.once('data', () => socket[how]());
    // The server may cut the connection first.
    socket.on('error', () => undefined);
    try {
      socket.write(text);
      await until(socket, 'close');
      await gone;
      return logger.entries;
    } finally {
      await app.close();
    }
  }

  const hookOfAbort = 'A hook for a request that broke off failed';
  const neverAnswers = () => new Promise(() => undefined);
  const neverAsked = () => 'never asked';

  it.each<[string, (request: unknown, done: (error: Error) => void) => unknown, object]>([
    ['rejects', () => Promise.reject(queryError()), {}],
    [
      'throws',
      () => {
        throw queryError();
      },
      {},
    ],
    [
      'reports an error',
      (_request, done) => {
        done(queryError());
      },
      {},
    ],
    // The same code as when the person leaves, but this is about the work of the hook.
    ['rejects because its own work stops too early', () => ownWork(), stopped],
    [
      'rejects with nothing',
      () => Promise.reject(undefined as unknown as Error),
      { error: 'FastifyError', code: 'FST_ERR_SEND_UNDEFINED_ERR' },
    ],
  ])('is logged once when an onRequestAbort hook %s', async (_name, onRequestAbort, fields) => {
    const entries = await leave({ onRequestAbort }, neverAnswers);
    await logged(entries, [entry(hookOfAbort, fields)]);
  });

  it('is logged next to that of an onRequestAbort hook, whichever comes first', async () => {
    const hook = { onRequestAbort: () => Promise.reject(new Error(MARKER)) };
    const ofHook = entry(hookOfAbort, { error: 'Error', code: undefined });
    const later = await leave(hook, async (request) => {
      await until(request.raw, 'close');
      throw queryError();
    });
    await logged(later, [ofHook, entry('A request failed')]);
    const { entries } = await ask((_request, reply) => reply.send(failing()), { hook });
    await logged(entries, [entry(brokenOff), ofHook]);
  });

  const ofTrailer = 'A trailer of an answer failed';

  type Trailer = (reply: Reply, payload: unknown, done: (error: Error) => void) => unknown;

  it.each<[string, Trailer, object]>([
    ['rejects', () => Promise.reject(queryError()), {}],
    [
      'reports an error',
      (_reply, _payload, done) => {
        done(queryError());
      },
      {},
    ],
    ['rejects because its own work stops too early', () => ownWork(), stopped],
  ])('is logged once when a trailer %s', async (_name, trailer, fields) => {
    for (const payload of [() => 'done', () => Readable.from(['done'])]) {
      const { status, body, entries } = await ask((_request, reply) =>
        reply.trailer('x-sum', trailer).send(payload()),
      );
      expect([status, body]).toEqual([200, 'done']);
      expect(entries).toEqual([entry(ofTrailer, fields)]);
    }
  });

  it('is logged next to that of a trailer', async () => {
    const { body, entries } = await ask(async (_request, reply) => {
      void reply.trailer('x-sum', () => Promise.reject(new Error(MARKER))).send('done');
      await until(reply.raw, 'finish');
      throw queryError();
    });
    expect(body).toBe('done');
    await logged(entries, [
      entry(ofTrailer, { error: 'Error', code: undefined }),
      entry(afterAnswer),
    ]);
  });

  const limited = { hook: { handlerTimeout: 100 } };
  const timedOut = { error: 'FastifyError', code: 'FST_ERR_HANDLER_TIMEOUT' };

  it.each<[string, (reply: Reply, request: FastifyRequest) => unknown]>([
    ['a stream', (reply) => reply.send(endless())],
    ['a web stream', (reply) => reply.send(Readable.toWeb(endless()))],
    [
      'a stream that listens to the limit',
      (reply, { signal }) =>
        reply.send(
          Readable.from(
            (async function* () {
              yield 'first';
              await wait(5_000, undefined, { signal });
            })(),
            { signal },
          ),
        ),
    ],
    ['a stream that the handler writes itself', (reply) => pipeline(endless(), reply.raw)],
    [
      'an answer that the handler never ends',
      (reply) => {
        reply.raw.writeHead(200).write('first');
        return new Promise(() => undefined);
      },
    ],
    [
      'an answer whose handler rejects at the limit',
      async (reply, { signal }) => {
        reply.raw.writeHead(200).write('first');
        await wait(5_000, undefined, { signal });
      },
    ],
  ])("is logged once when the route's time limit cuts off %s", async (_name, handler) => {
    const { status, body, entries } = await ask(
      (request, reply) => handler(reply, request),
      limited,
    );
    expect([status, body]).toEqual([200, undefined]);
    expect(entries).toEqual([entry(brokenOff, timedOut)]);
  });

  it('is logged once when the time limit cuts off a stream that a hook answers with', async () => {
    const preHandler = (_request: unknown, reply: Reply) => reply.send(endless());
    const hook = { ...limited.hook, preHandler };
    const { body, entries } = await ask(() => 'never asked', { hook });
    expect([body, entries]).toEqual([undefined, [entry(brokenOff, timedOut)]]);
  });

  it.each<[string, object, (reply: Reply) => unknown]>([
    ['before the answer has started', {}, () => undefined],
    [
      'before the answer has started and a hook delays it',
      { onError: () => wait(5) },
      () => undefined,
    ],
    [
      'before an answer with a trailer has started',
      {},
      (reply) => reply.trailer('x-sum', () => Promise.resolve('made-up')),
    ],
  ])('is logged once when the time limit passes %s', async (_name, hook, prepare) => {
    const handler: RouteHandlerMethod = async (_request, reply) => {
      prepare(reply);
      await until(reply.raw, 'finish');
      throw queryError();
    };
    const { status, entries } = await ask(handler, { hook: { ...limited.hook, ...hook } });
    expect(status).toBe(503);
    expect(entries).toEqual([entry('A request failed', timedOut)]);
  });

  it('is not made up when a handler ends its answer in time, or at the limit', async () => {
    const inTime = await ask((_request, reply) => reply.send(Readable.from(['done'])), limited);
    expect([inTime.body, inTime.entries]).toEqual(['done', []]);
    const atTheLimit = await ask((request, reply) => {
      request.signal.addEventListener('abort', () => reply.raw.end('done'));
      reply.raw.writeHead(200).flushHeaders();
      return new Promise(() => undefined);
    }, limited);
    expect([atTheLimit.body, atTheLimit.entries]).toEqual(['done', []]);
  });

  it('is not made up when a listener takes over the answer at the limit and ends it later', async () => {
    const { body, entries } = await ask((request, reply) => {
      request.signal.addEventListener('abort', () => {
        reply.hijack();
        setImmediate(() => reply.raw.end('last'));
      });
      reply.raw.writeHead(200).write('first ');
      return new Promise(() => undefined);
    }, limited);
    expect([body, entries]).toEqual(['first last', []]);
  });

  it('is not made up when the person leaves before the time limit', async () => {
    const handler: RouteHandlerMethod = (_request, reply) => reply.send(endless());
    expect(await leave({ handlerTimeout: 60_000 }, handler, 'during')).toEqual([]);
  });

  const answersFirst = async (_request: unknown, reply: Reply) => {
    void reply.send('done');
    await until(reply.raw, 'finish');
    throw queryError();
  };

  it('is logged once when a hook fails while the stream that it answers with is on its way', async () => {
    const preHandler = async (_request: unknown, reply: Reply) => {
      const stream = endless();
      void reply.send(stream);
      // By the second part, the first one has been sent.
      await until(stream, 'data');
      await until(stream, 'data');
      throw queryError();
    };
    const { status, body, entries } = await ask(neverAsked, { hook: { preHandler } });
    expect([status, body]).toEqual([200, undefined]);
    expect(entries).toEqual([entry('A request failed')]);
  });

  /** Work that stops when the signal says so, with the error that Node gives then. */
  const waitOn = (signal: AbortSignal) => wait(60_000, 'never', { signal });
  const aborted = { error: 'AbortError', code: 'ABORT_ERR' };

  type Work = (request: FastifyRequest, reply: Reply) => Promise<unknown>;

  /** Like `leave`, but gives what is logged by the time that Fastify knows how the work ended. */
  async function leaveAtWork(
    work: Work,
    {
      hook = {},
      when,
      ...options
    }: { hook?: object; when?: 'before' | 'during' } & Parameters<typeof leave>[3] = {},
  ) {
    const all: Promise<unknown>[] = [];
    const handler: RouteHandlerMethod = (request, reply) => {
      const working = work(request, reply);
      all.push(working);
      return working;
    };
    const entries = await leave(hook, handler, when, options);
    await Promise.allSettled(all);
    // Whatever follows from that comes before the next turn.
    await nextTurn();
    expect(JSON.stringify(entries)).not.toContain(MARKER);
    return { entries, asked: all.length };
  }

  it.each<[string, Work, object?]>([
    ['handler', ({ signal }) => waitOn(signal)],
    [
      'handler of a route with a time limit',
      ({ signal }) => waitOn(signal),
      { handlerTimeout: 60_000 },
    ],
    [
      'handler that also listens to another signal',
      ({ signal }) => waitOn(AbortSignal.any([signal, new AbortController().signal])),
    ],
    [
      'handler that passes the reason on to a controller of its own',
      ({ signal }) => {
        const own = new AbortController();
        signal.addEventListener('abort', () => {
          own.abort(signal.reason);
        });
        return waitOn(own.signal);
      },
    ],
    [
      'handler that throws the reason of the signal itself',
      async ({ raw, signal }) => {
        await until(raw, 'close');
        signal.throwIfAborted();
      },
    ],
  ])(
    'is not made up when the person leaves and the work of a %s stops for that',
    async (_name, work, hook = {}) => {
      for (const how of ['destroy', 'resetAndDestroy'] as const) {
        expect(await leaveAtWork(work, { hook, how })).toEqual({ entries: [], asked: 1 });
      }
    },
  );

  it.each<[string, Work]>([
    [
      'a stream',
      async ({ signal }, reply) => {
        const stream = Readable.from(
          (async function* () {
            yield 'first';
            await waitOn(signal);
          })(),
          { signal },
        );
        void reply.send(stream);
        await until(stream, 'close');
      },
    ],
    [
      'a trailer',
      ({ signal }, reply) =>
        new Promise((resolve) => {
          const trailer = () => {
            const working = waitOn(signal);
            void working.catch(() => {
              resolve(undefined);
            });
            return working;
          };
          void reply.trailer('x-sum', trailer).send('done');
        }),
    ],
  ])(
    'is not made up when the person leaves during an answer and %s stops for that',
    async (_name, work) => {
      for (const how of ['destroy', 'resetAndDestroy'] as const) {
        const { entries } = await leaveAtWork(work, { when: 'during', how });
        expect(entries).toEqual([]);
      }
    },
  );

  it('is not made up when the person leaves with a second request behind the first', async () => {
    // Node has not started on the second answer, so it does not call that one destroyed.
    for (const how of ['destroy', 'resetAndDestroy'] as const) {
      const work: Work = ({ signal }) => waitOn(signal);
      expect(await leaveAtWork(work, { text: get + get, how })).toEqual({ entries: [], asked: 2 });
    }
  });

  it.each<[string, Work, object]>([
    [
      'with another error',
      async ({ raw }) => {
        await until(raw, 'close');
        throw queryError();
      },
      {},
    ],
    [
      'with another error that the signal caused',
      async ({ raw, signal }) => {
        await until(raw, 'close');
        throw new MadeUpQueryError(MARKER, { cause: signal.reason });
      },
      { code: undefined },
    ],
    [
      'because it stopped its work itself',
      async ({ raw, signal }) => {
        await until(raw, 'close');
        expect(signal.aborted).toBe(true);
        await waitOn(AbortSignal.abort());
      },
      aborted,
    ],
  ])(
    'is logged once when a handler fails %s after the person left',
    async (_name, work, fields) => {
      const { entries } = await leaveAtWork(work);
      expect(entries).toEqual([entry('A request failed', fields)]);
    },
  );

  const connectionError = () =>
    Object.assign(new Error(MARKER), { code: 'ECONNRESET', syscall: 'read' });

  it.each<[string, Work]>([
    [
      'the answer',
      ({ signal }, reply) => {
        reply.raw.destroy();
        return waitOn(signal);
      },
    ],
    [
      'the answer because another connection broke',
      ({ signal }, reply) => {
        reply.raw.destroy(connectionError());
        return waitOn(signal);
      },
    ],
    [
      'the request because another connection broke',
      ({ raw, signal }) => {
        raw.destroy(connectionError());
        return waitOn(signal);
      },
    ],
  ])('is logged once when it is the handler that breaks off %s', async (_name, work) => {
    const { entries } = await leaveAtWork(work, { when: 'during' });
    expect(entries).toEqual([entry('A request failed', aborted)]);
  });

  // The access check refuses a body on a route that declares none. This one hands over no fields.
  const upload = { hook: { schema: { body: { type: 'null' } } }, text: halfAnUpload };
  /** Takes in a part at a time, and never fails by itself. */
  const store = () =>
    new Writable({
      write: (_part, _encoding, done) => {
        done();
      },
    });

  it.each<[string, Work, 'before' | 'during']>([
    [
      'reads it part by part',
      async ({ raw }) => {
        const parts: unknown[] = [];
        for await (const part of raw) parts.push(part);
        return parts.length;
      },
      'before',
    ],
    ['passes it on', ({ raw }) => pipeline(raw, store()), 'before'],
    [
      'has started its answer',
      ({ raw }, reply) => {
        reply.raw.writeHead(200).write('first');
        return pipeline(raw, store());
      },
      'during',
    ],
    [
      'answers with what it reads',
      ({ raw }, reply) => {
        reply.raw.writeHead(200);
        return pipeline(raw, reply.raw);
      },
      'during',
    ],
  ])(
    'is not made up when the person leaves halfway through an upload and the handler %s',
    async (_name, work, when) => {
      for (const how of ['destroy', 'resetAndDestroy'] as const) {
        const left = await leaveAtWork(work, { ...upload, when, how });
        expect(left).toEqual({ entries: [], asked: 1 });
      }
    },
  );

  const systemError = (code: string) => Object.assign(new Error(MARKER), { code, syscall: 'read' });
  const answers: [string, (reply: Reply) => Promise<unknown>, string][] = [
    [
      'gives a stream to Fastify',
      (reply) => {
        const stream = endless();
        void reply.send(stream);
        return until(stream, 'close');
      },
      brokenOff,
    ],
    ['writes a stream itself', (reply) => pipeline(endless(), reply.raw), 'A request failed'],
  ];

  it.each(answers)(
    'is logged once when the app cuts the connection in the middle of an answer that %s',
    async (_name, answer, message) => {
      for (const error of [systemError('ENOSPC'), queryError(), undefined]) {
        const { status, body, entries } = await ask(({ raw }, reply) => {
          setTimeout(() => raw.socket.destroy(error), 20);
          return answer(reply);
        });
        expect([status, body]).toEqual([200, undefined]);
        expect(entries).toEqual([entry(message, stopped)]);
      }
    },
  );

  it.each(answers)(
    'is not made up when the person leaves in the middle of an answer that %s',
    async (_name, answer) => {
      for (const how of ['destroy', 'resetAndDestroy'] as const) {
        const work: Work = (_request, reply) => answer(reply);
        const { entries } = await leaveAtWork(work, { when: 'during', how });
        expect(entries).toEqual([]);
      }
    },
  );

  it('is logged once when work stops too early after the whole answer, and the person has left', async () => {
    let isFirst = true;
    const work: Work = async ({ raw, signal }, reply) => {
      // The second request keeps the server from closing the connection before the person does.
      if (!isFirst) return waitOn(signal);
      isFirst = false;
      const left = until(raw.socket, 'close');
      void reply.send('done');
      await left;
      return ownWork();
    };
    const { entries, asked } = await leaveAtWork(work, { when: 'during', text: get + get });
    expect([asked, entries]).toEqual([2, [entry(afterAnswer, stopped)]]);
  });

  // Node destroys the socket like this when the system says that the connection is lost.
  it.each(['ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH'])(
    'is not made up when the network is lost with %s',
    async (code) => {
      const losing =
        (work: Work): Work =>
        (request, reply) => {
          setTimeout(() => request.raw.socket.destroy(systemError(code)), 20);
          return work(request, reply);
        };
      const waiting = losing(({ signal }, reply) => {
        reply.raw.writeHead(200).flushHeaders();
        return waitOn(signal);
      });
      expect((await leaveAtWork(waiting, { how: 'resume' })).entries).toEqual([]);
      const reading = losing(({ raw }) => pipeline(raw, store()));
      expect((await leaveAtWork(reading, { ...upload, how: 'resume' })).entries).toEqual([]);
      for (const [, answer] of answers) {
        const answering = losing((_request, reply) => answer(reply));
        expect((await leaveAtWork(answering, { how: 'resume' })).entries).toEqual([]);
      }
    },
  );

  const hungUp = { error: 'Error', code: 'ECONNRESET' };

  it.each<[string, Work, 'before' | 'during', object]>([
    [
      'with another error after the person left',
      async ({ raw }) => {
        await until(raw, 'close');
        throw queryError();
      },
      'before',
      {},
    ],
    [
      'with an error like that of leaving, about another connection',
      async ({ raw }) => {
        await until(raw, 'close');
        throw connectionError();
      },
      'before',
      hungUp,
    ],
    [
      'because the place that it writes to broke',
      ({ raw }, reply) => {
        reply.raw.writeHead(200).write('first');
        const broken = new Writable({
          write: (_part, _encoding, done) => {
            done(connectionError());
          },
        });
        return pipeline(raw, broken);
      },
      'during',
      hungUp,
    ],
    [
      'because it cuts the connection itself',
      ({ raw }) => {
        const reading = pipeline(raw, store());
        raw.socket.destroy();
        return reading;
      },
      'during',
      hungUp,
    ],
    [
      'because it cuts the connection when the disk is full',
      ({ raw }) => {
        const reading = pipeline(raw, store());
        const full = Object.assign(new Error(MARKER), { code: 'ENOSPC', syscall: 'write' });
        raw.socket.destroy(full);
        return reading;
      },
      'during',
      hungUp,
    ],
    [
      'because it cuts the connection with the error of a client that lost its server',
      ({ raw }) => {
        const reading = pipeline(raw, store());
        raw.socket.destroy(Object.assign(new Error(MARKER), { code: 'ECONNRESET' }));
        return reading;
      },
      'during',
      hungUp,
    ],
    [
      'because the place that it writes to closed too early, and the person leaves meanwhile',
      async ({ raw }, reply) => {
        const left = until(reply.raw, 'close');
        reply.raw.writeHead(200).write('first');
        const closing = new Writable({
          write: () => {
            closing.destroy();
          },
        });
        try {
          await pipeline(raw, closing);
        } finally {
          await left;
        }
      },
      'during',
      stopped,
    ],
    [
      'because it breaks off the request over another connection',
      ({ raw }) => {
        const reading = pipeline(raw, store());
        raw.destroy(connectionError());
        return reading;
      },
      'during',
      hungUp,
    ],
    [
      'because it breaks off the answer over another connection',
      ({ raw }, reply) => {
        const reading = pipeline(raw, store());
        reply.raw.destroy(connectionError());
        return reading;
      },
      'during',
      hungUp,
    ],
  ])(
    'is logged once when a handler that reads an upload fails %s',
    async (_name, work, when, fields) => {
      const { entries, asked } = await leaveAtWork(work, { ...upload, when });
      expect(asked).toBe(1);
      expect(entries).toEqual([entry('A request failed', { method: 'POST', ...fields })]);
    },
  );

  it.each<[string, (signal: AbortSignal) => unknown, object]>([
    [
      'the reason of the signal',
      (signal) => {
        throw signal.reason;
      },
      timedOut,
    ],
    ['the error of the work', waitOn, aborted],
  ])(
    'is logged as %s when a time limit stops the work and the person leaves later',
    async (_name, fail, fields) => {
      const work: Work = async ({ raw, signal }, reply) => {
        const closed = until(raw, 'close');
        signal.addEventListener('abort', () => {
          reply.hijack();
          reply.raw.writeHead(200).write('first');
        });
        await closed;
        return fail(signal);
      };
      const { entries } = await leaveAtWork(work, { hook: { handlerTimeout: 20 }, when: 'during' });
      expect(entries).toEqual([entry(afterAnswer, fields)]);
    },
  );

  // Once Fastify has read the body, it aborts a signal that is in use, although the person is still there.
  it('is logged once when that stops the work of a request with a body', async () => {
    const hook = { schema: { body: { type: 'string' } } };
    const { app, logger } = setup();
    app.post('/thing/:id', { ...open, ...hook }, ({ signal }) => waitOn(signal));
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      const response = await fetch(`${address}/thing/${MARKER}`, {
        method: 'POST',
        body: 'made-up',
      });
      expect([response.status, await response.json()]).toEqual([500, wentWrong]);
    } finally {
      app.server.closeAllConnections();
      await app.close();
    }
    expect(logger.entries).toEqual([entry('A request failed', { method: 'POST', ...aborted })]);

    const { entries } = await leaveAtWork(
      async ({ raw, signal }) => {
        const left = until(raw.socket, 'close');
        try {
          return await waitOn(signal);
        } finally {
          await left;
        }
      },
      { hook, text: post },
    );
    expect(entries).toEqual([entry('A request failed', { method: 'POST', ...aborted })]);
  });

  it('is logged once when a handler goes on after its answer and the signal stops it', async () => {
    const { body, entries } = await ask(async ({ signal }, reply) => {
      void reply.send('done');
      await waitOn(signal);
    });
    expect(body).toBe('done');
    await logged(entries, [entry(afterAnswer, aborted)]);
  });

  // The signal aborts when the hook runs, so the clean-up that it is for never happens.
  it('is logged once when an onRequestAbort hook waits on a signal that was in use', async () => {
    const onRequestAbort = ({ signal }: FastifyRequest) => waitOn(signal);
    const entries = await leave({ onRequestAbort }, ({ signal }) => {
      expect(signal.aborted).toBe(false);
      return neverAnswers();
    });
    await logged(entries, [entry(hookOfAbort, aborted)]);
  });

  it('is logged next to that of an onResponse hook, whichever comes first', async () => {
    const ran = new EventEmitter();
    const onResponse = () => {
      ran.emit('hook');
      return Promise.reject(new Error(MARKER));
    };
    const ofHook = entry(afterAnswer, { error: 'Error', code: undefined });
    const later = await ask(
      async (_request, reply) => {
        const hookRan = until(ran, 'hook');
        void reply.send('done');
        await hookRan;
        // By the next turn, Fastify has reported the hook.
        await nextTurn();
        throw queryError();
      },
      { hook: { onResponse } },
    );
    await logged(later.entries, [ofHook, entry(afterAnswer)]);
    const { entries } = await ask(answersAndThrows, { hook: { onResponse } });
    await logged(entries, [entry(afterAnswer), ofHook]);
  });

  /** Starts the server with this hook, and gives what is logged once the hook after it has run. */
  async function listenWith(onListen: () => unknown, logger = new RecordingLogger()) {
    const { app } = setup(nobodySignedIn, logger);
    const nextRan = new Promise<void>((resolve) => {
      app.addHook('onListen', () => onListen() as undefined);
      app.addHook('onListen', (done) => {
        resolve();
        done();
      });
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      await nextRan;
      expect((await fetch(`${address}/healthz`)).status).toBe(200);
    } finally {
      app.server.closeAllConnections();
      await app.close();
    }
    return logger.entries;
  }

  const throwsQueryError = () => {
    throw queryError();
  };

  it.each<[string, () => unknown]>([
    ['rejects', () => Promise.reject(queryError())],
    ['throws', throwsQueryError],
  ])('is logged once, by its kind only, when an onListen hook %s', async (_name, onListen) => {
    const fields = { error: 'MadeUpQueryError', code: '23505', problemCode: 'APP-01' };
    const message = 'A hook for the start of the server failed';
    expect(await listenWith(onListen)).toEqual([{ level: 'error', message, fields }]);
  });

  it('does no harm when the log line for an onListen hook cannot be written', async () => {
    const logger = new RecordingLogger();
    const write = vi.spyOn(logger, 'error').mockImplementation(() => {
      throw new Error(MARKER);
    });
    await listenWith(throwsQueryError, logger);
    expect(write).toHaveBeenCalledTimes(1);
  });

  // Fastify tells nobody about these. If one of them starts to be logged, Fastify has changed:
  // take it off the list in the comment on `ErrorReplies`.
  it.each<[string, object, RouteHandlerMethod, number, object[]]>([
    ['onRequest hook that has answered', { onRequest: answersFirst }, neverAsked, 200, []],
    ['preParsing hook that has answered', { preParsing: answersFirst }, neverAsked, 200, []],
    ['preValidation hook that has answered', { preValidation: answersFirst }, neverAsked, 200, []],
    ['preHandler hook that has answered', { preHandler: answersFirst }, neverAsked, 200, []],
    [
      'onError hook',
      { onError: () => Promise.reject(new Error(MARKER)) },
      throws(queryError()),
      500,
      [entry('A request failed')],
    ],
  ])(
    'is not logged yet when it is that of an %s',
    async (_name, hook, handler, status, entries) => {
      const answer = await ask(handler, { hook });
      expect([answer.status, answer.entries]).toEqual([status, entries]);
    },
  );

  it('is not logged yet when an onRequestAbort hook throws nothing', async () => {
    const nothing: unknown = undefined;
    const onRequestAbort = vi.fn(() => {
      throw nothing;
    });
    expect(await leave({ onRequestAbort }, neverAnswers)).toEqual([]);
    expect(onRequestAbort).toHaveBeenCalledTimes(1);
  });

  it('is not logged yet when an onResponse or onListen hook fails with nothing', async () => {
    const nothing: unknown = undefined;
    const throwsNothing = vi.fn(() => {
      throw nothing;
    });
    const { body, entries } = await ask(() => 'done', { hook: { onResponse: throwsNothing } });
    expect([body, entries]).toEqual(['done', []]);
    expect(await listenWith(throwsNothing)).toEqual([]);
    expect(throwsNothing).toHaveBeenCalledTimes(2);
    expect(await listenWith(() => Promise.reject(nothing as Error))).toEqual([]);
  });

  it('is not logged yet when a trailer rejects with nothing', async () => {
    const trailer = vi.fn(() => Promise.reject(undefined as unknown as Error));
    const { body, entries } = await ask((_request, reply) =>
      reply.trailer('x-sum', trailer).send('done'),
    );
    expect([body, entries]).toEqual(['done', []]);
    expect(trailer).toHaveBeenCalledTimes(1);
  });

  it('is not logged yet when it is that of an onTimeout hook', async () => {
    const ran = new EventEmitter();
    const hook = {
      onTimeout: () => {
        ran.emit('hook');
        return Promise.reject(queryError());
      },
    };
    const { app, logger } = setup();
    let hookRan: Promise<unknown> | undefined;
    app.get('/thing', { ...open, ...hook }, async (request) => {
      hookRan = until(ran, 'hook');
      request.raw.socket.setTimeout(20);
      await hookRan;
    });
    const address = await app.listen({ host: '127.0.0.1', port: 0 });
    try {
      await expect(fetch(`${address}/thing`)).rejects.toThrow('fetch failed');
      expect(hookRan).toBeDefined();
      await hookRan;
    } finally {
      await app.close();
    }
    expect(logger.entries).toEqual([]);
  });

  // The tests above cannot see a failure that a later Fastify reports in a new way, because nothing
  // here would listen. If this one fails, see whether `FailuresAfterSending` needs the new method.
  it('reaches us from Fastify only through the methods that we know', () => {
    const methods = Object.getOwnPropertyNames(LogController.prototype);
    expect(methods.sort()).toEqual([
      'clientError',
      'constructor',
      'defaultErrorLog',
      'fourOhFourFallback',
      'headStreamError',
      'headersAlreadySent',
      'incomingRequest',
      'isLogDisabled',
      'notFoundInNotFoundHandler',
      'onListenHookError',
      'onRequestAbortError',
      'promiseRejectedAfterSent',
      'replyAlreadySent',
      'replyThenRejection',
      'requestCompleted',
      'routeNotFound',
      'serializerError',
      'serverListening',
      'serviceUnavailable',
      'streamError',
      'streamHeadersAlreadySent',
      'streamPayloadNotClosable',
      'trailerError',
      'writeHeadError',
    ]);
  });

  it('is none when a time limit passes for a request with a body, where Fastify drops it', async () => {
    const { app, logger } = setup();
    const schema = { body: { type: 'string' } };
    const limit = 20;
    app.post('/thing', { ...open, schema, handlerTimeout: limit }, async () => {
      // Started after the limit and no shorter, so it cannot end first.
      await wait(limit + 1);
      return 'done';
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as { port: number };
    const socket = connect(port, '127.0.0.1').setEncoding('utf8');
    try {
      // In one piece, so that the limit cannot pass before the body is there.
      socket.write(
        'POST /thing HTTP/1.1\r\nhost: localhost\r\nconnection: close\r\n' +
          'content-type: application/json\r\ncontent-length: 2\r\n\r\n""',
      );
      const answer = (await socket.toArray()).join('');
      expect(answer).toMatch(/^HTTP\/1\.1 200 OK\r\n[^]*done$/);
    } finally {
      await app.close();
    }
    expect(logger.entries).toEqual([]);
  });

  it.each<[string, (reply: Reply) => unknown]>([
    ['during a stream', (reply) => reply.send(endless())],
    ['during a web stream', (reply) => reply.send(Readable.toWeb(endless()))],
    [
      'before the first part of a stream',
      (reply) => reply.send(new Readable({ read: () => undefined })),
    ],
    ['while a handler writes a stream itself', (reply) => pipeline(endless(), reply.raw)],
  ])('is no error when the person leaves %s', async (_name, handler) => {
    // After a request with a body, Node does not call the request aborted.
    for (const method of ['GET', 'POST'] as const) {
      for (const leave of ['destroy', 'resetAndDestroy'] as const) {
        const { app, logger } = setup();
        const schema = method === 'POST' ? { body: { type: 'string' } } : {};
        let closed = Promise.resolve();
        app.route({
          ...open,
          method,
          url: '/thing',
          schema,
          handler: (_request, reply) => {
            closed = new Promise((resolve) => reply.raw.once('close', resolve));
            setTimeout(() => socket[leave](), 20);
            return handler(reply);
          },
        });
        await app.listen({ host: '127.0.0.1', port: 0 });
        const { port } = app.server.address() as { port: number };
        const socket = connect(port, '127.0.0.1').resume();
        const body =
          method === 'POST'
            ? 'content-type: application/json\r\ncontent-length: 2\r\n\r\n""'
            : '\r\n';
        socket.write(`${method} /thing HTTP/1.1\r\nhost: localhost\r\n${body}`);
        await new Promise((resolve) => socket.once('close', resolve));
        await closed;
        await wait(30);
        expect(logger.entries).toEqual([]);
        await app.close();
      }
    }
  });

  it.each<[string, RouteHandlerMethod, number, string | undefined]>([
    ['before the answer', throws(Object.assign(queryError(), { statusCode: 503 })), 503, undefined],
    ['of a stream', (_request, reply) => reply.send(failing()), 200, 'cut'],
    ['after part of the answer', (_request, reply) => pipeline(failing(), reply.raw), 200, 'cut'],
    ['thrown after the answer', answersAndThrows, 200, 'done'],
    ['rejected after the answer', answersAndRejects, 200, 'done'],
  ])(
    'does no harm when the log line for an error %s cannot be written',
    async (_name, handler, status, expected) => {
      const { app, logger } = setup();
      const write = vi.spyOn(logger, 'error').mockImplementation(() => {
        throw new Error(MARKER);
      });
      app.get('/thing', open, handler);
      const address = await app.listen({ host: '127.0.0.1', port: 0 });
      try {
        const response = await fetch(`${address}/thing`, { signal: AbortSignal.timeout(2_000) });
        const body = await response.text().catch(() => 'cut');
        await wait(30);
        expect(response.status).toBe(status);
        if (expected === undefined) expect(body).toContain('Something went wrong');
        else expect(body).toBe(expected);
        expect(write).toHaveBeenCalledTimes(1);
        // An exception that nobody caught would also fail this whole test run.
        expect((await fetch(`${address}/healthz`)).status).toBe(200);
      } finally {
        app.server.closeAllConnections();
        await app.close();
      }
    },
  );

  it('still answers and logs an error that throws whenever it is looked at', async () => {
    const trap = (): never => {
      throw odd;
    };
    const odd: unknown = new Proxy(new Error(MARKER), { get: trap, getPrototypeOf: trap });
    const { response, logger } = await answerOf(() => Promise.reject(odd as Error));
    expect(response.json()).toEqual(wentWrong);
    expect(logger.entries).toEqual([
      entry('A request failed', { error: 'object', code: undefined }),
    ]);
  });
});

describe('[error-replies] the refusals of the access check', () => {
  const user: ActorSource = {
    actorFor: () => Promise.resolve({ accountId: asAccountId('someone'), role: 'user' }),
  };
  const broken: ActorSource = { actorFor: () => Promise.reject(queryError()) };
  const person = '/people/00000000-0000-4000-8000-000000000000';

  it.each<[string, ActorSource, string, number, string, string, object?]>([
    ['not signed in', nobodySignedIn, '/mine', 401, 'Unauthorized', 'Sign in first'],
    ['not allowed', user, '/admin', 403, 'Forbidden', 'You may not do this'],
    ['no such person', user, person, 404, 'Not Found', 'Not found'],
    ['undeclared', user, '/mine?a=1', 400, 'Bad Request', 'This address takes no query fields'],
    ['failed', broken, '/mine', 500, 'Internal Server Error', 'Something went wrong', wentWrong],
  ])('are as they were: %s', async (_name, source, url, statusCode, error, message, more) => {
    const { app } = setup(source);
    app.get('/mine', { config: { access: 'signed-in' } }, () => 'x');
    app.get('/admin', { config: { access: 'admin' } }, () => 'x');
    app.get('/people/:personId', { config: { access: { person: 'view' } } }, () => 'x');
    const response = await app.inject(url);
    expect(response.statusCode).toBe(statusCode);
    expect(response.json()).toEqual({ ...more, statusCode, error, message });
  });
});

describe('[error-codes] a failure while the server answers', () => {
  /** Has a code of its own. Its message is for the log of a start, not for an answer. */
  const problem = (statusCode?: number) =>
    Object.assign(new ProblemError('START-07', MARKER), { statusCode });
  const someone: ActorSource = {
    actorFor: () => Promise.resolve({ accountId: asAccountId('someone'), role: 'user' }),
  };
  const signedIn = { config: { access: 'signed-in' } } as const;

  /** What the person and the log get to know. The status and the other words never change. */
  async function codesOf(
    source: ActorSource,
    route: RouteShorthandOptions,
    handler: RouteHandlerMethod,
  ) {
    const { app, logger } = setup(source);
    app.get('/thing', route, handler);
    const response = await app.inject('/thing');
    expect(everythingIn(response)).not.toContain(MARKER);
    expect(logger.contains(MARKER)).toBe(false);
    const { problemCode, ...rest } = response.json<Record<string, unknown>>();
    return {
      status: response.statusCode,
      rest,
      answer: problemCode,
      log: logger.entries.map(({ fields }) => fields['problemCode']),
    };
  }
  const { problemCode: _, ...usual } = wentWrong;

  it('has the same code in the answer and in the log for somebody who is signed in', async () => {
    const seen = await codesOf(someone, signedIn, throws(problem()));
    expect(seen).toEqual({ status: 500, rest: usual, answer: 'START-07', log: ['START-07'] });
  });

  it('has the general code when nobody foresaw it', async () => {
    const seen = await codesOf(someone, signedIn, throws(queryError()));
    expect(seen).toEqual({ status: 500, rest: usual, answer: 'APP-01', log: ['APP-01'] });
  });

  it.each([
    ['is not signed in', nobodySignedIn],
    // The app does not look up who asks for a public address.
    ['may be signed in, at an address that is open to anybody', someone],
  ])('has its own code only in the log for somebody who %s', async (_who, source) => {
    const seen = await codesOf(source, open, throws(problem()));
    expect(seen).toEqual({ status: 500, rest: usual, answer: 'APP-01', log: ['START-07'] });
  });

  it('has a code also with another status that says that the server failed', async () => {
    const seen = await codesOf(someone, signedIn, throws(problem(503)));
    expect(seen).toMatchObject({ status: 503, answer: 'START-07', log: ['START-07'] });
  });

  it.each([400, 401, 403, 404, 409, 413, 429, 499])(
    'has none when the answer is about the request, as with %i',
    async (status) => {
      const seen = await codesOf(someone, signedIn, throws(problem(status)));
      expect(seen).toMatchObject({ status, answer: undefined, log: [] });
      expect(Object.keys(seen.rest)).toEqual(['statusCode', 'error', 'message']);
    },
  );

  it.each([
    ['somebody who is signed in', someone, signedIn, 'START-07'],
    ['anybody else', nobodySignedIn, open, 'APP-01'],
  ])(
    'has a code also when every answer fails, the error reply included, for %s',
    async (_who, source, route, answer) => {
      for (const statusCode of [undefined, 400]) {
        const onSend = () => Promise.reject(problem(statusCode));
        const seen = await codesOf(source, { ...route, onSend }, () => 'x');
        expect(seen).toMatchObject({ status: 500, rest: usual, answer });
        expect(seen.log.at(-1)).toBe('START-07');
      }
    },
  );

  it('has its code in the log when it is too late for an answer', async () => {
    const seen = async (handler: RouteHandlerMethod) => {
      const { app, logger } = setup(someone);
      app.get('/thing', signedIn, handler);
      await app.inject('/thing');
      return logger.entries.map(({ message, fields }) => [message, fields['problemCode']]);
    };
    const rejects: RouteHandlerMethod = async (_request, reply) => {
      await reply.send('done');
      throw problem();
    };
    expect(await seen(rejects)).toEqual([['A request failed after it was answered', 'START-07']]);
  });

  it('has its code in the log when it belongs to no request', async () => {
    const { app, logger } = setup();
    app.addHook('onListen', () => Promise.reject(problem()));
    await app.listen({ host: '127.0.0.1', port: 0 });
    await app.close();
    expect(logger.entries).toMatchObject([
      { message: 'A hook for the start of the server failed', fields: { problemCode: 'START-07' } },
    ]);
  });
});
