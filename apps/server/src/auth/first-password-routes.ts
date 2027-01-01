import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type FirstPassword,
  type FirstPasswordAnswer,
  type ServiceSignIn,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import { askToWait } from '../http/ask-to-wait.js';
import { optionsOf, refuse, type HttpRefusal } from '../http/shared-route.js';
import { askingHere } from './connecting-routes.js';
import { NOT_READY, NO_SERVICE } from './service-sign-in-routes.js';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';
import { NO_PASSWORDS } from './sign-in-routes.js';

export interface FirstPasswordRoutesDependencies {
  /** Both are undefined when nobody signs in through a service. */
  readonly serviceSignIn: Pick<ServiceSignIn, 'begin'> | undefined;
  readonly firstPassword: Pick<FirstPassword, 'whyNot' | 'choose'> | undefined;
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
  { serviceSignIn, firstPassword, signInCookies, sessionActors }: FirstPasswordRoutesDependencies,
): void {
  app.route({
    ...optionsOf(ROUTES.beginFirstPassword),
    handler: async (request, reply) => {
      if (serviceSignIn === undefined || firstPassword === undefined) {
        return refuse(reply, NO_SERVICE);
      }
      const asks = askingHere(request, signInCookies);
      const why = await firstPassword.whyNot(asks.accountId);
      if (why !== undefined) return refuse(reply, REFUSALS[why]);
      const begun = await serviceSignIn.begin(request.visitorAddress, asks, 'sign-in-anew');
      if (!begun.ok) {
        return begun.reason === 'wait' ? askToWait(reply, begun.seconds) : refuse(reply, NOT_READY);
      }
      signInCookies.keepBegun(reply, begun.login);
      return reply.send({ goTo: begun.redirectUrl });
    },
  });

  app.route<{ Body: { readonly password: string } }>({
    ...optionsOf(ROUTES.chooseFirstPassword),
    handler: async (request, reply) => {
      if (firstPassword === undefined) return refuse(reply, NO_SERVICE);
      const answer = await firstPassword.choose({
        ...askingHere(request, signInCookies),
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
