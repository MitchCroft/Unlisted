import {
  PAGE_HEADER,
  ROUTES,
  Secret,
  type Account,
  type AccountProblem,
  type Accounts,
  type Door,
  type ErrorAnswer,
  type FirstAdmin,
  type FirstAdminRequest,
  type PasswordAuthProvider,
  type Route,
  type Sessions,
  type SignInRefusal,
  type SignInRequest,
  type WhoIsSignedIn,
} from '@unlisted/core';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { SessionActorSource } from './session-actor-source.js';
import type { SignInCookies } from './sign-in-cookies.js';

export interface SignInRoutesDependencies {
  readonly accounts: Pick<Accounts, 'find'>;
  readonly sessions: Pick<Sessions, 'end'>;
  readonly firstAdmin: FirstAdmin;
  /** Undefined when nobody signs in with a password. */
  readonly passwordSignIn: PasswordAuthProvider | undefined;
  readonly signInCookies: SignInCookies;
  readonly config: { readonly baseUrl: string };
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
}

/** Strangers can send to these, and nobody types that much. */
const bodyLimit = 16 * 1024;

/** The address, who may call it and what goes in, from the one list that the pages of the app use as well. */
const optionsOf = ({ method, url, access, body }: Route) => ({
  method,
  url,
  config: { access },
  bodyLimit,
  ...(body === undefined ? {} : { schema: { body: body.schema } }),
});

const NO_DETAILS = {} as const;
const WRONG_LOGIN = {
  statusCode: 401,
  message: 'The email address or the password is not right',
  reason: 'wrong-login',
  details: NO_DETAILS,
} as const;
const NO_PASSWORDS = {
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
const NOTHING_TO_SET_UP = {
  statusCode: 409,
  message: 'There is nothing to set up. Go to the page to sign in',
  reason: 'nothing-to-set-up',
  details: NO_DETAILS,
} as const;

/**
 * Signing in and out, and making the first admin. This is the only place that gives a session to a browser,
 * and it always gives a new one. Whatever the browser had before is never taken over, so nobody can prepare
 * a session for somebody else.
 */
export function installSignInRoutes(
  app: FastifyInstance,
  dependencies: SignInRoutesDependencies,
): void {
  const { accounts, sessions, firstAdmin, passwordSignIn, signInCookies, sessionActors, config } =
    dependencies;

  app.route({
    ...optionsOf(ROUTES.door),
    handler: async (): Promise<Door> => ({
      needsFirstAdmin: await firstAdmin.isOpen(),
      takesPasswords: passwordSignIn !== undefined,
      needsHttps: config.baseUrl.startsWith('https:'),
    }),
  });

  app.route({
    ...optionsOf(ROUTES.whoIsSignedIn),
    handler: async (request, reply) => {
      const token = signInCookies.sessionOf(request);
      const account = request.actor && (await accounts.find(request.actor.accountId));
      // Only when the session ended a moment ago, after the access check.
      if (!token || !account) return refuse(reply, { statusCode: 401, message: 'Sign in first' });
      return greet(reply, token, account);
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
      return greet(reply, result.token, account);
    },
  });

  app.route({
    ...optionsOf(ROUTES.signOut),
    handler: async (request, reply) => {
      const token = signInCookies.sessionOf(request);
      if (token !== undefined) await sessions.end(token);
      signInCookies.dropSession(reply);
      return reply.code(204).send();
    },
  });

  app.route<{ Body: FirstAdminRequest }>({
    ...optionsOf(ROUTES.makeFirstAdmin),
    handler: async (request, reply) => {
      const { code, displayName, email, password } = request.body;
      const result = await firstAdmin.setUp({
        code: new Secret(code),
        displayName,
        email,
        password: new Secret(password),
        from: request.visitorAddress,
      });
      // Without a session: the page signs in with the same words, as everybody does.
      if (result.ok) return reply.code(204).send();
      switch (result.reason) {
        case 'closed':
          return refuse(reply, NOTHING_TO_SET_UP);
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
  function greet(reply: FastifyReply, token: Secret, account: Account): WhoIsSignedIn {
    reply.header(PAGE_HEADER, sessionActors.pageTokenOf(token));
    const { id, displayName, email, role } = account;
    return { id, displayName, email, role };
  }
}

const NAMES = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  409: 'Conflict',
  429: 'Too Many Requests',
} as const;

type Refusal = {
  readonly statusCode: keyof typeof NAMES;
  readonly message: string;
  readonly problems?: readonly AccountProblem[];
} & (SignInRefusal | { readonly reason?: undefined });

function refuse(reply: FastifyReply, { statusCode, ...rest }: Refusal): FastifyReply {
  const answer: ErrorAnswer = { statusCode, error: NAMES[statusCode], ...rest };
  return reply.code(statusCode).send(answer);
}

/** The same for everybody, also for an address that nobody has. */
function askToWait(reply: FastifyReply, seconds: number): FastifyReply {
  return refuse(reply.header('retry-after', seconds), {
    statusCode: 429,
    message: `There were too many tries. Try again ${inWords(seconds)}`,
    reason: 'wait',
    details: { seconds },
  });
}

const inWords = (seconds: number): string => {
  const minutes = Math.ceil(seconds / 60);
  return minutes <= 1 ? 'in a minute' : `in ${String(minutes)} minutes`;
};
