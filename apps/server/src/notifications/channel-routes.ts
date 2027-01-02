import { ROUTES, type OutsideMessages, type Timers } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, refuse, withStatus } from '../http/shared-route.js';
import type { ChannelAnswers, ChannelResult } from './channel-answers.js';
import { ChannelTests } from './channel-tests.js';

export interface ChannelRoutesDependencies {
  readonly channelAnswers: ChannelAnswers;
  readonly timers: Timers;
}

/**
 * The places outside the app that get the messages of whoever asks. A topic, a token and a password go through
 * here once, on their way in. Only a topic that the app made up comes out, in the answer that it was made for.
 *
 * `outside` has to be the one that sends what the jobs tell. Without it nobody can send a test message.
 */
export function installChannelRoutes(
  app: FastifyInstance,
  { channelAnswers, timers }: ChannelRoutesDependencies,
  outside: Pick<OutsideMessages, 'sendTest'> | undefined,
): void {
  addRoute(app, ROUTES.channels, ({ actor }) => channelAnswers.list(actor.accountId));

  addRoute(app, ROUTES.addChannel, async ({ actor, body, reply }) => {
    const { kind, ...typed } = body;
    const added = await channelAnswers.add(actor.accountId, kind, typed);
    if (!added.ok) return no(reply, added);
    return { channel: added.channel, madeTopic: added.madeTopic };
  });

  addRoute(app, ROUTES.changeChannel, async ({ actor, params, body, reply }) => {
    const changed = await channelAnswers.change(actor.accountId, params.channelId ?? '', body);
    return changed.ok ? changed.channel : no(reply, changed);
  });

  addRoute(app, ROUTES.chooseForChannel, async ({ actor, params, body }) => {
    const channel = await channelAnswers.choose(actor.accountId, params.channelId ?? '', body);
    if (channel === undefined) throw withStatus(404);
    return channel;
  });

  addRoute(app, ROUTES.removeChannel, async ({ actor, params, reply }) => {
    const wasThere = await channelAnswers.remove(actor.accountId, params.channelId ?? '');
    if (!wasThere) throw withStatus(404);
    return reply.code(204).send();
  });

  if (outside === undefined) return;
  const tests = new ChannelTests(outside, timers);
  addRoute(app, ROUTES.testChannel, async ({ actor, params, reply }) => {
    const sent = await tests.send(actor.accountId, params.channelId ?? '');
    if (sent.ok) return { problem: undefined };
    switch (sent.reason) {
      case 'failed':
        return { problem: sent.problem };
      case 'wait':
        return askToWait(reply, sent.seconds);
      case 'no-such-channel':
        throw withStatus(404);
      case 'changed':
        return refuse(reply, {
          statusCode: 409,
          message:
            'The channel was changed in the meantime, so this says nothing about it. Try again',
          reason: 'changed-since',
          details: {},
        });
      case 'stopped':
        return refuse(reply, {
          statusCode: 503,
          message:
            'Unlisted is stopping, so nobody can tell whether it arrived. Try again in a minute',
          problemCode: 'APP-01',
        });
    }
  });
}

function no(
  reply: FastifyReply,
  result: Extract<ChannelResult, { readonly ok: false }>,
): FastifyReply {
  switch (result.reason) {
    case 'no-such-channel':
    case 'no-such-kind':
      throw withStatus(404);
    case 'problems':
      return refuse(reply, {
        statusCode: 400,
        message: 'Something has to change',
        problems: result.problems,
      });
    case 'too-many':
      return refuse(reply, {
        statusCode: 409,
        message: `There are ${String(result.most)} already, and no more can be added. Remove one first`,
        reason: 'too-many-channels',
        details: { most: result.most },
      });
  }
}
