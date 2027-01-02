import { ROUTES, type MailboxRefusal, type Mailboxes } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';

export interface MailboxRoutesDependencies {
  readonly mailboxes: Mailboxes;
}

/**
 * The mailbox of a person. `Mailboxes` asks who may do it and decides all of it. A password goes through
 * here once, on its way in, and nothing in this folder can read one that is stored: a lint rule sees to it.
 */
export function installMailboxRoutes(
  app: FastifyInstance,
  { mailboxes }: MailboxRoutesDependencies,
): void {
  addRoute(app, ROUTES.mailbox, async ({ actor, personId, reply }) => {
    const result = await mailboxes.find(actor, personId);
    return result.ok ? result.mailbox : no(reply, result);
  });

  addRoute(app, ROUTES.saveMailbox, async ({ actor, personId, body, reply }) => {
    const result = await mailboxes.save(actor, personId, body);
    return result.ok ? result.mailbox : no(reply, result);
  });

  addRoute(app, ROUTES.saveMailboxesToRead, async ({ actor, personId, body, reply }) => {
    const result = await mailboxes.changeMailboxesToRead(actor, personId, body.mailboxes);
    return result.ok ? result.mailbox : no(reply, result);
  });

  addRoute(app, ROUTES.testMailbox, async ({ actor, personId, reply }) => {
    const result = await mailboxes.test(actor, personId);
    return result.ok ? result.mailbox : no(reply, result);
  });

  addRoute(app, ROUTES.chooseByHand, async ({ actor, personId, body, reply }) => {
    const result = await mailboxes.chooseByHand(actor, personId, body.byHand);
    return result.ok ? result.mailbox : no(reply, result);
  });

  addRoute(app, ROUTES.removeMailbox, async ({ actor, personId, reply }) => {
    const result = await mailboxes.remove(actor, personId);
    return result.ok ? reply.code(204).send() : no(reply, result);
  });
}

const NOTHING = {} as const;

/** The words are for whoever has no page that says it better. */
function no(reply: FastifyReply, result: MailboxRefusal): FastifyReply {
  switch (result.reason) {
    // One answer for all, so that nobody learns from it that there is such a person.
    case 'no_such_person':
    case 'no_access':
    case 'no-mailbox':
      throw withStatus(404);
    case 'insufficient_right':
      throw withStatus(403);
    case 'only-the-owner':
      return refuse(reply, {
        statusCode: 403,
        message: 'Only the owner of this person may do this',
        reason: 'only-the-owner',
        details: NOTHING,
      });
    case 'unreadable':
      return refuse(reply, {
        statusCode: 409,
        message: 'What is stored about this person cannot be read. Enter the details again',
        reason: 'unreadable',
        details: NOTHING,
      });
    case 'invalid': {
      const { problems, problemCode } = result;
      return refuse(reply, {
        statusCode: 400,
        message: 'Something has to change',
        problems,
        ...(problemCode === undefined ? {} : { problemCode }),
      });
    }
    case 'mail-provider-unsupported':
      return refuse(reply, {
        statusCode: 409,
        message: result.message,
        reason: 'mail-provider-unsupported',
        details: NOTHING,
      });
    case 'mail-server-unusable':
      return refuse(reply, {
        statusCode: 409,
        message: result.message,
        problemCode: 'MAILBOX-10',
        reason: 'mail-server-unusable',
        details: { server: result.server },
      });
    case 'too-often':
      return askToWait(reply, result.seconds);
  }
}
