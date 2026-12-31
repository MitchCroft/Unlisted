import {
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  PAGE_HEADER,
  SESSION_ADDRESS,
  Secret,
  type Account,
  type AccountProblem,
  type Accounts,
  type Door,
  type FirstAdmin,
  type FirstAdminRequest,
  type PasswordAuthProvider,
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
  readonly sessionActors: Pick<SessionActorSource, 'pageTokenOf'>;
}

const text = (maxLength: number) => ({ type: 'string', minLength: 1, maxLength }) as const;
const login = { email: text(254), password: text(256) };
const fields = <T extends object>(properties: T) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});

/** Strangers can send to these, and nobody types that much. */
const bodyLimit = 16 * 1024;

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
  const { accounts, sessions, firstAdmin, passwordSignIn, signInCookies, sessionActors } =
    dependencies;

  app.get(DOOR_ADDRESS, { config: { access: 'public' } }, async (): Promise<Door> => ({
    needsFirstAdmin: await firstAdmin.isOpen(),
    takesPasswords: passwordSignIn !== undefined,
  }));

  app.get(SESSION_ADDRESS, { config: { access: 'signed-in' } }, async (request, reply) => {
    const token = signInCookies.sessionOf(request);
    const account = request.actor && (await accounts.find(request.actor.accountId));
    // Only when the session ended a moment ago, after the access check.
    if (!token || !account) return refuse(reply, { statusCode: 401, message: 'Sign in first' });
    return greet(reply, token, account);
  });

  app.post<{ Body: SignInRequest }>(
    SESSION_ADDRESS,
    { config: { access: 'public' }, bodyLimit, schema: { body: fields(login) } },
    async (request, reply) => {
      if (passwordSignIn === undefined) return refuse(reply, NO_PASSWORDS);
      const { email, password } = request.body;
      const result = await passwordSignIn.signIn({
        email,
        password: new Secret(password),
        from: request.visitorAddress,
        browser: signInCookies.browserOf(request),
      });
      if (!result.ok) {
        return result.reason === 'wait'
          ? askToWait(reply, result.seconds)
          : refuse(reply, WRONG_LOGIN);
      }
      // The browser forgets this one now, so nobody could sign out of it any more.
      const before = signInCookies.sessionOf(request);
      if (before !== undefined) await sessions.end(before);
      const account = await accounts.find(result.accountId);
      if (account === undefined) return refuse(reply, WRONG_LOGIN);
      signInCookies.keep(reply, result);
      return greet(reply, result.token, account);
    },
  );

  app.delete(SESSION_ADDRESS, { config: { access: 'signed-in' } }, async (request, reply) => {
    const token = signInCookies.sessionOf(request);
    if (token !== undefined) await sessions.end(token);
    signInCookies.dropSession(reply);
    return reply.code(204).send();
  });

  app.post<{ Body: FirstAdminRequest }>(
    FIRST_ADMIN_ADDRESS,
    {
      config: { access: 'public' },
      bodyLimit,
      schema: { body: fields({ code: text(200), displayName: text(200), ...login }) },
    },
    async (request, reply) => {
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
  );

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
  return reply.code(statusCode).send({ statusCode, error: NAMES[statusCode], ...rest });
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
