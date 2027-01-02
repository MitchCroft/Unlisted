import { ROUTES, asLinkId, type InvitationsAnswer, type NewLinkAnswer } from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Container } from '../compose.js';
import { addRoute, idIn, refuse, withStatus } from '../http/shared-route.js';
import { ADDRESS_TAKEN, toChange } from './link-routes.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

/** An admin invites somebody, sees who is invited, and takes an invitation back. */
export function installInvitationRoutes(
  app: FastifyInstance,
  { invitations, config }: Pick<Container, 'invitations' | 'config'>,
): void {
  addRoute(app, ROUTES.invitations, async ({ actor }): Promise<InvitationsAnswer> => {
    const found = await invitations.list(actor);
    if (!found.ok) throw withStatus(403);
    return {
      // Field by field, so that nothing new in it is sent without somebody deciding that.
      invitations: found.invitations.map(({ id, email, endsAt, isOpen }) => ({
        ...{ id, email, endsAt: endsAt.toISOString(), isOpen },
      })),
      damaged: found.damaged.map(({ id }) => ({ id })),
      takesPasswords: config.waysToSignIn.password,
    };
  });

  addRoute(
    app,
    ROUTES.invite,
    async ({ actor, body, reply }): Promise<NewLinkAnswer | FastifyReply> => {
      const made = await invitations.make(actor, body.email);
      if (made.ok) {
        // The only answer that ever has it.
        return { id: made.id, link: made.link.reveal(), endsAt: made.endsAt.toISOString() };
      }
      switch (made.reason) {
        case 'not-allowed':
          throw withStatus(403);
        case 'passwords-off':
          return refuse(reply, NO_PASSWORDS);
        case 'address-has-account':
          return refuse(reply, ADDRESS_TAKEN);
        case 'invalid':
          return refuse(reply, toChange(made.problems));
      }
    },
  );

  addRoute(app, ROUTES.withdrawInvitation, async ({ actor, params, reply }) => {
    const withdrawn = await invitations.withdraw(actor, asLinkId(idIn(params.invitation)));
    if (withdrawn.ok) return reply.code(204).send();
    throw withStatus(withdrawn.reason === 'not-allowed' ? 403 : 404);
  });
}
