import { STATUS_CODES } from 'node:http';
import {
  LogController,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from 'fastify';
import {
  describeError as describe,
  problemCodeOf,
  type Logger,
  type ProblemCode,
} from '@unlisted/core';
import type { SecurityHeaders } from './security-headers.js';

/**
 * Every error reply that the server sends by itself, in words of its own. The text of an error can
 * hold SQL, a stored value, a secret or what the person sent, so it never reaches a reply or the log.
 *
 * A handler that has something useful to say sends that reply itself, as in
 * `reply.code(409).send({ ... })`. An error thrown with a `statusCode` keeps only the status.
 *
 * A reply from here that says that the server failed has a code to look up, and so has its entry in the
 * log: see `problemCodeFor`. A request that comes while the server stops does not get here: Fastify
 * answers it with 503, and there is no code and no entry.
 *
 * A request that fails through a fault of the server is logged, and so is an `onListen` hook that
 * fails, except for the failures in the two lists below. The app has none of them today. Whoever adds
 * one must catch its errors and log them, by what `describeError` gives and nothing else.
 *
 * Fastify tells nobody about these. The tests notice if that changes, but not if a later Fastify
 * starts to drop something else:
 *
 * - an `onError` or `onTimeout` hook that fails
 * - an `onRequest`, `preParsing`, `preValidation` or `preHandler` hook that fails when its answer has
 *   already ended
 * - an `onRequestAbort`, `onResponse` or `onListen` hook that throws nothing, as in
 *   `throw undefined`
 * - an `onListen` hook or a trailer that rejects with nothing. The trailer also sends the word
 *   "undefined"
 *
 * Fastify does report these, but they look as if the person had left, so we drop them. No test holds
 * that:
 *
 * - work that stops because a handler of ours cut the connection, when that handler passed on the
 *   error of another connection that was lost: see `closedFromOutside`
 * - a stream of our own that stops too early, if the person leaves before the handler has failed with
 *   its error: see `personLeft`
 *
 * Work that waits on `request.signal`, or reads an upload as a stream from `request.raw`, and stops
 * because the person left has not failed, so that is not logged either. But the person leaving is
 * logged as a failure if the handler hides that it is the cause. So let the error of an upload through
 * as it is and not inside another one, and pass the reason on to an `AbortController` of your own, as
 * in `own.abort(signal.reason)`.
 *
 * Also know this before you use one of these:
 *
 * - A trailer can stop the whole server: if it throws after a stream, or gives a value that no header
 *   can hold, nothing catches that. Let it reject with an error, or report one.
 * - Once Fastify has read the body of a request, a `handlerTimeout` no longer passes, `onRequestAbort`
 *   hooks no longer run, and `request.signal` no longer says whether the person is there. It aborts
 *   although they are, if the route has a time limit or if a hook or the handler asked for the
 *   signal straight away. If it is first asked for later, it never aborts.
 * - An `onRequestAbort` hook must not wait on `request.signal`. If that was in use, it aborts right
 *   then, and the work of the hook with it. If not, it never aborts.
 */
export interface ErrorReplies {
  /** For errors that Fastify meets before it knows the route. No hook runs for those. */
  readonly beforeRouting: NonNullable<FastifyServerOptions['frameworkErrors']>;
  /** For errors that Fastify meets when the answer is already on its way. */
  readonly afterSending: LogController;
  /** Call it before any route or plug-in is added. */
  readonly install: (app: FastifyInstance) => void;
}

/** `headers` go with every reply that no hook can reach. */
export function errorReplies(logger: Logger, headers: SecurityHeaders): ErrorReplies {
  const log = failureLog(logger);
  const answer = (error: unknown, request: FastifyRequest, reply: FastifyReply): void => {
    if (reply.raw.headersSent) {
      // Too late for a reply, whatever the status.
      log.once('A request failed', error, request, reply);
      // Cutting the connection shows that a part is missing. An answer that ended may still be on
      // its way, and is complete.
      if (!reply.raw.writableEnded) reply.raw.destroy();
      return;
    }
    useLastResort(request, reply, log, headers);
    const statusCode = statusOf(error);
    // Logged first, because sending the reply can throw.
    // Anything below 500 is about the request, not a fault of the server.
    if (statusCode >= 500) log.once('A request failed', error, request, reply);
    for (const name of ABOUT_THE_ABANDONED_BODY) {
      reply.removeHeader(name);
      // A stream that failed has its headers here already.
      reply.raw.removeHeader(name);
    }
    asPlainJson(reply.code(statusCode)).send(
      statusCode >= 500
        ? failureBody(statusCode, error, request)
        : replyBody(statusCode, statusCode === 400 ? explainInput(error) : undefined),
    );
  };
  return {
    beforeRouting: (error, request, reply) => {
      answer(error, request, reply.headers(headers));
    },
    afterSending: new FailuresAfterSending(log),
    install: (app) => {
      app.setErrorHandler(answer);
      logThrowsAfterAnswering(app, log);
      logTimeLimits(app, log);
      // Fastify's own answer repeats the whole address, and with it the query.
      app.setNotFoundHandler((_request, reply) => reply.code(404).send(replyBody(404)));
    },
  };
}

const AFTER_THE_ANSWER = 'A request failed after it was answered';
const BROKE_OFF = 'An answer broke off halfway';

type LogFailure = (
  message: string,
  error: unknown,
  request: FastifyRequest,
  reply: FastifyReply,
) => void;

interface FailureLog {
  /** For a failure that belongs to no request. */
  readonly ofServer: (message: string, error: unknown) => void;
  readonly always: LogFailure;
  /** Only the first failure of a request: one that breaks off an answer often causes others. */
  readonly once: LogFailure;
  /** A failure that counts by itself, whatever else is logged and whether or not the person left. */
  readonly apart: LogFailure;
}

function failureLog(logger: Logger): FailureLog {
  const logged = new WeakSet<FastifyRequest>();
  const write = (message: string, fields: () => Readonly<Record<string, unknown>>): void => {
    try {
      logger.error(message, fields());
    } catch {
      // There is nowhere left to report it, and the request and the server must carry on.
    }
  };
  const apart: LogFailure = (message, error, request) => {
    write(message, () => describeError(error, request));
  };
  const always: LogFailure = (message, error, request, reply) => {
    if (personLeft(error, reply) || stoppedForLeaving(error, reply)) return;
    logged.add(request);
    apart(message, error, request, reply);
  };
  return {
    ofServer: (message, error) => {
      write(message, () => ({ ...describe(error), problemCode: problemCodeOf(error) }));
    },
    apart,
    always,
    once: (message, error, request, reply) => {
      if (!logged.has(request)) always(message, error, request, reply);
    },
  };
}

const CLOSED_EARLY = 'ERR_STREAM_PREMATURE_CLOSE';

/**
 * Whether the error only says that the person closed the page or lost the connection. A stream that
 * stops too early gives the same code. But then the connection is still there, or was cut by us, unless
 * the person leaves right after. And once the whole answer was sent, nobody left it early: Node calls
 * it destroyed then too.
 */
function personLeft(error: unknown, reply: FastifyReply): boolean {
  return (
    property(error, 'code') === CLOSED_EARLY &&
    reply.raw.destroyed &&
    !reply.raw.writableFinished &&
    closedFromOutside(reply)
  );
}

/**
 * Whether the error only passes on that the person closed the page or lost the connection, as work
 * learns it from `request.signal` or from an upload that it reads as a stream. Both can break off for
 * other reasons too, and those are failures even if the person leaves later: a time limit, which the
 * signal names; a connection that we cut; and a request that was read to its end, which Fastify does
 * for one with a body before the handler runs.
 */
function stoppedForLeaving(error: unknown, reply: FastifyReply): boolean {
  const { raw } = reply.request;
  return (
    raw.readableAborted &&
    (error === raw.errored || isAbortOf(reply.request.signal, error)) &&
    closedFromOutside(reply)
  );
}

function isAbortOf(signal: AbortSignal, error: unknown): boolean {
  const reason: unknown = signal.reason;
  return (
    isAbort(error) && isAbort(reason) && (error === reason || property(error, 'cause') === reason)
  );
}

const isAbort = (error: unknown) => property(error, 'name') === 'AbortError';

/** What the system says of a connection that the other side reset, or that was lost. */
const LOST = new Set<unknown>([
  'ECONNRESET',
  'EPIPE',
  'ETIMEDOUT',
  // Where the system learns that the way to the person is gone while data still waits to be sent.
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

/**
 * Whether the other side closed the connection, or it broke. Not if we cut it: then its end was never
 * read, and an error on it is the one that the answer or the request was destroyed with, if any. That
 * can be about another connection, such as one to a database.
 *
 * Two cuts of ours do count as the person leaving, because nothing on the socket tells them apart. In
 * both, a handler cuts the connection with the error of another one that was lost or not
 * reached, such as an `ECONNRESET` from a database:
 *
 * - with `request.raw.socket.destroy(error)`. So log that error or throw it, or destroy the request or
 *   the answer with it instead.
 * - in any way, for the second of several requests that were sent at once over one connection
 *   (pipelining), as the error is not its own. Browsers do not send requests like that.
 */
function closedFromOutside(reply: FastifyReply): boolean {
  // None once a `pipeline` that read the request has failed: Node takes the socket away then.
  const { socket } = reply.request.raw;
  if (property(socket, 'readableEnded') === true) return true;
  const errored = property(socket, 'errored');
  const isOurs = errored === reply.raw.errored || errored === reply.request.raw.errored;
  return (
    !isOurs && property(errored, 'syscall') !== undefined && LOST.has(property(errored, 'code'))
  );
}

/** Fastify tells only this object about these errors. Its own logger, which is off, gets the rest. */
class FailuresAfterSending extends LogController {
  constructor(private readonly log: FailureLog) {
    super();
  }

  override streamError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
    this.log.once(BROKE_OFF, error, request, reply);
  }

  /** The answer to HEAD leaves the stream out, so it is complete. */
  override headStreamError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
    this.log.once(AFTER_THE_ANSWER, error, request, reply);
  }

  override promiseRejectedAfterSent(
    error: unknown,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    this.log.once(AFTER_THE_ANSWER, error, request, reply);
  }

  override requestCompleted(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
    if (error === undefined || error === null) return;
    // Once everything was sent, only an `onResponse` hook can fail, which is a failure of its own.
    const log = reply.raw.writableFinished ? this.log.apart : this.log.once;
    log(AFTER_THE_ANSWER, error, request, reply);
  }

  override onRequestAbortError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
    this.log.apart('A hook for a request that broke off failed', error, request, reply);
  }

  override trailerError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
    if (stoppedForLeaving(error, reply)) return;
    this.log.apart('A trailer of an answer failed', error, request, reply);
  }

  override onListenHookError(_logger: unknown, _server: unknown, error: unknown): void {
    this.log.ofServer('A hook for the start of the server failed', error);
  }
}

/** For a handler that is not async, Fastify reports only that there was a second answer. */
function logThrowsAfterAnswering(app: FastifyInstance, log: FailureLog): void {
  app.addHook('onRoute', (route) => {
    const { handler } = route;
    route.handler = function (request, reply) {
      try {
        return handler.call(this, request, reply);
      } catch (error) {
        if (!reply.sent) throw error;
        log.once(AFTER_THE_ANSWER, error, request, reply);
        return undefined;
      }
    };
  });
}

/**
 * A time limit that passes when the answer has started cuts the connection. Fastify gives the reason
 * only to the request's signal. All else that follows looks as if the person had left, or as if
 * something else had failed.
 */
function logTimeLimits(app: FastifyInstance, log: FailureLog): void {
  // The first hook, so its listener comes before those of the route.
  app.addHook('onRequest', (request, reply, done) => {
    if (request.routeOptions.handlerTimeout > 0) {
      const { signal } = request;
      signal.addEventListener('abort', () => {
        if (property(signal.reason, 'code') !== 'FST_ERR_HANDLER_TIMEOUT') return;
        // Another listener may still end the answer. This comes before what the cut itself causes.
        process.nextTick(() => {
          // An answer that had not started becomes an error reply, and is logged there.
          // Fastify too leaves an answer alone that was ended or taken over by then.
          if (!reply.raw.headersSent || reply.sent) return;
          log.once(BROKE_OFF, signal.reason, request, reply);
        });
      });
    }
    done();
  });
}

const JSON_TYPE = 'application/json; charset=utf-8';

/** The route may have a response schema or a serializer that does not fit a reply of ours. */
export function asPlainJson(reply: FastifyReply): FastifyReply {
  return reply.type(JSON_TYPE).serializer((body) => JSON.stringify(body));
}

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
function useLastResort(
  request: FastifyRequest,
  reply: FastifyReply,
  log: FailureLog,
  headers: SecurityHeaders,
): void {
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
      const body = JSON.stringify(failureBody(500, payload, request));
      raw.writeHead(500, { ...headers, 'content-type': JSON_TYPE }).end(body);
    }
    log.always('An error reply could not be sent as usual', payload, request, reply);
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

function failureBody(statusCode: number, error: unknown, request: FastifyRequest) {
  return { ...replyBody(statusCode), problemCode: problemCodeFor(error, request) };
}

/**
 * The code in the answer to a request that failed. What is wrong with the server is nothing for a
 * stranger to know, so only somebody who is signed in gets the real code. The log always has it. An
 * address that is open to anybody does not ask who is there, so nobody gets it there.
 */
export function problemCodeFor(error: unknown, request: FastifyRequest): ProblemCode {
  return request.actor ? problemCodeOf(error) : 'APP-01';
}

/**
 * Only `statusCode` counts, which Fastify and our own code set. Fastify would also use `status`, but
 * there libraries put what another server answered them, which says nothing about this request.
 */
function statusOf(error: unknown): number {
  if (!isError(error)) return 500;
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

export interface ErrorDescription extends Readonly<Record<string, unknown>> {
  readonly method: string;
  readonly route: string | undefined;
  readonly error: string;
  readonly code?: string;
  readonly problemCode: ProblemCode;
}

/**
 * What the log may know about a failed request: the route's pattern, never the address itself.
 * It takes anything that can be thrown, and never throws itself.
 */
export function describeError(error: unknown, request: FastifyRequest): ErrorDescription {
  return {
    method: request.method,
    route: request.routeOptions.url,
    ...describe(error),
    problemCode: problemCodeOf(error),
  };
}

/** False if it cannot even be asked, which a proxy can bring about. */
function isError(value: unknown): value is Error {
  try {
    return value instanceof Error;
  } catch {
    return false;
  }
}

/** Undefined too if reading it throws, so that an odd error is still answered. */
function property(value: unknown, name: string): unknown {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null)
    return undefined;
  try {
    return Reflect.get(value, name) as unknown;
  } catch {
    return undefined;
  }
}
