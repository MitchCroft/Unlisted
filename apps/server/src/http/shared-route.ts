import {
  checkShape,
  type Actor,
  type AnswerOf,
  type ErrorAnswer,
  type FieldProblem,
  type Meant,
  type PersonId,
  type ProblemCode,
  type Refusal,
  type Route,
  asPersonId,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply, RouteOptions } from 'fastify';

/** Nobody types more than this, and strangers can send to some of the routes. */
const BODY_LIMIT = 16 * 1024;
/**
 * 2,000 letters, each with its reference and its fingerprint, take about 400 KB, and so do 100,000 characters
 * that take four bytes each. Only for those signed in.
 */
const LONG_BODY_LIMIT = 512 * 1024;

/** The address, who may call it and what goes in, from the one list that the pages of the app use as well. */
export const optionsOf = ({
  method,
  url,
  access,
  body,
  query,
  takesLongLists,
  takesLongText,
}: Route): Pick<RouteOptions, 'method' | 'url' | 'config' | 'bodyLimit' | 'schema'> => ({
  method,
  url,
  config: { access },
  bodyLimit: takesLongLists || takesLongText ? LONG_BODY_LIMIT : BODY_LIMIT,
  schema: {
    ...(body === undefined ? {} : { body: body.schema }),
    ...(query === undefined ? {} : { querystring: query.schema }),
  },
});

type Of<R, Part extends 'body' | 'query'> =
  R extends Readonly<Record<Part, infer S>> ? Meant<S> : undefined;

interface Params {
  readonly personId?: string;
  readonly ref?: string;
  readonly replyId?: string;
  readonly account?: string;
  readonly invitation?: string;
  readonly link?: string;
  readonly messageId?: string;
  readonly channelId?: string;
}

/** What somebody who is signed in sent to a route. */
export interface Asked<R extends Route> {
  readonly actor: Actor;
  /** For a route about nobody, nobody has this id. */
  readonly personId: PersonId;
  /** What else is in the address, by its name there. */
  readonly params: Params;
  readonly body: Of<R, 'body'>;
  readonly query: Of<R, 'query'>;
  readonly reply: FastifyReply;
}

/** Adds a route for those who are signed in. `answer` gives the answer, or what `refuse` returns. */
export function addRoute<R extends Route>(
  app: FastifyInstance,
  route: R,
  answer: (asked: Asked<R>) => Promise<AnswerOf<R> | FastifyReply>,
): void {
  app.route<{ Params: Params }>({
    ...optionsOf(route),
    handler: (request, reply) => {
      const { actor, params, body, query } = request;
      // The access check has refused everybody else before this.
      if (actor === null) throw withStatus(401);
      return answer({
        actor,
        personId: asPersonId(params.personId ?? ''),
        params,
        body: meant(route.body, body) as Of<R, 'body'>,
        query: meant(route.query, query) as Of<R, 'query'>,
        reply,
      });
    },
  });
}

/** The framework has checked it already, by the same shape. This is what gives it its type. */
function meant(shape: Route['body'], given: unknown): unknown {
  if (shape === undefined) return undefined;
  const checked = checkShape(shape, given);
  if (!checked.ok) throw withStatus(400);
  return checked.value;
}

/** For an answer in the words of the access check: only the status is told. */
export const withStatus = (statusCode: 400 | 401 | 403 | 404): Error =>
  Object.assign(new Error('Refused'), { statusCode });

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** The id in an address. Any other text is the id of nothing, and a database must not be asked about it. */
export function idIn(typed = ''): string {
  if (!ID.test(typed)) throw withStatus(404);
  return typed;
}

const NAMES = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  429: 'Too Many Requests',
  503: 'Service Unavailable',
} as const;

export type HttpRefusal = {
  readonly statusCode: keyof typeof NAMES;
  readonly message: string;
  readonly problems?: readonly FieldProblem[];
  readonly problemCode?: ProblemCode;
} & (Refusal | { readonly reason?: undefined });

/** A no in the one form that all of them have. */
export function refuse(reply: FastifyReply, { statusCode, ...rest }: HttpRefusal): FastifyReply {
  const answer: ErrorAnswer = { statusCode, error: NAMES[statusCode], ...rest };
  return reply.code(statusCode).send(answer);
}
