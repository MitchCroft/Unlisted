import {
  ROUTES,
  Secret,
  asLinkId,
  type AcceptInvitationResult,
  type InvitationAnswer,
  type InvitationsAnswer,
  type LinkId,
  type LinkLookedAt,
  type Meant,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { NO_PASSWORDS } from '../auth/sign-in-routes.js';
import type { Container } from '../compose.js';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, optionsOf, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';

const ADDRESS_TAKEN = {
  statusCode: 409,
  message: 'There is an account with this address already, so nothing was changed',
  reason: 'address-has-account',
  details: {},
} satisfies HttpRefusal;
/** Word for word the same for one that was used, ran out, was withdrawn or never was there. */
const LINK_OVER = {
  statusCode: 409,
  message: 'This link does not work, or not any more. Ask for a new one',
  problemCode: 'SIGNIN-18',
  reason: 'link-over',
  details: {},
} satisfies HttpRefusal;

const ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Any other text is the id of nothing, and a database must not be asked about it. */
function idIn({ invitation = '' }: { readonly invitation?: string }): LinkId {
  if (!ID.test(invitation)) throw withStatus(404);
  return asLinkId(invitation);
}

/** An admin invites somebody, and whoever has the link makes an account with it. */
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
    async ({ actor, body, reply }): Promise<InvitationAnswer | FastifyReply> => {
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
    const withdrawn = await invitations.withdraw(actor, idIn(params));
    if (withdrawn.ok) return reply.code(204).send();
    throw withStatus(withdrawn.reason === 'not-allowed' ? 403 : 404);
  });

  app.route<{ Body: Meant<typeof ROUTES.lookAtLink.body> }>({
    ...optionsOf(ROUTES.lookAtLink),
    handler: async (request, reply): Promise<LinkLookedAt | FastifyReply> => {
      const looked = await invitations.look({
        token: new Secret(request.body.token),
        from: request.visitorAddress,
      });
      if (!looked.ok) return sayNo(reply, looked);
      // Strangers can ask for this, so each field stands here by its name.
      return { purpose: 'invitation', email: looked.email };
    },
  });

  app.route<{ Body: Meant<typeof ROUTES.acceptInvitation.body> }>({
    ...optionsOf(ROUTES.acceptInvitation),
    handler: async (request, reply) => {
      const { token, displayName, password } = request.body;
      const accepted = await invitations.accept({
        ...{ token: new Secret(token), from: request.visitorAddress },
        ...{ displayName, password: new Secret(password) },
      });
      // Without a session: the page signs in with the same words, as everybody does.
      return accepted.ok ? reply.code(204).send() : sayNo(reply, accepted);
    },
  });
}

const toChange = (problems: NonNullable<HttpRefusal['problems']>): HttpRefusal => ({
  ...{ statusCode: 400, message: 'Something has to change', problems },
});

function sayNo(
  reply: FastifyReply,
  no: Exclude<AcceptInvitationResult, { readonly ok: true }>,
): FastifyReply {
  switch (no.reason) {
    case 'wait':
      return askToWait(reply, no.seconds);
    case 'passwords-off':
      return refuse(reply, NO_PASSWORDS);
    case 'link-over':
      return refuse(reply, LINK_OVER);
    case 'address-has-account':
      return refuse(reply, ADDRESS_TAKEN);
    case 'invalid':
      return refuse(reply, toChange(no.problems));
  }
}
