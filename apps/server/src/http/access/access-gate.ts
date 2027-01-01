import type { IncomingHttpHeaders } from 'node:http';
import type {
  FastifyContextConfig,
  FastifyInstance,
  FastifyReply,
  FastifyRequest,
  RouteHandlerMethod,
  RouteOptions,
} from 'fastify';
import {
  OnceAnHour,
  ProblemError,
  UnreadableAccessError,
  asAccountId,
  asPersonId,
  type AccessDecision,
  type AccessService,
  type Actor,
  type Logger,
  type PageRefusal,
  type ProblemCode,
  type Timers,
} from '@unlisted/core';
import { asPlainJson, describeError, problemCodeFor } from '../errors.js';
import {
  changedInput,
  dropIgnoredQuery,
  lockInput,
  openInputProblems,
  recordInput,
  undeclaredInput,
  type DeclaredInput,
  type UnknownQuery,
} from './declared-input.js';
import { changesSomething, hasPageToken, isFromTheApp } from './forged-requests.js';
import {
  parseAccess,
  routeProblems,
  type DeclaredRoute,
  type RouteAccess,
} from './route-access.js';

/** Who a request comes from, and how a request of theirs can be told from a forged one. */
export interface Asker extends Actor {
  /** What each request that changes something has to bring along, in the header `PAGE_HEADER`. */
  readonly pageToken: string;
}

/** Says which account a request comes from. In the app, that is `SessionActorSource`. */
export interface ActorSource {
  /** With `asItIs`, also for a session that lets nobody in at this moment, and without asking anybody. */
  actorFor(
    request: { readonly headers: IncomingHttpHeaders },
    how: { readonly asItIs: boolean },
  ): Promise<Asker | undefined>;
}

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
    /** The account asking. Null on public routes, which do not look it up, and when somebody signs out. */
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
  readonly timers: Pick<Timers, 'now'>;
  readonly config: { readonly baseUrl: string };
}

/** The log of a start that fails shows only what is marked as the app's own. For whoever adds a route. */
const startProblem = (message: string): ProblemError => new ProblemError('APP-01', message);

/**
 * The one place that decides whether a request may reach its handler (docs/design.md, Isolation
 * rules, rule 2). Handlers never do their own check. Install it before any route or plug-in.
 *
 * Routes are checked once all of them are known, so one error names every problem, and a scope that
 * wraps third-party code can declare that code's routes with an `onRoute` hook of its own.
 *
 * A route's declaration is copied when the route is added, after all such hooks. The route list and
 * the check use only that copy, so nothing that changes the route or its `config` later, not even a
 * request to it, changes who may use it. What it says about its input is recorded at the same moment
 * (declared-input.ts), and so are its address and methods: the hooks before may have changed them.
 *
 * Fastify reads the schema, the validator and `attachValidation` from the route once more while the
 * server starts, so the server does not start if one of them has changed by then.
 *
 * It also refuses requests that another website makes in somebody's browser (forged-requests.ts), on every
 * route and without a way to switch that off.
 *
 * A "not found" handler is not a route: it is open to anyone and must never serve a person's data.
 */
export function installAccessGate(
  app: FastifyInstance,
  dependencies: AccessGateDependencies,
): void {
  const registered = new Set<RegisteredRoute>();
  const passed = new WeakSet<FastifyRequest>();
  const declaredRoutes: DeclaredRoute[] = [];
  let checked = false;
  app.decorate('declaredRoutes', declaredRoutes);
  app.decorateRequest('actor', null);

  app.addHook('onRoute', function (route) {
    // Fastify would still serve a route added from an onReady hook, without any hooks, if the
    // caller swallowed its error. Throwing here stops the route before it reaches the router.
    if (checked) {
      throw startProblem(`${route.url} was added after the start-up check of routes`);
    }
    const record: RegisteredRoute = {
      url: route.url,
      methods: [route.method].flat(),
      // Taken before other hooks: they can move the route, but not its twin.
      twin: route.routePath === '' ? `${route.url}/` : undefined,
      constraints: undefined,
      route,
      scope: this,
      declared: undefined,
    };
    registered.add(record);
    // Hooks that run after this one may still declare the route. A hook added now goes to the end of
    // the hooks that Fastify is running for this route, so it runs when they are done. If it ever
    // did not, the route would count as undeclared and the server would not start.
    this.addHook('onRoute', (added) => {
      if (added !== route) return;
      // Copied, because Fastify reuses `route` for the twin.
      record.url = route.url;
      record.methods = [route.method].flat();
      record.constraints = route.constraints && { ...route.constraints };
      const taken = record.methods.find((method) => isServed(app, method, record.url, record));
      if (taken !== undefined) {
        // Fastify would refuse it as well, but a route with several methods only after it had added
        // some of them.
        registered.delete(record);
        throw startProblem(`${taken} ${record.url} was already added`);
      }
      record.declared = copyDeclaration(route);
      route.handler = onlyIfPassed(route.handler, passed);
      // A new object, because the old one may be frozen or shared with other routes.
      route.config = { ...route.config, [RECORD]: record };
    });
  });

  app.addHook('onReady', (done) => {
    checked = true;
    const problems: string[] = [];
    for (const entry of [...registered, ...slashTwins(app, [...registered])]) {
      const { url, methods, route, scope, declared } = entry;
      const access = declared?.access;
      const found = routeProblems({ url, access, schema: declared?.input.schema });
      if (declared !== undefined) {
        found.push(...openInputProblems({ url, methods, scope, ...declared }));
        // A twin shares its route's options, so it need not be named again.
        const changed = registered.has(entry)
          ? [...changedAddress(entry), ...changedInput(route, declared.input)]
          : [];
        for (const what of changed) {
          found.push(
            `had its ${what} changed after it was added, when it no longer counts: set it with the route or in an onRoute hook`,
          );
        }
      }
      const ignoresUnknownQuery = declared?.unknownQuery === 'ignore';
      for (const method of methods) {
        problems.push(...found.map((problem) => `${method} ${url} ${problem}`));
        if (access !== undefined) {
          declaredRoutes.push(Object.freeze({ method, url, access, ignoresUnknownQuery }));
        }
      }
    }
    if (problems.length === 0) {
      for (const { declared } of registered) if (declared) lockInput(declared.input);
    }
    done(
      problems.length === 0
        ? undefined
        : startProblem(`The server cannot start:\n- ${problems.join('\n- ')}`),
    );
  });

  const recordOf = recordFinder();
  const elsewhere = new OnceAnHour(dependencies.timers);
  // onRequest is the first hook, so a refused request's body is never read.
  app.addHook('onRequest', async (request, reply) => {
    const record = recordOf(request);
    if (record === undefined && request.is404) return;
    const declared = record?.declared;
    let refusal: Refusal | undefined;
    try {
      refusal =
        checkOrigin(request, dependencies, elsewhere) ??
        (await check(request, declared?.access, dependencies)) ??
        checkInput(request, declared);
    } catch (error) {
      refusal = { ...REFUSALS.checkFailed, problemCode: problemCodeFor(error, request) };
      asPlainJson(reply);
      log('Access check failed, request refused', error, request, dependencies.logger);
    }
    if (refusal !== undefined) return refuse(reply, refusal);
    passed.add(request);
  });
}

/** Never throws: a request is refused in the same way whether or not the failure can be logged. */
function log(message: string, error: unknown, request: FastifyRequest, logger: Logger): void {
  try {
    // Database errors can repeat stored values, so only the kind of error is recorded.
    logger.error(message, describeError(error, request));
  } catch {
    // There is nowhere left to report it.
  }
}

/**
 * Runs a handler only for a request that passed the gate. If Fastify refuses a route halfway through
 * adding it, and the caller swallows the error, it serves what it had added without any hooks, so the
 * gate never sees those requests.
 */
function onlyIfPassed(
  handler: RouteHandlerMethod,
  passed: WeakSet<FastifyRequest>,
): RouteHandlerMethod {
  return function (request, reply) {
    if (!passed.has(request)) return refuse(reply, REFUSALS.notAllowed);
    return handler.call(this, request, reply);
  };
}

interface RegisteredRoute {
  /** The address and methods that are served: set again when every hook has run. */
  url: string;
  methods: readonly string[];
  /** The same address with a final slash, if Fastify may serve that too without announcing it. */
  readonly twin: string | undefined;
  constraints: RouteOptions['constraints'];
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
  readonly input: DeclaredInput;
}

function copyDeclaration(route: RouteOptions): Declaration {
  const config: FastifyContextConfig | undefined = route.config;
  // parseAccess never returns the object it was given. The route list hands out this copy.
  const access = parseAccess(config?.access);
  return {
    access: Object.freeze(access),
    unknownQuery: config?.unknownQuery,
    input: recordInput(route),
  };
}

/** Only a hook that adds itself behind the gate's own can still move a route. */
function changedAddress({ url, methods, twin, route }: RegisteredRoute): string[] {
  const changed: string[] = [];
  if (route.url !== url && route.url !== twin) changed.push('address');
  if ([route.method].flat().join() !== methods.join()) changed.push('methods');
  return changed;
}

/** Asks the router, which knows best which addresses count as the same one. */
function isServed(
  app: FastifyInstance,
  method: string,
  url: string,
  { constraints }: Pick<RegisteredRoute, 'constraints'>,
): boolean {
  return app.hasRoute({
    method,
    url,
    ...(constraints && { constraints }),
  });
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
  return registered.flatMap((record) => {
    const { twin, methods } = record;
    if (twin === undefined) return [];
    const missing = methods.filter(
      (method) => !announced.has(`${method} ${twin}`) && isServed(app, method, twin, record),
    );
    return missing.length === 0 ? [] : [{ ...record, url: twin, methods: missing }];
  });
}

interface Refusal {
  readonly statusCode: number;
  readonly error: string;
  readonly message: string;
  /** When the check itself failed, or when the operator can do something about it. */
  readonly problemCode?: ProblemCode;
  /** When the page can do something about it. */
  readonly reason?: PageRefusal['reason'];
  readonly details?: PageRefusal['details'];
}

const REFUSALS = {
  notSignedIn: { statusCode: 401, error: 'Unauthorized', message: 'Sign in first' },
  notAllowed: { statusCode: 403, error: 'Forbidden', message: 'You may not do this' },
  forged: {
    statusCode: 403,
    error: 'Forbidden',
    message: 'This did not come from a page of the app. Load the page again',
  },
  // Only for somebody who is signed in, and for a request that says that it comes from the app.
  outOfDate: {
    statusCode: 403,
    error: 'Forbidden',
    message: 'This page is not up to date any more. Load it again',
    reason: 'page-out-of-date',
    details: {},
  },
  openedElsewhere: {
    statusCode: 403,
    error: 'Forbidden',
    message: 'This works only at the address that is set as BASE_URL. Open the app there',
    problemCode: 'ADDRESS-01',
  },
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

const CANNOT_TELL =
  'Nobody can tell whether an account may see a person, because what is stored about that is damaged. ' +
  'The answer was "not found"';

const OPENED_ELSEWHERE =
  'Somebody has tried to change something from another address than the one in BASE_URL, and it was ' +
  'refused. If nobody can sign in, BASE_URL is not the address at which people open the app. Otherwise ' +
  'another website may have tried it, and there is nothing to do. This is logged once an hour at most';

/** Before anything looks at who is asking, because it is the same for everybody. */
function checkOrigin(
  request: FastifyRequest,
  { config, logger }: AccessGateDependencies,
  elsewhere: OnceAnHour,
): Refusal | undefined {
  if (!changesSomething(request) || isFromTheApp(request, config.baseUrl)) return undefined;
  const { origin } = request.headers;
  // A browser writes "null" when it does not want to say from where.
  if (origin === undefined || origin === '' || origin === 'null') return REFUSALS.forged;
  elsewhere.run(() => {
    logger.warn(OPENED_ELSEWHERE, { problemCode: REFUSALS.openedElsewhere.problemCode });
  });
  return REFUSALS.openedElsewhere;
}

async function check(
  request: FastifyRequest,
  declared: RouteAccess | undefined,
  { access, actorSource, logger }: AccessGateDependencies,
): Promise<Refusal | undefined> {
  if (declared === 'public') return undefined;

  const answer: unknown = await actorSource.actorFor(request, {
    asItIs: declared === 'own-session',
  });
  const actor = parseActor(answer);
  if (actor === undefined) return REFUSALS.notSignedIn;
  if (changesSomething(request) && !hasPageToken(request, answer)) return REFUSALS.outOfDate;
  // Nobody is signed in by this, so the handler knows nobody.
  if (declared === 'own-session') return undefined;
  // Without the token, which no handler needs.
  request.actor = actor;

  if (declared === 'signed-in') return undefined;
  if (declared === 'admin') return actor.role === 'admin' ? undefined : REFUSALS.notAllowed;
  // The start-up check rules this out. If it ever happens, nobody gets in.
  if (declared === undefined) return REFUSALS.notAllowed;

  const personId = personIdOf(request.params);
  if (personId === undefined) return REFUSALS.notFound;
  let decision: AccessDecision;
  try {
    decision = await access.authorise(actor, asPersonId(personId), declared.person);
  } catch (error) {
    if (!(error instanceof UnreadableAccessError)) throw error;
    // An error would confirm that the person exists, so only the log says what is wrong.
    log(CANNOT_TELL, error, request, logger);
    return REFUSALS.notFound;
  }
  if (decision.allowed) return undefined;
  // Someone with no access gets the same answer as for a person that does not exist, so the answer
  // does not confirm that the person exists. A delegate with too few rights already knows.
  return decision.reason === 'insufficient_right' ? REFUSALS.notAllowed : REFUSALS.notFound;
}

/** Fastify checks input against a route's schema. This covers the parts that have no schema. */
function checkInput(
  request: FastifyRequest,
  declared: Declaration | undefined,
): Refusal | undefined {
  // `check` has refused such a route already.
  if (declared === undefined) return REFUSALS.notAllowed;
  if (declared.unknownQuery === 'ignore') dropIgnoredQuery(request, declared.input);
  const undeclared = undeclaredInput(request, declared.input);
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
