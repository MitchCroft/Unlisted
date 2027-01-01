import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type ChangePasswordAnswer,
  type OwnPassword,
  type PasswordChangeRequest,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { optionsOf, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

export interface OwnPasswordRouteDependencies {
  readonly ownPassword: Pick<OwnPassword, 'change'>;
  readonly signInCookies: SignInCookies;
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
}

type Reason = Exclude<
  Extract<ChangePasswordAnswer, { readonly ok: false }>['reason'],
  'wait' | 'invalid'
>;

const details = {};
const REFUSALS = {
  refused: {
    statusCode: 403,
    message: 'This is not the password of the account',
    reason: 'wrong-password',
    details,
  },
  'no-password': {
    statusCode: 409,
    message: 'This account has no password. It signs in through the service',
    reason: 'no-password',
    details,
  },
  'passwords-off': NO_PASSWORDS,
} as const satisfies Readonly<Record<Reason, HttpRefusal>>;

/** People change their own password (#439). Whose it is comes from the session, and never from the request. */
export function installOwnPasswordRoute(
  app: FastifyInstance,
  { ownPassword, signInCookies, sessionActors }: OwnPasswordRouteDependencies,
): void {
  app.route<{ Body: PasswordChangeRequest }>({
    ...optionsOf(ROUTES.changePassword),
    handler: async (request, reply) => {
      // The access check has refused everybody else before this.
      if (request.actor === null) throw withStatus(401);
      const { oldPassword, newPassword } = request.body;
      const answer = await ownPassword.change({
        accountId: request.actor.accountId,
        oldPassword: new Secret(oldPassword),
        newPassword: new Secret(newPassword),
        from: request.visitorAddress,
        browser: signInCookies.browserOf(request),
      });
      if (answer.ok) {
        signInCookies.keepSession(reply, answer.token);
        reply.header(PAGE_HEADER, sessionActors.pageTokenOf(answer.token));
        return reply.code(204).send();
      }
      switch (answer.reason) {
        case 'invalid': {
          const problems = answer.problems.map((each) => ({ ...each, field: 'newPassword' }));
          return refuse(reply, { statusCode: 400, message: 'Something has to change', problems });
        }
        case 'wait':
          return askToWait(reply, answer.seconds);
        default:
          return refuse(reply, REFUSALS[answer.reason]);
      }
    },
  });
}
