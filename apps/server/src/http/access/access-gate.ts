import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { asPersonId, type AccessService, type Actor, type Logger } from '@unlisted/core';
import {
  parseAccess,
  routeProblems,
  type DeclaredRoute,
  type RouteAccess,
} from './route-access.js';

/** Says which account a request comes from. Sessions will supply the real one. */
export interface ActorSource {
  actorFor(request: { readonly headers: IncomingHttpHeaders }): Promise<Actor | undefined>;
}

/** Until sessions exist, nobody is signed in. */
export const nobodySignedIn: ActorSource = { actorFor: () => Promise.resolve(undefined) };

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
  }
  interface FastifyRequest {
    /** The account asking. Null on public routes, which do not look it up. */
    actor: Actor | null;
  }
  interface FastifyInstance {
    /** Every route of the server with its declaration. Filled in when the server is ready. */
    readonly declaredRoutes: readonly DeclaredRoute[];
  }
}

export interface AccessGateDependencies {
  readonly access: AccessService;
  readonly actorSource: ActorSource;
  readonly logger: Logger;
}

/**
 * The one place that decides whether a request may reach its handler (docs/design.md, Isolation
 * rules, rule 2). Handlers never do their own check. Install it before any route or plug-in.
 *
 * Routes are checked once all of them are known, so one error names every problem, and a scope that
 * wraps third-party code can declare that code's routes with an `onRoute` hook of its own.
 *
 * A "not found" handler is not a route: it is open to anyone and must never serve a person's data.
 */
export function installAccessGate(
  app: FastifyInstance,
  dependencies: AccessGateDependencies,
): void {
  const registered: (() => { methods: string[]; url: string; access: unknown; schema: unknown })[] =
    [];
  const declaredRoutes: DeclaredRoute[] = [];
  app.decorate('declaredRoutes', declaredRoutes);
  app.decorateRequest('actor', null);

  app.addHook('onRoute', (route) => {
    // Fastify reuses `route` for another address, so the address is copied now. The declaration is
    // read later, because hooks that run after this one may still add it.
    const { url } = route;
    const methods = [route.method].flat();
    registered.push(() => ({ methods, url, access: route.config?.access, schema: route.schema }));
  });

  app.addHook('onReady', (done) => {
    const problems: string[] = [];
    for (const read of registered) {
      const { methods, ...facts } = read();
      const found = routeProblems(facts);
      const access = parseAccess(facts.access);
      for (const method of methods) {
        problems.push(...found.map((problem) => `${method} ${facts.url} ${problem}`));
        if (access !== undefined) declaredRoutes.push({ method, url: facts.url, access });
      }
    }
    done(
      problems.length === 0
        ? undefined
        : new Error(`The server cannot start:\n- ${problems.join('\n- ')}`),
    );
  });

  // onRequest is the first hook, so a refused request's body is never read.
  app.addHook('onRequest', async (request, reply) => {
    if (request.is404) return;
    let refusal: Refusal | undefined;
    try {
      refusal = await check(request, dependencies);
    } catch (error) {
      // Database errors can repeat stored values, so only the kind of error is recorded.
      dependencies.logger.error('Access check failed, request refused', {
        method: request.method,
        route: request.routeOptions.url,
        error: error instanceof Error ? error.name : typeof error,
      });
      refusal = REFUSALS.checkFailed;
    }
    if (refusal !== undefined) return refuse(reply, refusal);
  });
}

interface Refusal {
  readonly statusCode: number;
  readonly error: string;
  readonly message: string;
}

const REFUSALS = {
  notSignedIn: { statusCode: 401, error: 'Unauthorized', message: 'Sign in first' },
  notAllowed: { statusCode: 403, error: 'Forbidden', message: 'You may not do this' },
  notFound: { statusCode: 404, error: 'Not Found', message: 'Not found' },
  checkFailed: { statusCode: 500, error: 'Internal Server Error', message: 'Something went wrong' },
} as const satisfies Record<string, Refusal>;

async function check(
  request: FastifyRequest,
  { access, actorSource }: AccessGateDependencies,
): Promise<Refusal | undefined> {
  const declared = parseAccess(request.routeOptions.config.access);
  if (declared === 'public') return undefined;

  const actor = await actorSource.actorFor(request);
  if (actor === undefined) return REFUSALS.notSignedIn;
  request.actor = actor;

  if (declared === 'signed-in') return undefined;
  if (declared === 'admin') return actor.role === 'admin' ? undefined : REFUSALS.notAllowed;
  // The start-up check rules this out. If it ever happens, nobody gets in.
  if (declared === undefined) return REFUSALS.notAllowed;

  const personId = personIdOf(request.params);
  if (personId === undefined) return REFUSALS.notFound;
  const decision = await access.authorise(actor, asPersonId(personId), declared.person);
  if (decision.allowed) return undefined;
  // Someone with no access gets the same answer as for a person that does not exist, so the answer
  // does not confirm that the person exists. A delegate with too few rights already knows.
  return decision.reason === 'insufficient_right' ? REFUSALS.notAllowed : REFUSALS.notFound;
}

/** Lower case only, as the app writes them, so that one person never has two spellings. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

function personIdOf(params: unknown): string | undefined {
  if (typeof params !== 'object' || params === null || !('personId' in params)) return undefined;
  const { personId } = params;
  return typeof personId === 'string' && UUID.test(personId) ? personId : undefined;
}

function refuse(reply: FastifyReply, refusal: Refusal): FastifyReply {
  return reply.code(refusal.statusCode).send(refusal);
}
