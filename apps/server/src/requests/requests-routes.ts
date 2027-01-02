import { ROUTES, asRequestRef } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { HoldOf, LetGoResult, PutAwayResult, RequestAnswers } from './request-answers.js';

export interface RequestsRoutesDependencies {
  readonly requestAnswers: RequestAnswers;
}

/**
 * What is known about the requests of a person, for whoever may see the person. All that changes here is
 * whether a complaint is put away, and that a reminder may go again.
 */
export function installRequestsRoutes(
  app: FastifyInstance,
  { requestAnswers }: RequestsRoutesDependencies,
  holdOf: HoldOf,
): void {
  addRoute(app, ROUTES.overview, async ({ actor, personId, reply }) =>
    answer(reply, await requestAnswers.overview(actor, personId, holdOf)),
  );

  addRoute(app, ROUTES.requests, async ({ actor, personId, query, reply }) =>
    answer(reply, await requestAnswers.requests(actor, personId, query)),
  );

  addRoute(app, ROUTES.request, async ({ actor, personId, params, reply }) =>
    answer(reply, await requestAnswers.request(actor, personId, asRequestRef(params.ref ?? ''))),
  );

  addRoute(app, ROUTES.putComplaintAway, async ({ actor, personId, params, body, reply }) => {
    const ref = asRequestRef(params.ref ?? '');
    const result = await requestAnswers.putComplaintAway(actor, personId, ref, body.isPutAway);
    return result.ok ? reply.code(204).send() : no(reply, result.reason);
  });

  addRoute(app, ROUTES.letReminderGo, async ({ actor, personId, params, reply }) => {
    const ref = asRequestRef(params.ref ?? '');
    const result = await requestAnswers.letReminderGo(actor, personId, ref);
    if (!result.ok) return no(reply, result.reason);
    const { stillKeptBack } = result;
    return stillKeptBack === undefined ? {} : { stillKeptBack };
  });

  addRoute(app, ROUTES.runs, async ({ actor, personId, reply }) =>
    answer(reply, await requestAnswers.runs(actor, personId)),
  );
}

type No = Extract<PutAwayResult | LetGoResult, { readonly ok: false }>['reason'];

function answer<Value>(
  reply: FastifyReply,
  result:
    { readonly ok: true; readonly answer: Value } | { readonly ok: false; readonly reason: No },
): Value | FastifyReply {
  return result.ok ? result.answer : no(reply, result.reason);
}

function no(reply: FastifyReply, reason: No): FastifyReply {
  switch (reason) {
    // One answer for all, so that nobody learns from it what there is.
    case 'no_such_person':
    case 'no_access':
    case 'no-such-request':
      throw withStatus(404);
    case 'insufficient_right':
      throw withStatus(403);
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person decides which reminders go',
        reason: 'only-the-owner',
        details: {},
      });
    case 'changed-since':
      return refuse(reply, {
        statusCode: 409,
        message: 'There is nothing to complain about here any more. Load the page again',
        reason: 'changed-since',
        details: {},
      });
    case 'unreadable':
      return refuse(reply, {
        statusCode: 409,
        message: 'What is stored about this request cannot be read right now',
        reason: 'unreadable',
        details: {},
      });
  }
}
