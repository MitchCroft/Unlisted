import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type FirstPassword,
  type FirstPasswordAnswer,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { optionsOf, refuse, type HttpRefusal } from '../http/shared-route.js';
import { asking } from './connecting-routes.js';
import { NOT_READY, NO_SERVICE } from './service-sign-in-routes.js';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

export interface FirstPasswordRoutesDependencies {
  /** Undefined when nobody signs in through a service. */
  readonly firstPassword: Pick<FirstPassword, 'begin' | 'choose'> | undefined;
  readonly signInCookies: SignInCookies;
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
}

type Reason = Exclude<
  Extract<FirstPasswordAnswer, { readonly ok: false }>['reason'],
  'wait' | 'invalid'
>;

const details = {};
const REFUSALS = {
  'passwords-off': NO_PASSWORDS,
  'has-password': {
    statusCode: 409,
    message: 'This account has a password already. Change it with the old one',
    reason: 'has-password',
    details,
  },
  'not-connected': {
    statusCode: 409,
    message: 'This account is not connected with the service',
    reason: 'not-connected',
    details,
  },
  'sign-in-again': {
    statusCode: 409,
    message: 'Sign in at the service again. It took too long, or the browser did not keep it',
    reason: 'sign-in-again',
    details,
  },
  'address-taken': {
    statusCode: 409,
    message: 'Another account signs in with the address of this one',
    reason: 'address-taken',
    details,
    problemCode: 'SIGNIN-17',
  },
} as const satisfies Readonly<Record<Reason, HttpRefusal>>;

/**
 * Somebody whose account came from the sign-in service chooses a first password (#542). Whose it is comes from
 * the session. That they have just signed in at the service is only in a cookie that the return address has
 * set, as the key of what the server remembers.
 */
export function installFirstPasswordRoutes(
  app: FastifyInstance,
  { firstPassword, signInCookies, sessionActors }: FirstPasswordRoutesDependencies,
): void {
  app.route({
    ...optionsOf(ROUTES.beginFirstPassword),
    handler: async (request, reply) => {
      if (firstPassword === undefined) return refuse(reply, NO_SERVICE);
      const begun = await firstPassword.begin(request.visitorAddress, asking(request));
      if (begun.ok) {
        signInCookies.keepBegun(reply, begun.login);
        return reply.send({ goTo: begun.redirectUrl });
      }
      if (begun.reason === 'wait') return askToWait(reply, begun.seconds);
      return refuse(reply, begun.reason === 'not-possible' ? NOT_READY : REFUSALS[begun.reason]);
    },
  });

  app.route<{ Body: { readonly password: string } }>({
    ...optionsOf(ROUTES.chooseFirstPassword),
    handler: async (request, reply) => {
      if (firstPassword === undefined) return refuse(reply, NO_SERVICE);
      const answer = await firstPassword.choose({
        accountId: asking(request),
        signedIn: signInCookies.waitingOf(request),
        password: new Secret(request.body.password),
      });
      if (answer.ok) {
        signInCookies.dropWaiting(reply);
        signInCookies.keepSession(reply, answer.token);
        reply.header(PAGE_HEADER, sessionActors.pageTokenOf(answer.token));
        return reply.code(204).send();
      }
      switch (answer.reason) {
        case 'invalid': {
          const { problems } = answer;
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
