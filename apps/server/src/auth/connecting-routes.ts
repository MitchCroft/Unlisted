import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type AccountId,
  type ConnectAnswer,
  type DisconnectAnswer,
  type FirstPassword,
  type InSession,
  type ServiceConnections,
  type ServiceSignIn,
  type Sessions,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.js';
import { askToWait } from '../http/ask-to-wait.js';
import { optionsOf, refuse, withStatus, type HttpRefusal } from '../http/shared-route.js';
import { NOT_READY, NO_SERVICE } from './service-sign-in-routes.js';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';

export interface ConnectingRoutesDependencies {
  /** All three are undefined when nobody signs in through a service. */
  readonly serviceSignIn: Pick<ServiceSignIn, 'begin'> | undefined;
  readonly serviceConnections: ServiceConnections | undefined;
  readonly firstPassword: Pick<FirstPassword, 'next'> | undefined;
  readonly sessions: Pick<Sessions, 'find' | 'end'>;
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
  readonly signInCookies: SignInCookies;
  readonly config: Pick<AppConfig, 'service' | 'waysToSignIn'>;
}

type Reason =
  | Exclude<Extract<ConnectAnswer, { readonly ok: false }>['reason'], 'wait'>
  | Exclude<Extract<DisconnectAnswer, { readonly ok: false }>['reason'], 'wait'>;

const details = {};
const NOT_LET_IN = {
  statusCode: 403,
  message: 'Whoever signed in at the service may not use Unlisted with it',
  reason: 'not-let-in',
  details,
} as const;
const REFUSALS = {
  // The same for every address, whether or not it has an account and that has a password.
  refused: {
    statusCode: 403,
    message: 'This is not the password of the account',
    reason: 'wrong-password',
    details,
  },
  'nothing-waits': {
    statusCode: 409,
    message: 'Sign in at the service again. It took too long, or the browser did not keep it',
    reason: 'nothing-to-connect',
    details,
  },
  'person-has-account': {
    statusCode: 409,
    message: 'Whoever signed in at the service has another account here',
    reason: 'person-has-account',
    details,
    problemCode: 'SIGNIN-16',
  },
  'account-has-service': {
    statusCode: 409,
    message: 'This account is connected with somebody else of the service',
    reason: 'account-has-service',
    details,
    problemCode: 'SIGNIN-16',
  },
  'no-access': NOT_LET_IN,
  'groups-missing': NOT_LET_IN,
  'loses-admin-right': {
    statusCode: 409,
    message: 'The account would be no admin any more. Send withoutAdminRight if that is right',
    reason: 'loses-admin-right',
    details,
  },
  'no-other-way': {
    statusCode: 409,
    message: 'The service is the only way to sign in to this account',
    reason: 'no-other-way',
    details,
  },
} as const satisfies Readonly<Record<Reason, HttpRefusal>>;

interface ToConnect {
  readonly password: string;
  readonly withoutAdminRight?: boolean;
}

/**
 * Connecting an account with the sign-in service, and disconnecting it (#449). Whom it connects is only in
 * a cookie that the return address has set, as the key of what the server remembers. No request can name
 * anybody, and every one that changes something needs the password.
 */
export function installConnectingRoutes(
  app: FastifyInstance,
  {
    serviceSignIn,
    serviceConnections,
    firstPassword,
    sessions,
    sessionActors,
    signInCookies,
    config,
  }: ConnectingRoutesDependencies,
): void {
  /** With what the page has to bring along with each change from now on, as after a sign-in. */
  const keepSession = (reply: FastifyReply, token: Secret): void => {
    signInCookies.keepSession(reply, token);
    reply.header(PAGE_HEADER, sessionActors.pageTokenOf(token));
  };
  const typedIn = (request: FastifyRequest, password: string) => ({
    password: new Secret(password),
    from: request.visitorAddress,
    browser: signInCookies.browserOf(request),
  });

  app.route({
    ...optionsOf(ROUTES.whoWaits),
    handler: (request, reply) => {
      if (serviceConnections === undefined) return refuse(reply, NO_SERVICE);
      const waiting = signInCookies.waitingOf(request);
      return reply.send({ waits: serviceConnections.waitingFor(waiting, undefined) });
    },
  });

  app.route<{ Body: ToConnect }>({
    ...optionsOf(ROUTES.connectAndSignIn),
    handler: async (request, reply) => {
      if (serviceConnections === undefined) return refuse(reply, NO_SERVICE);
      const { password, withoutAdminRight = false } = request.body;
      const before = signInCookies.sessionOf(request);
      const answer = await serviceConnections.connect({
        ...typedIn(request, password),
        waiting: signInCookies.waitingOf(request),
        accountId: undefined,
        withoutAdminRight,
        session: before,
      });
      if (!answer.ok) return refuseFor(reply, answer);
      // As with a sign-in: the browser forgets this one, so nobody could sign out of it any more.
      if (before !== undefined) await sessions.end(before);
      signInCookies.dropWaiting(reply);
      if (answer.signedIn !== undefined) keepSession(reply, answer.signedIn.token);
      return reply.code(204).send();
    },
  });

  app.route({
    ...optionsOf(ROUTES.ownService),
    handler: async (request, reply) => {
      const { service, waysToSignIn } = config;
      if (serviceConnections === undefined) return reply.send({});
      const asks = askingHere(request, signInCookies);
      const connection = await serviceConnections.connectionOf(asks.accountId);
      const { connectedWith, hasPassword } = connection;
      const canDisconnect = connectedWith !== undefined && hasPassword && waysToSignIn.password;
      const waiting = signInCookies.waitingOf(request);
      const waits = serviceConnections.waitingFor(waiting, asks);
      return reply.send({
        service: {
          ...{ name: service?.name, canDisconnect, waits },
          connectedWith: connectedWith && { email: connectedWith.email },
          firstPassword: firstPassword?.next({ ...asks, signedIn: waiting }, connection),
        },
      });
    },
  });

  app.route({
    ...optionsOf(ROUTES.beginToConnect),
    handler: async (request, reply) => {
      if (serviceSignIn === undefined) return refuse(reply, NO_SERVICE);
      const begun = await serviceSignIn.begin(
        request.visitorAddress,
        askingHere(request, signInCookies),
      );
      if (!begun.ok) {
        return begun.reason === 'wait' ? askToWait(reply, begun.seconds) : refuse(reply, NOT_READY);
      }
      signInCookies.keepBegun(reply, begun.login);
      return reply.send({ goTo: begun.redirectUrl });
    },
  });

  app.route<{ Body: ToConnect }>({
    ...optionsOf(ROUTES.connectOwn),
    handler: async (request, reply) => {
      if (serviceConnections === undefined) return refuse(reply, NO_SERVICE);
      const { password, withoutAdminRight = false } = request.body;
      const answer = await serviceConnections.connect({
        ...typedIn(request, password),
        waiting: signInCookies.waitingOf(request),
        ...askingHere(request, signInCookies),
        withoutAdminRight,
      });
      if (!answer.ok) return refuseFor(reply, answer);
      signInCookies.dropWaiting(reply);
      return reply.code(204).send();
    },
  });

  app.route<{ Body: Pick<ToConnect, 'password'> }>({
    ...optionsOf(ROUTES.disconnectOwn),
    handler: async (request, reply) => {
      if (serviceConnections === undefined) return refuse(reply, NO_SERVICE);
      const token = signInCookies.sessionOf(request);
      const isFromService = token && (await sessions.find(token))?.method === 'service';
      const answer = await serviceConnections.disconnect({
        ...typedIn(request, request.body.password),
        accountId: asking(request),
        session: isFromService ? token : undefined,
      });
      if (!answer.ok) return refuseFor(reply, answer);
      if (answer.token !== undefined) keepSession(reply, answer.token);
      return reply.code(204).send();
    },
  });
}

/** Who is signed in. The access check has refused everybody else before this. */
export function asking({ actor }: FastifyRequest): AccountId {
  if (actor === null) throw withStatus(401);
  return actor.accountId;
}

/** The same with their session, for what only that one can use. */
export function askingHere(request: FastifyRequest, cookies: SignInCookies): InSession {
  const accountId = asking(request);
  const session = cookies.sessionOf(request);
  if (session === undefined) throw withStatus(401);
  return { accountId, session };
}

const refuseFor = (
  reply: FastifyReply,
  answer: Extract<ConnectAnswer | DisconnectAnswer, { readonly ok: false }>,
): FastifyReply =>
  answer.reason === 'wait'
    ? askToWait(reply, answer.seconds)
    : refuse(reply, REFUSALS[answer.reason]);
