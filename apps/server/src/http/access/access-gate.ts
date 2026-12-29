import type { IncomingHttpHeaders } from 'node:http';
import type {
  FastifyContextConfig,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RouteOptions,
} from 'fastify';
import {
  asAccountId,
  asPersonId,
  type AccessService,
  type Actor,
  type Logger,
} from '@unlisted/core';
import {
  dropIgnoredQuery,
  openInputProblems,
  undeclaredInput,
  type UnknownQuery,
} from './declared-input.js';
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

/**
 * Fastify copies a route's `config` once, when it adds the route, and requests carry that copy. This
 * key puts the gate's own record of the route in it, so a request can be matched to the record.
 */
const RECORD = Symbol('route record of the access gate');

declare module 'fastify' {
  interface FastifyContextConfig {
    access?: RouteAccess;
    unknownQuery?: UnknownQuery;
    [RECORD]?: RegisteredRoute;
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
 * A route's declaration is copied when the route is added, after all such hooks. The route list and
 * the check use only that copy, so nothing that changes the route or its `config` later, not even a
 * request to it, changes who may use it.
 *
 * A "not found" handler is not a route: it is open to anyone and must never serve a person's data.
 */
export function installAccessGate(
  app: FastifyInstance,
  dependencies: AccessGateDependencies,
): void {
  const registered: RegisteredRoute[] = [];
  const declaredRoutes: DeclaredRoute[] = [];
  let checked = false;
  app.decorate('declaredRoutes', declaredRoutes);
  app.decorateRequest('actor', null);

  app.addHook('onRoute', function (route) {
    // Fastify would still serve a route added from an onReady hook, without any hooks, if the
    // caller swallowed its error. Throwing here stops the route before it reaches the router.
    if (checked) {
      throw new Error(`${route.url} was added after the start-up check of routes`);
    }
    // Fastify reuses `route` for another address, so the address is copied now.
    const record: RegisteredRoute = {
      url: route.url,
      methods: [route.method].flat(),
      mayHaveTwin: route.routePath === '',
      route,
      scope: this,
      declared: undefined,
    };
    registered.push(record);
    // Hooks that run after this one may still declare the route. A hook added now goes to the end of
    // the hooks that Fastify is running for this route, so it runs when they are done. If it ever
    // did not, the route would count as undeclared and the server would not start.
    this.addHook('onRoute', (added) => {
      if (added !== route) return;
      record.declared = copyDeclaration(route.config);
      // A new object, because the old one may be frozen or shared with other routes.
      route.config = { ...route.config, [RECORD]: record };
    });
  });

  app.addHook('onReady', (done) => {
    checked = true;
    const problems: string[] = [];
    for (const entry of [...registered, ...slashTwins(app, registered)]) {
      const { url, methods, route, scope, declared } = entry;
      const access = declared?.access;
      const found = [
        ...routeProblems({ url, access, schema: route.schema }),
        ...openInputProblems(route, scope, declared?.unknownQuery),
      ];
      const ignoresUnknownQuery = declared?.unknownQuery === 'ignore';
      for (const method of methods) {
        problems.push(...found.map((problem) => `${method} ${url} ${problem}`));
        if (access !== undefined) {
          declaredRoutes.push(Object.freeze({ method, url, access, ignoresUnknownQuery }));
        }
      }
    }
    done(
      problems.length === 0
        ? undefined
        : new Error(`The server cannot start:\n- ${problems.join('\n- ')}`),
    );
  });

  const recordOf = recordFinder();
  // onRequest is the first hook, so a refused request's body is never read.
  app.addHook('onRequest', async (request, reply) => {
    const record = recordOf(request);
    if (record === undefined && request.is404) return;
    const declared = record?.declared;
    let refusal: Refusal | undefined;
    try {
      refusal =
        (await check(request, declared?.access, dependencies)) ??
        checkInput(request, declared?.unknownQuery);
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

interface RegisteredRoute {
  readonly url: string;
  readonly methods: readonly string[];
  readonly mayHaveTwin: boolean;
  readonly route: RouteOptions;
  /** The app or plug-in that added the route, whose settings apply to it. */
  readonly scope: FastifyInstance;
  /** Set once, when every hook that may declare the route has run. */
  declared: Declaration | undefined;
}

/** The gate's own copy of what a route's `config` said when the route was added. */
interface Declaration {
  /** Undefined if the route declared nothing that the gate understands. */
  readonly access: RouteAccess | undefined;
  /** Not checked yet: the start-up check refuses anything but 'ignore'. */
  readonly unknownQuery: unknown;
}

function copyDeclaration(config: FastifyContextConfig | undefined): Declaration {
  // parseAccess never returns the object it was given. The route list hands out this copy.
  const access = parseAccess(config?.access);
  return { access: Object.freeze(access), unknownQuery: config?.unknownQuery };
}

/**
 * Finds the record of the route that a request is for. Handlers can write to the `config` that all
 * requests to a route share, even to the record in it. So it is read only on the first request, before
 * any handler could reach it, and from then on the object itself stands for the route.
 */
function recordFinder(): (request: FastifyRequest) => RegisteredRoute | undefined {
  const known = new WeakMap<object, RegisteredRoute>();
  return (request) => {
    const { config } = request.routeOptions;
    const found = known.get(config) ?? config[RECORD];
    if (found !== undefined) known.set(config, found);
    return found;
  };
}

/**
 * A "/" route under a prefix is served with and without the final slash, but Fastify announces only
 * the address without it. The router is asked for the other one, so the route list is complete.
 */
function slashTwins(
  app: FastifyInstance,
  registered: readonly RegisteredRoute[],
): RegisteredRoute[] {
  const announced = new Set(
    registered.flatMap(({ url, methods }) => methods.map((method) => `${method} ${url}`)),
  );
  return registered.flatMap(({ url, methods, mayHaveTwin, route, scope, declared }) => {
    if (!mayHaveTwin) return [];
    const twin = `${url}/`;
    const { constraints } = route;
    const missing = methods.filter(
      (method) =>
        !announced.has(`${method} ${twin}`) &&
        app.hasRoute({ method, url: twin, ...(constraints && { constraints }) }),
    );
    return missing.length === 0
      ? []
      : [{ url: twin, methods: missing, mayHaveTwin: false, route, scope, declared }];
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
  undeclaredQuery: {
    statusCode: 400,
    error: 'Bad Request',
    message: 'This address takes no query fields',
  },
  undeclaredBody: {
    statusCode: 400,
    error: 'Bad Request',
    message: 'This address takes no request body',
  },
  checkFailed: { statusCode: 500, error: 'Internal Server Error', message: 'Something went wrong' },
} as const satisfies Record<string, Refusal>;

async function check(
  request: FastifyRequest,
  declared: RouteAccess | undefined,
  { access, actorSource }: AccessGateDependencies,
): Promise<Refusal | undefined> {
  if (declared === 'public') return undefined;

  const actor = parseActor(await actorSource.actorFor(request));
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

/** Fastify checks input against a route's schema. This covers the parts that have no schema. */
function checkInput(request: FastifyRequest, unknownQuery: unknown): Refusal | undefined {
  if (unknownQuery === 'ignore') dropIgnoredQuery(request);
  const undeclared = undeclaredInput(request);
  if (undeclared === undefined) return undefined;
  return undeclared === 'query' ? REFUSALS.undeclaredQuery : REFUSALS.undeclaredBody;
}

/** Anything but a complete account counts as nobody, whatever the types promise. */
function parseActor(value: unknown): Actor | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  if (!('accountId' in value) || !('role' in value)) return undefined;
  const { accountId, role } = value;
  if (typeof accountId !== 'string' || accountId === '') return undefined;
  if (role !== 'admin' && role !== 'user') return undefined;
  return { accountId: asAccountId(accountId), role };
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
