import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type Account,
  type Accounts,
  type Door,
  type FirstAdmin,
  type FirstAdminRequest,
  type OwnPassword,
  type PasswordAuthProvider,
  type ServiceSignIn,
  type ServiceSignOut,
  type Sessions,
  type SignInMethod,
  type SignInRequest,
  type SignOutAtService,
  type WhoIsSignedIn,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AppConfig } from '../config.js';
import { optionsOf, refuse } from '../http/shared-route.js';
import { askToWait } from '../http/ask-to-wait.js';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';

export interface SignInRoutesDependencies {
  readonly accounts: Pick<Accounts, 'find'>;
  readonly sessions: Pick<Sessions, 'end' | 'find' | 'look'>;
  readonly firstAdmin: FirstAdmin;
  /** Undefined when nobody signs in with a password. */
  readonly passwordSignIn: PasswordAuthProvider | undefined;
  /** Undefined when nobody signs in through a service. */
  readonly serviceSignIn: Pick<ServiceSignIn, 'forgetWaiting'> | undefined;
  /** As `serviceSignIn`. */
  readonly serviceSignOut: Pick<ServiceSignOut, 'addressFor'> | undefined;
  readonly ownPassword: Pick<OwnPassword, 'canChange'>;
  readonly signInCookies: SignInCookies;
  readonly config: Pick<AppConfig, 'baseUrl' | 'service'>;
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
}

const NO_DETAILS = {} as const;
const WRONG_LOGIN = {
  statusCode: 401,
  message: 'The email address or the password is not right',
  reason: 'wrong-login',
  details: NO_DETAILS,
} as const;
export const NO_PASSWORDS = {
  statusCode: 403,
  message: 'Nobody signs in with a password here. Use the sign-in service',
  reason: 'passwords-off',
  details: NO_DETAILS,
} as const;
const WRONG_CODE = {
  statusCode: 403,
  message: 'This is not the code. The log of the app says which one to use',
  reason: 'wrong-code',
  details: NO_DETAILS,
} as const;
const SECOND_ACCOUNT = {
  statusCode: 409,
  message: 'This will be a second account for this address. Send evenIfSecond if that is right',
  reason: 'will-be-second-account',
  details: NO_DETAILS,
} as const;
const NOTHING_TO_SET_UP = {
  statusCode: 409,
  message: 'There is nothing to set up. Go to the page to sign in',
  reason: 'nothing-to-set-up',
  details: NO_DETAILS,
} as const;

/**
 * Signing in and out, and making the first admin. Only this and `installServiceSignInRoutes` give a session
 * to a browser, and always a new one. Whatever the browser had before is never taken over, so nobody can prepare
 * a session for somebody else.
 */
export function installSignInRoutes(
  app: FastifyInstance,
  dependencies: SignInRoutesDependencies,
): void {
  const { accounts, sessions, firstAdmin, passwordSignIn, serviceSignIn, ownPassword } =
    dependencies;
  const { serviceSignOut, signInCookies, sessionActors, config } = dependencies;

  app.route({
    ...optionsOf(ROUTES.door),
    handler: async (): Promise<Door> => ({
      needsFirstAdmin: await firstAdmin.isNeeded(),
      takesCode: await firstAdmin.isOpen(),
      takesPasswords: passwordSignIn !== undefined,
      service: config.service && { name: config.service.name },
      needsHttps: config.baseUrl.startsWith('https:'),
    }),
  });

  app.route({
    ...optionsOf(ROUTES.whoIsSignedIn),
    handler: async (request, reply) => {
      const token = signInCookies.sessionOf(request);
      // The access check looked as well, and does not say how the session began.
      const session = token && (await sessions.find(token));
      const account = session && (await accounts.find(session.accountId));
      // Only when the session ended a moment ago, after the access check.
      if (!token || !account) return refuse(reply, { statusCode: 401, message: 'Sign in first' });
      return greet(reply, token, account, session.method);
    },
  });

  app.route<{ Body: SignInRequest }>({
    ...optionsOf(ROUTES.signIn),
    handler: async (request, reply) => {
      if (passwordSignIn === undefined) return refuse(reply, NO_PASSWORDS);
      const { email, password } = request.body;
      const before = signInCookies.sessionOf(request);
      const result = await passwordSignIn.signIn({
        email,
        password: new Secret(password),
        from: request.visitorAddress,
        browser: signInCookies.browserOf(request),
        session: before,
      });
      if (!result.ok) {
        return result.reason === 'wait'
          ? askToWait(reply, result.seconds)
          : refuse(reply, WRONG_LOGIN);
      }
      // One of the same account has ended with the sign-in. The browser forgets one of somebody else now
      // too, so nobody could sign out of it any more.
      if (before !== undefined) await sessions.end(before);
      const account = await accounts.find(result.accountId);
      if (account === undefined) return refuse(reply, WRONG_LOGIN);
      signInCookies.keep(reply, result);
      return greet(reply, result.token, account, 'local');
    },
  });

  app.route({
    ...optionsOf(ROUTES.signOut),
    handler: async (request, reply): Promise<SignOutAtService | typeof reply> => {
      const token = signInCookies.sessionOf(request);
      // It does not say any more how it began when it is over. Asks nobody, also when the service is away.
      const session = token && (await sessions.look(token));
      if (token !== undefined) await sessions.end(token);
      // Whoever signs in here next must not go on with it, and neither must a copy of the cookie.
      serviceSignIn?.forgetWaiting(signInCookies.waitingOf(request));
      signInCookies.dropWaiting(reply);
      signInCookies.dropSession(reply);
      // Only now, so that the session is over whatever the service does.
      const atService =
        token && session?.method === 'service'
          ? await serviceSignOut?.addressFor(token)
          : undefined;
      if (atService === undefined) return reply.code(204).send();
      const { redirectUrl: goTo, sentBackWith } = atService;
      return { goTo, sentBackWith };
    },
  });

  app.route<{ Body: FirstAdminRequest }>({
    ...optionsOf(ROUTES.makeFirstAdmin),
    handler: async (request, reply) => {
      const { code, displayName, email, password, evenIfSecond } = request.body;
      const result = await firstAdmin.setUp({
        code: new Secret(code),
        displayName,
        email,
        password: new Secret(password),
        from: request.visitorAddress,
        evenIfSecond,
      });
      // Without a session: the page signs in with the same words, as everybody does.
      if (result.ok) return reply.code(204).send();
      switch (result.reason) {
        case 'closed':
          return refuse(reply, NOTHING_TO_SET_UP);
        case 'will-be-second-account':
          return refuse(reply, SECOND_ACCOUNT);
        case 'wrong-code':
          return refuse(reply, WRONG_CODE);
        case 'wait':
          return askToWait(reply, result.seconds);
        case 'invalid': {
          const { problems } = result;
          return refuse(reply, { statusCode: 400, message: 'Something has to change', problems });
        }
      }
    },
  });

  /** Says who is signed in, and gives the page what it has to bring along with each change. */
  async function greet(
    reply: FastifyReply,
    token: Secret,
    account: Account,
    signedInWith: SignInMethod,
  ): Promise<WhoIsSignedIn> {
    const { id, displayName, email, role } = account;
    const canChangePassword = await ownPassword.canChange(id);
    reply.header(PAGE_HEADER, sessionActors.pageTokenOf(token));
    return { id, displayName, email, role, signedInWith, canChangePassword };
  }
}
