import { ROUTES, asAccountId, asLinkId, type NewLinkAnswer } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Container } from '../compose.js';
import { addRoute, idIn, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

const details = {};
/** Only an admin reads these. Whoever has a link learns no more than that it does not work. */
const REFUSALS = {
  'passwords-off': NO_PASSWORDS,
  'no-password': {
    statusCode: 409,
    message: 'This account has no password. It signs in through the service',
    reason: 'no-password',
    details,
  },
  'account-not-active': {
    statusCode: 409,
    message: 'This account is switched off, so it gets no link',
    reason: 'account-not-active',
    details,
  },
  'own-account': {
    statusCode: 409,
    message: 'This is your own account. Change its password with the old one',
    reason: 'own-account',
    details,
  },
} as const satisfies Record<string, HttpRefusal>;

/** An admin makes a link with which somebody chooses a new password, and withdraws it. */
export function installPasswordLinkRoutes(
  app: FastifyInstance,
  { passwordLinks }: Pick<Container, 'passwordLinks'>,
): void {
  addRoute(
    app,
    ROUTES.makePasswordLink,
    async ({ actor, params, reply }): Promise<NewLinkAnswer | FastifyReply> => {
      const made = await passwordLinks.make(actor, asAccountId(idIn(params.account)));
      if (made.ok) {
        // The only answer that ever has it.
        return { id: made.id, link: made.link.reveal(), endsAt: made.endsAt.toISOString() };
      }
      if (made.reason === 'not-allowed') throw withStatus(403);
      if (made.reason === 'no-such-account') throw withStatus(404);
      return refuse(reply, REFUSALS[made.reason]);
    },
  );

  addRoute(app, ROUTES.withdrawPasswordLink, async ({ actor, params, reply }) => {
    const withdrawn = await passwordLinks.withdraw(actor, asLinkId(idIn(params.link)));
    if (withdrawn.ok) return reply.code(204).send();
    throw withStatus(withdrawn.reason === 'not-allowed' ? 403 : 404);
  });
}
