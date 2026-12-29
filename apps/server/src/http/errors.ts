import { STATUS_CODES } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest, FastifyServerOptions } from 'fastify';
import type { Logger } from '@unlisted/core';

/**
 * Every error reply that the server sends by itself, in words of its own. The text of an error can
 * hold SQL, a stored value, a secret or what the person sent, so it never reaches a reply or the log.
 *
 * A handler that has something useful to say sends that reply itself, as in
 * `reply.code(409).send({ ... })`. An error thrown with a `statusCode` keeps only the status.
 */
export interface ErrorReplies {
  /** For errors that Fastify meets before it knows the route. No hook runs for those. */
  readonly beforeRouting: NonNullable<FastifyServerOptions['frameworkErrors']>;
  /** Call it before any route or plug-in is added. */
  readonly install: (app: FastifyInstance) => void;
}

export function errorReplies(logger: Logger): ErrorReplies {
  const answer = (error: unknown, request: FastifyRequest, reply: FastifyReply): void => {
    useLastResort(request, reply, logger);
    const statusCode = statusOf(error);
    // Logged first, because sending the reply can throw.
    // Anything below 500 is about the request, not a fault of the server.
    if (statusCode >= 500) logger.error('A request failed', describe(error, request));
    for (const name of ABOUT_THE_ABANDONED_BODY) {
      reply.removeHeader(name);
      // A stream that failed has its headers here already.
      reply.raw.removeHeader(name);
    }
    reply
      .code(statusCode)
      .type(JSON_TYPE)
      // The route may have a response schema or a serializer that does not fit this reply.
      .serializer((body) => JSON.stringify(body))
      .send(replyBody(statusCode, statusCode === 400 ? explainInput(error) : undefined));
  };
  return {
    beforeRouting: answer,
    install: (app) => {
      app.setErrorHandler(answer);
      // Fastify's own answer repeats the whole address, and with it the query.
      app.setNotFoundHandler((_request, reply) => reply.code(404).send(replyBody(404)));
    },
  };
}

const JSON_TYPE = 'application/json; charset=utf-8';

const ABOUT_THE_ABANDONED_BODY = [
  'content-disposition',
  'content-encoding',
  'content-range',
  'etag',
  'last-modified',
  'location',
];

/**
 * If the error reply fails too, for example because a hook fails for every reply, Fastify falls back
 * to handlers of its own that send the error's message. They do it through `reply.send`, so from the
 * first error on, `send` writes a fixed reply past all hooks. The error reply itself is the one call
 * that still goes the normal way.
 */
function useLastResort(request: FastifyRequest, reply: FastifyReply, logger: Logger): void {
  const normalSend = reply.send.bind(reply);
  let isErrorReply = true;
  reply.send = (payload?: unknown) => {
    if (isErrorReply) {
      isErrorReply = false;
      return normalSend(payload);
    }
    if (reply.sent) return reply;
    const { raw } = reply;
    if (raw.headersSent) {
      raw.destroy();
    } else {
      // One of them may be what could not be sent.
      for (const name of raw.getHeaderNames()) raw.removeHeader(name);
      raw.writeHead(500, { 'content-type': JSON_TYPE }).end(JSON.stringify(replyBody(500)));
    }
    logger.error('An error reply could not be sent as usual', describe(payload, request));
    return reply;
  };
}

/** Where the access check refuses with the same status, the words are the same as well. */
const MESSAGES = new Map([
  [400, 'The request is not valid'],
  [401, 'Sign in first'],
  [403, 'You may not do this'],
  [404, 'Not found'],
  [413, 'The request is too large'],
  [414, 'The request is too large'],
  [415, 'This type of content is not accepted'],
  [429, 'Too many requests. Try again later'],
]);

function replyBody(statusCode: number, explanation?: string) {
  const usual = statusCode >= 500 ? 'Something went wrong' : 'The request was refused';
  return {
    statusCode,
    error: STATUS_CODES[statusCode] ?? 'Error',
    message: explanation ?? MESSAGES.get(statusCode) ?? usual,
  };
}

/**
 * Only `statusCode` counts, which Fastify and our own code set. Fastify would also use `status`, but
 * there libraries put what another server answered them, which says nothing about this request.
 */
function statusOf(error: unknown): number {
  if (!(error instanceof Error)) return 500;
  const statusCode = property(error, 'statusCode');
  return typeof statusCode === 'number' &&
    Number.isInteger(statusCode) &&
    statusCode >= 400 &&
    statusCode <= 599
    ? statusCode
    : 500;
}

const INPUT_PROBLEMS = new Map<unknown, string>([
  ['required', 'is missing'],
  ['minLength', 'is too short'],
  ['maxLength', 'is too long'],
  ['additionalProperties', 'has a field that is not accepted'],
]);

/**
 * Says what is wrong with input that does not fit the route's schema. It uses only names that the
 * schema itself holds: the validator's message and `instancePath` can repeat what the person sent.
 */
function explainInput(error: unknown): string | undefined {
  const validation = property(error, 'validation');
  if (property(error, 'code') !== 'FST_ERR_VALIDATION' || !Array.isArray(validation)) return;
  const first: unknown = validation[0];
  const names = namesIn(property(first, 'schemaPath'));
  const missing = property(property(first, 'params'), 'missingProperty');
  if (typeof missing === 'string') names.push(missing);

  const keyword = property(first, 'keyword');
  const problem = INPUT_PROBLEMS.get(keyword) ?? 'is not valid';
  if (names.length > 0) return `"${names.join('.')}" ${problem}`;
  return keyword === 'additionalProperties' ? `The request ${problem}` : undefined;
}

/** The field names in a path such as `#/properties/list/items/properties/size/type`. */
function namesIn(schemaPath: unknown): string[] {
  if (typeof schemaPath !== 'string') return [];
  const names: string[] = [];
  const parts = schemaPath.split('/').values();
  for (const part of parts) {
    // The next part is a name, whatever it says: a field can be called "properties" too.
    if (part === 'properties') names.push(parts.next().value ?? '');
    if (part === 'definitions' || part === '$defs') parts.next();
  }
  return names;
}

/** What the log may know about a failed request: the route's pattern, never the address itself. */
function describe(error: unknown, request: FastifyRequest) {
  return {
    method: request.method,
    route: request.routeOptions.url,
    error: error instanceof Error ? classOf(error) : typeof error,
    code: codeOf(error),
  };
}

/** Comes from the class itself. What is set on the error, such as `name`, can be anything. */
function classOf(error: Error): string {
  const type = property(Object.getPrototypeOf(error), 'constructor');
  return typeof type === 'function' ? type.name : 'Error';
}

/** Such as `ENOENT`, `FST_ERR_VALIDATION` or `23505`, which is how Postgres writes one. */
const CODE = /^(?:[A-Z][A-Z0-9_]*|[0-9A-Z]{5})$/;

/** Drizzle wraps the driver's error, so the code can be further down. */
function codeOf(error: unknown): string | undefined {
  let current = error;
  for (let depth = 0; depth < 5 && current instanceof Error; depth += 1) {
    const code = property(current, 'code');
    if (typeof code === 'string' && CODE.test(code)) return code;
    current = property(current, 'cause');
  }
  return undefined;
}

/** Undefined too if reading it throws, so that an odd error is still answered and logged. */
function property(value: unknown, name: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  try {
    return Reflect.get(value, name) as unknown;
  } catch {
    return undefined;
  }
}
