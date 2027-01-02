import {
  ROUTES,
  Secret,
  showLink,
  type AcceptInvitationResult,
  type ChoosePasswordResult,
  type LinkLookedAt,
  type Meant,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Container } from '../compose.js';
import { askToWait } from '../http/ask-to-wait.js';
import { optionsOf, refuse, type HttpRefusal } from '../http/shared-route.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

export const ADDRESS_TAKEN = {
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

/** What whoever has a link does with it. Strangers can ask for all of these. */
export function installLinkRoutes(
  app: FastifyInstance,
  { links, invitations, passwordLinks, config }: LinkRouteParts,
): void {
  app.route<{ Body: Meant<typeof ROUTES.lookAtLink.body> }>({
    ...optionsOf(ROUTES.lookAtLink),
    handler: async (request, reply): Promise<LinkLookedAt | FastifyReply> => {
      const looked = await showLink(
        { links, ways: config.waysToSignIn },
        { token: new Secret(request.body.token), from: request.visitorAddress },
      );
      if (!looked.ok) return sayNo(reply, looked);
      const { link } = looked;
      // Strangers can ask for this, so each field stands here by its name.
      const { purpose, email } = link;
      return purpose === 'invitation'
        ? { purpose, email }
        : { purpose, displayName: link.displayName, email };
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

  app.route<{ Body: Meant<typeof ROUTES.usePasswordLink.body> }>({
    ...optionsOf(ROUTES.usePasswordLink),
    handler: async (request, reply) => {
      const { token, password } = request.body;
      const chosen = await passwordLinks.choose({
        ...{ token: new Secret(token), from: request.visitorAddress },
        password: new Secret(password),
      });
      // Without a session, as above.
      return chosen.ok ? reply.code(204).send() : sayNo(reply, chosen);
    },
  });
}

type LinkRouteParts = Pick<Container, 'links' | 'invitations' | 'passwordLinks' | 'config'>;

export const toChange = (problems: NonNullable<HttpRefusal['problems']>): HttpRefusal => ({
  ...{ statusCode: 400, message: 'Something has to change', problems },
});

function sayNo(
  reply: FastifyReply,
  no: Exclude<AcceptInvitationResult | ChoosePasswordResult, { readonly ok: true }>,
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
