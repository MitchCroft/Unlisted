import {
  ROUTES,
  type ChooseTextsResult,
  type LookedMyselfResult,
  type MailboxLooks,
  type Replies,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';

export interface RepliesRoutesDependencies {
  readonly replies: Pick<Replies, 'chooseReplyTexts'>;
  readonly looks: Pick<MailboxLooks, 'lookedMyself'>;
}

/** What a person decides about the replies of companies. The services ask who may do it. */
export function installRepliesRoutes(
  app: FastifyInstance,
  { looks, replies }: RepliesRoutesDependencies,
): void {
  addRoute(app, ROUTES.chooseReplyTexts, async ({ actor, personId, body, reply }) => {
    const { deletes, replyTexts } = body;
    const yes = deletes === undefined ? undefined : { replies: deletes };
    const result = await replies.chooseReplyTexts(actor, personId, replyTexts, yes);
    return result.ok ? { replyTexts: result.replyTexts } : no(reply, result);
  });

  addRoute(app, ROUTES.lookedMyself, async ({ actor, personId, reply }) => {
    const result = await looks.lookedMyself(actor, personId);
    return result.ok ? reply.code(204).send() : no(reply, result);
  });
}

type No = Extract<ChooseTextsResult | LookedMyselfResult, { readonly ok: false }>;

/** The words are for whoever has no page that says it better. */
function no(reply: FastifyReply, result: No): FastifyReply {
  switch (result.reason) {
    // One answer for both, so that nobody learns from it that there is such a person.
    case 'no_such_person':
    case 'no_access':
      throw withStatus(404);
    case 'insufficient_right':
      throw withStatus(403);
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person may do this',
        reason: 'only-the-owner',
        details: {},
      });
    case 'confirm-delete-replies':
      return refuse(reply, {
        statusCode: 409,
        message: 'This deletes texts that are kept, which cannot be undone. Say yes to that first',
        reason: 'confirm-delete-replies',
        details: { texts: result.replies },
      });
  }
}
