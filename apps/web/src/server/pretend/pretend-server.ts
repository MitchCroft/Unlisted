import {
  PAGE_HEADER,
  ROUTES,
  checkShape,
  type ProblemCode,
  type Refusal,
  type Route,
  type RouteName,
} from '@unlisted/core';
import type { Fetch } from '../send.js';
import { accountAnswers } from './account-answers.js';
import type { Answers } from './answers.js';
import { peopleAnswers } from './people-answers.js';
import { Refused, refuse } from './refused.js';
import { requestAnswers } from './request-answers.js';
import { World } from './world.js';

export type Behaviour =
  | { readonly kind: 'works' }
  | { readonly kind: 'slow'; readonly ms: number }
  | { readonly kind: 'fails'; readonly problemCode: ProblemCode }
  | { readonly kind: 'refuses'; readonly refusal: Refusal }
  /** Anything else, such as what a proxy in between says. */
  | { readonly kind: 'answers'; readonly status: number; readonly body: unknown }
  | { readonly kind: 'no-connection' }
  /** Does what was asked, and the page never hears of it. */
  | { readonly kind: 'loses-answer' };

const ANSWERS: Answers<RouteName> = { ...accountAnswers, ...peopleAnswers, ...requestAnswers };
const FROM_THIS_PAGE = 'made-up-for-this-page';
/** With the answers to these, a page gets what it has to bring along with each change. */
const BEGIN_OR_SAY_WHO: ReadonlySet<Route> = new Set([
  ROUTES.whoIsSignedIn,
  ROUTES.signIn,
  ROUTES.connectAndSignIn,
  ROUTES.disconnectOwn,
  ROUTES.chooseFirstPassword,
]);

interface Found {
  readonly name: RouteName;
  readonly route: Route;
  readonly params: Readonly<Record<string, string>>;
}

/**
 * Stands in for the server in tests and on its own page for developers. It answers from memory, with
 * made-up people, and it can be slow, fail, refuse, give no answer, or have nobody signed in
 * (`world.signedIn`). It checks what comes in with the same shapes as the server.
 *
 * It is no second server: it knows only as much of the rules as a screen needs to go through its steps.
 * What the app really does is tested with the real one.
 */
export class PretendServer {
  readonly world = new World();
  private forAll: Behaviour = { kind: 'works' };
  private readonly forOne = new Map<RouteName, Behaviour>();

  constructor(
    private readonly wait = (ms: number): Promise<void> =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  /** From now on, for one route or for all others. */
  behave(as: Behaviour, name?: RouteName): void {
    if (name === undefined) this.forAll = as;
    else this.forOne.set(name, as);
  }

  /** Give it to `Server` in place of the browser's own. */
  readonly fetch: Fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url, 'http://pretend.example.org');
    const found = findRoute(init.method ?? 'GET', pathname);
    const behaviour = (found && this.forOne.get(found.name)) ?? this.forAll;
    if (behaviour.kind === 'slow') await this.wait(behaviour.ms);
    if (behaviour.kind === 'no-connection') throw new TypeError('Failed to fetch');
    if (behaviour.kind === 'answers') {
      return new Response(JSON.stringify(behaviour.body), { status: behaviour.status });
    }
    try {
      if (behaviour.kind === 'fails') {
        throw new Refused(500, { problemCode: behaviour.problemCode });
      }
      if (behaviour.kind === 'refuses') throw new Refused(409, { refusal: behaviour.refusal });
      if (found === undefined) throw new Refused(404);
      const answer = this.answer(found, init, searchParams);
      if (behaviour.kind === 'loses-answer') throw new TypeError('Failed to fetch');
      return answer;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return new Response(JSON.stringify(error.toBody()), { status: error.statusCode });
    }
  };

  private answer({ name, route, params }: Found, init: RequestInit, search: URLSearchParams) {
    const { world } = this;
    const isPublic = route.access === 'public';
    if (!isPublic && !world.signedIn) throw new Refused(401);
    if (route.access === 'admin' && world.role !== 'admin') throw new Refused(403);
    const of = world.people.get(params['personId'] ?? '');
    if (typeof route.access === 'object' && of === undefined) throw new Refused(404);
    const shown = new Headers(init.headers).get(PAGE_HEADER);
    if (!isPublic && route.method !== 'GET' && shown !== FROM_THIS_PAGE) {
      throw refuse('page-out-of-date', 403);
    }
    if (route.ownerOnly && of?.person.mayDo !== 'everything') throw refuse('only-the-owner', 403);

    const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
    const query = Object.fromEntries(search);
    for (const [shape, given] of [
      [route.body, body],
      [route.query, query],
    ] as const) {
      const checked = shape === undefined ? { ok: true as const } : checkShape(shape, given);
      if (!checked.ok) throw new Refused(400, { problems: checked.problems });
    }

    // The checks above are what the types of the answers rely on.
    const answers = ANSWERS as Readonly<Record<RouteName, (asked: unknown) => unknown>>;
    const answer = answers[name]({ world, of, asks: { params, query, body } });
    const isAboutWho = BEGIN_OR_SAY_WHO.has(route);
    const headers = isAboutWho ? { [PAGE_HEADER]: FROM_THIS_PAGE } : {};
    return answer === undefined
      ? new Response(null, { status: 204, headers })
      : new Response(JSON.stringify(answer), { headers });
  }
}

function findRoute(method: string, pathname: string): Found | undefined {
  for (const [name, route] of Object.entries(ROUTES) as [RouteName, Route][]) {
    if (route.method !== method) continue;
    const pattern = new RegExp(`^${route.url.replace(/:(\w+)/g, '(?<$1>[^/]+)')}$`);
    const match = pattern.exec(pathname);
    if (match === null) continue;
    const params = Object.entries(match.groups ?? {}).map(
      ([param, value]) => [param, decodeURIComponent(value)] as const,
    );
    return { name, route, params: Object.fromEntries(params) };
  }
  return undefined;
}
