import {
  ROUTES,
  type AllowResult,
  type AllowedMailServer,
  type AllowedServerAnswer,
  type Meant,
  type TakeBackResult,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import type { Container } from '../compose.js';
import { addRoute, optionsOf, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';

type Body = Meant<typeof ROUTES.takeBackMailServer.body>;

/** The allowed mail servers on the page "Servers" of the admins. */
export function installMailServerRoutes(
  app: FastifyInstance,
  { mailServersForAdmins: servers }: Pick<Container, 'mailServersForAdmins'>,
): void {
  addRoute(app, ROUTES.allowedMailServers, async ({ actor }) => {
    const found = await servers.list(actor);
    if (!found.ok) throw withStatus(403);
    return { servers: found.servers.map(toAnswer), unreadable: found.unreadable };
  });

  addRoute(app, ROUTES.allowMailServer, async ({ actor, body, reply }) => {
    const result = await servers.allow(actor, body);
    return result.ok ? reply.code(204).send() : refuse(reply, whyNotAllowed(result));
  });

  app.route<{ Params: { server: string }; Body: Body }>({
    ...optionsOf(ROUTES.takeBackMailServer),
    handler: async ({ actor, body, params }, reply) => {
      if (actor === null) throw withStatus(401);
      // Any other text is the number of no server, and a database must not be asked about it.
      const number = /^[1-9]\d{0,8}$/.test(params.server) ? Number(params.server) : undefined;
      if (number === undefined) return refuse(reply, GONE);
      const result = await servers.takeBack(actor, number, body.mailboxes);
      return result.ok ? reply.code(204).send() : refuse(reply, whyNotTakenBack(result));
    },
  });
}

/** Field by field, so that nothing new in it is sent without somebody deciding that. */
const toAnswer = (its: AllowedMailServer): AllowedServerAnswer => ({
  number: its.number,
  host: its.host,
  port: its.port,
  use: its.use,
  mailboxes: its.mailboxes,
});

const GONE: HttpRefusal = { statusCode: 404, message: 'This server is not on the list any more' };

function whyNotAllowed(result: Extract<AllowResult, { ok: false }>): HttpRefusal {
  if (result.reason === 'only-admins') throw withStatus(403);
  return {
    statusCode: 400,
    message: 'This server cannot be allowed. Look at what is said about it',
    problems: result.problems,
  };
}

function whyNotTakenBack(result: Extract<TakeBackResult, { ok: false }>): HttpRefusal {
  if (result.reason === 'only-admins') throw withStatus(403);
  if (result.reason === 'gone') return GONE;
  return {
    statusCode: 409,
    message: 'Another number of mailboxes uses this server now, so nothing was changed. Ask again',
    reason: 'confirm-take-back',
    details: { mailboxes: result.mailboxes },
  };
}
