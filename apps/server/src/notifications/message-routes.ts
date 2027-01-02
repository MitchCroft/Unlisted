import { ROUTES } from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { MessageAnswers } from './message-answers.js';

export interface MessageRoutesDependencies {
  readonly messageAnswers: MessageAnswers;
}

/** The message centre of whoever asks. No address names an account, so nobody can ask for another one's. */
export function installMessageRoutes(
  app: FastifyInstance,
  { messageAnswers }: MessageRoutesDependencies,
): void {
  addRoute(app, ROUTES.messages, async ({ actor, query, reply }) => {
    const page = await messageAnswers.list(actor, query);
    return (
      page ??
      refuse(reply, {
        statusCode: 409,
        message: 'The list has changed since. Load it again',
        reason: 'changed-since',
        details: {},
      })
    );
  });

  addRoute(app, ROUTES.unreadMessages, async ({ actor }) => ({
    unread: await messageAnswers.unread(actor),
  }));

  addRoute(app, ROUTES.openMessage, async ({ actor, params, reply }) => {
    const opened = await messageAnswers.open(actor, params.messageId ?? '');
    if (opened.ok) return opened.message;
    if (opened.reason === 'no-such-message') throw withStatus(404);
    return refuse(reply, {
      statusCode: 409,
      message: 'What is stored of this message cannot be read',
      reason: 'unreadable',
      details: {},
    });
  });

  addRoute(app, ROUTES.markMessage, async ({ actor, params, body, reply }) => {
    const isMarked = await messageAnswers.mark(actor, params.messageId ?? '', body.as);
    if (!isMarked) throw withStatus(404);
    return reply.code(204).send();
  });

  addRoute(app, ROUTES.markAllMessages, async ({ actor, body, reply }) => {
    // The same whether that message was never there, is gone, or is somebody else's.
    if (!(await messageAnswers.markAll(actor, body.as, body.newest))) throw withStatus(404);
    return reply.code(204).send();
  });
}
