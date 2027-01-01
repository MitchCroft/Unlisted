import { ROUTES, asRequestRef } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { FormResult, LetterDecisions } from '../letters/letter-decisions.js';
import { refuseDecision } from '../letters/letters-routes.js';
import type { AddAnswerResult, AnswersByHand } from './answers-by-hand.js';

export interface AnswersRoutesDependencies {
  readonly answersByHand: AnswersByHand;
  readonly letterDecisions: Pick<LetterDecisions, 'aboutForm'>;
}

/**
 * What a person tells the removal tool about a request: an answer that did not come by mail, and what became of
 * a form. The tool takes its time, so each answers with the run at once. The services ask who may do it.
 */
export function installAnswersRoutes(
  app: FastifyInstance,
  { answersByHand, letterDecisions }: AnswersRoutesDependencies,
): void {
  addRoute(app, ROUTES.addReply, async ({ actor, personId, params, body, reply }) => {
    const { sentMyself, text } = body;
    const given = { ref: params.ref ?? '', sentMyself, text };
    const result = await answersByHand.add(actor, personId, given);
    return result.ok ? reply.code(202).send(result.run) : no(reply, result);
  });

  addRoute(app, ROUTES.sayFormSubmitted, async ({ actor, personId, params, body, reply }) => {
    const form = { ref: asRequestRef(params.ref ?? ''), fingerprint: body.fingerprint };
    const result = await letterDecisions.aboutForm(actor, personId, form, 'submitted');
    return result.ok ? reply.code(202).send(result.run) : no(reply, result);
  });

  addRoute(app, ROUTES.reportForm, async ({ actor, personId, params, body, reply }) => {
    const form = { ref: asRequestRef(params.ref ?? ''), fingerprint: body.fingerprint };
    const result = await letterDecisions.aboutForm(actor, personId, form, body.problem);
    return result.ok ? reply.code(202).send(result.run) : no(reply, result);
  });
}

type No = Extract<AddAnswerResult | FormResult, { readonly ok: false }>;

/** The words are for whoever has no page that says it better. None repeats what was pasted. */
function no(reply: FastifyReply, result: No): FastifyReply {
  switch (result.reason) {
    // As for a person who is not there, so that nobody learns from it what there is.
    case 'no-such-request':
      throw withStatus(404);
    case 'which-request':
      return refuse(reply, {
        statusCode: 409,
        message:
          'This text names a request to another company, so nothing was noted. Add it to the request that ' +
          'it answers',
        reason: 'which-request',
        details: { refs: result.refs },
      });
    case 'still-waits':
      return refuse(reply, {
        statusCode: 409,
        message:
          'The letter to this company still waits here, so nothing was noted. Did you send it yourself? If ' +
          'not, the answer may belong to another request',
        reason: 'still-waits',
        details: {},
      });
    case 'same-answer':
      return refuse(reply, {
        statusCode: 409,
        message: 'Unlisted has this answer already, so it was not noted a second time',
        reason: 'same-answer',
        details: {},
      });
    default:
      return refuseDecision(reply, result);
  }
}
