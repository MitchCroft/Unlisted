import { ROUTES, type TrailAnswer } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Container } from '../compose.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { TrailResult } from './audit-answers.js';

/** Who did what: for the owner of a person, for everybody about their own account, and a count for admins. */
export function installAuditRoutes(
  app: FastifyInstance,
  { auditAnswers }: Pick<Container, 'auditAnswers'>,
): void {
  addRoute(app, ROUTES.personTrail, async ({ actor, personId, query, reply }) =>
    answer(reply, await auditAnswers.ofPerson(actor, personId, query.after)),
  );

  addRoute(app, ROUTES.ownTrail, async ({ actor, query, reply }) =>
    answer(reply, await auditAnswers.ofAccount(actor, query.after)),
  );

  addRoute(app, ROUTES.refusedSignIns, async ({ actor }) => {
    const count = await auditAnswers.refusedSignIns(actor);
    if (count === undefined) throw withStatus(403);
    return count;
  });
}

function answer(reply: FastifyReply, result: TrailResult): TrailAnswer | FastifyReply {
  if (result.ok) return result.answer;
  switch (result.reason) {
    // One answer for both, so that nobody learns from it what there is.
    case 'no-such-person':
    case 'no-such-entry':
      throw withStatus(404);
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person sees who did what',
        reason: 'only-the-owner',
        details: {},
      });
  }
}
