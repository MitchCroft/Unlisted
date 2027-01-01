import {
  ROUTES,
  SERVICE_RETURN_ADDRESS,
  pageAfterService,
  type Accounts,
  type GoToService,
  type Logger,
  type ServiceSignIn,
  type ServiceSignInResult,
  type Sessions,
} from '@unlisted/core';
import type { FastifyInstance } from 'fastify';
import type { AppConfig } from '../config.js';
import { askToWait } from '../http/ask-to-wait.js';
import { addRoute, optionsOf, refuse } from '../http/shared-route.js';
import { whatWentWrong } from '../what-went-wrong.js';
import type { SignInCookies } from './sign-in-cookies.js';
import { describeSignIn } from './sign-in-settings.js';

export interface ServiceSignInRoutesDependencies {
  readonly accounts: Pick<Accounts, 'countOfOtherServices'>;
  /** Undefined when nobody signs in through a service. */
  readonly serviceSignIn: Pick<ServiceSignIn, 'begin' | 'finish' | 'forgetWaiting'> | undefined;
  readonly sessions: Pick<Sessions, 'end'>;
  readonly signInCookies: SignInCookies;
  readonly config: Pick<AppConfig, 'service' | 'waysToSignIn'>;
  readonly logger: Logger;
}

export const NO_SERVICE = {
  statusCode: 409,
  message: 'Nobody signs in through a service here. Go to the page to sign in',
  reason: 'no-service',
  details: {},
} as const;
/** Strangers can ask for this, so it does not say what is wrong. The log does. */
export const NOT_READY = {
  statusCode: 503,
  message: 'Signing in through the service does not work at the moment. Try again later',
  reason: 'service-not-ready',
  details: {},
  problemCode: 'APP-01',
} as const;

/** Whoever has just become an admin sees first whether the app is set up right, as the first one does. */
const PAGE_OF_NEW_ADMIN = '/admin/start-check';
const FIRST_PAGE = '/';
/** The page about one's own account. It asks for the password to connect it, or for the first one. */
const PAGE_OF_ACCOUNT = '/account';

/**
 * What the standard and its extensions put into the return address (RFC 6749, RFC 9207), and far more than
 * any service needs for it. Each one can be there once. The gate drops everything else, because services add
 * fields of their own.
 */
const FIELDS = ['code', 'state', 'iss', 'error', 'error_description', 'error_uri'] as const;
const LONGEST_FIELD = 4096;
type ReturnQuery = Readonly<Partial<Record<(typeof FIELDS)[number], string>>>;

/**
 * Signing in through the sign-in service: the way there and the way back. Like `installSignInRoutes`, it
 * always gives the browser a new session.
 *
 * The return address sends the browser only to the few pages that are written here, or once more to the
 * service in the settings. Nothing that comes in says where to, so nobody can use the address of the app to
 * lead somebody elsewhere.
 *
 * Both are limited by how often a visitor can begin (`LOGINS` in core). A return that no login here belongs
 * to is over before anything is asked, and each one that does uses its login up.
 */
export function installServiceSignInRoutes(
  app: FastifyInstance,
  {
    accounts,
    serviceSignIn,
    sessions,
    signInCookies,
    config,
    logger,
  }: ServiceSignInRoutesDependencies,
): void {
  addRoute(app, ROUTES.signInSettings, async () =>
    describeSignIn(config, await accounts.countOfOtherServices()),
  );

  app.route({
    ...optionsOf(ROUTES.beginAtService),
    handler: async (request, reply): Promise<GoToService | typeof reply> => {
      if (serviceSignIn === undefined) return refuse(reply, NO_SERVICE);
      const begun = await serviceSignIn.begin(request.visitorAddress);
      if (!begun.ok) {
        return begun.reason === 'wait' ? askToWait(reply, begun.seconds) : refuse(reply, NOT_READY);
      }
      // One that had begun here before is over: only the last one can be finished.
      signInCookies.keepBegun(reply, begun.login);
      return { goTo: begun.redirectUrl };
    },
  });

  app.route<{ Querystring: ReturnQuery }>({
    method: 'GET',
    url: SERVICE_RETURN_ADDRESS,
    config: { access: 'public', unknownQuery: 'ignore' },
    // A look at the address, as some programs take it at every link, must not use the login up.
    exposeHeadRoute: false,
    schema: {
      querystring: {
        type: 'object',
        additionalProperties: false,
        properties: Object.fromEntries(
          FIELDS.map((name) => [name, { type: 'string', maxLength: LONGEST_FIELD }]),
        ),
      },
    },
    handler: async (request, reply) => {
      if (serviceSignIn === undefined) return refuse(reply, NO_SERVICE);
      const before = signInCookies.sessionOf(request);
      const finish = async (): Promise<ServiceSignInResult> => {
        const result = await serviceSignIn.finish({
          login: signInCookies.begunOf(request),
          returned: { ...request.query },
          from: request.visitorAddress,
          session: before,
        });
        // As with a password: the browser forgets this one, so nobody could sign out of it any more.
        const isForgotten = result.ok || result.outcome === 'no-access';
        if (isForgotten && before !== undefined) await sessions.end(before);
        return result;
      };
      const result = await finish().catch((error: unknown): ServiceSignInResult => {
        logger.error(
          'A sign-in through the service failed in the app itself',
          whatWentWrong(error),
        );
        return { ok: false, outcome: 'not-possible' };
      });
      if (!result.ok && result.outcome === 'begin-again') {
        // In the place of the one that is over. The service asks the person nothing twice.
        signInCookies.keepBegun(reply, result.begun.login);
        return reply.redirect(result.begun.redirectUrl, 303);
      }
      signInCookies.dropBegun(reply);
      if (result.ok) {
        signInCookies.keepSession(reply, result.token);
        return reply.redirect(result.isNewAdmin ? PAGE_OF_NEW_ADMIN : FIRST_PAGE, 303);
      }
      if (result.waiting !== undefined) signInCookies.keepWaiting(reply, result.waiting);
      if (result.outcome === 'connect' || result.outcome === 'sign-in-anew') {
        return reply.redirect(PAGE_OF_ACCOUNT, 303);
      }
      // Whoever may not use the app is not to stay in it as somebody else.
      if (result.outcome === 'no-access') {
        serviceSignIn.forgetWaiting(signInCookies.waitingOf(request));
        signInCookies.dropWaiting(reply);
        signInCookies.dropSession(reply);
      }
      return reply.redirect(pageAfterService(result.outcome), 303);
    },
  });
}
