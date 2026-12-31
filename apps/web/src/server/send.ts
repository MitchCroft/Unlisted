import {
  PAGE_HEADER,
  ROUTES,
  readError,
  type AnswerOf,
  type Asks,
  type ErrorAnswer,
  type Route,
} from '@unlisted/core';
import type { Failure } from '../ui/index.js';

/** Any change to what a screen gets here has to be made in the shared list of routes, `ROUTES`. */
export type Sent<Answer> =
  | { readonly ok: true; readonly answer: Answer }
  | {
      readonly ok: false;
      /** For the part `Problem`, which shows the code to look up. */
      readonly failure: Failure;
      /** What the server said, if it was the server: the reason, and which fields are wrong. */
      readonly error: ErrorAnswer | undefined;
    };

/** As much of the browser's `fetch` as this needs. */
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface ServerParts {
  readonly fetch: Fetch;
  /**
   * Whoever was signed in on this page is not any more, or signed in again in another tab, maybe as
   * somebody else. The page has to begin again, with who is signed in.
   */
  readonly onWhoChanged: () => void;
}

/** What a request holds, without the types that only its route knows. */
interface Loose {
  readonly params?: Readonly<Record<string, string>>;
  readonly query?: Readonly<Record<string, string | undefined>>;
  readonly body?: unknown;
}

/**
 * Asks the server. A page makes one, and asks who is signed in before anything else, because that answer
 * brings what shows the server that a later request comes from the app.
 */
export class Server {
  /** Only here, and gone with the page. No screen gets it, and nothing stores it. */
  private fromThisPage: string | undefined;

  constructor(private readonly parts: ServerParts) {}

  /** Never throws. A request that was given up through `signal` counts as one without an answer. */
  async send<R extends Route>(
    route: R,
    asks: Asks<R>,
    signal?: AbortSignal,
  ): Promise<Sent<AnswerOf<R>>> {
    const { params = {}, query = {}, body } = asks as Loose;
    const url = addressOf(route.url, params, query);
    if (url === undefined) return failed({ kind: 'answer', status: 404, body: undefined });

    let status: number;
    let read: unknown;
    try {
      // Apart, because the browser's own refuses to be called as a part of something else.
      const { fetch } = this.parts;
      const response = await fetch(url, {
        method: route.method,
        headers: this.headersFor(route, body),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        ...(signal === undefined ? {} : { signal }),
        credentials: 'same-origin',
        cache: 'no-store',
        // The app's own server never sends a request elsewhere. A proxy with a sign-in of its own does.
        redirect: 'error',
      });
      this.fromThisPage = response.headers.get(PAGE_HEADER) ?? this.fromThisPage;
      status = response.status;
      read = parsed(await response.text());
    } catch {
      return failed({ kind: 'no-answer' });
    }

    const isYes = status >= 200 && status < 300 && (status === 204 || read !== undefined);
    if (isYes) return { ok: true, answer: read as AnswerOf<R> };
    const sent = failed({ kind: 'answer', status, body: read });
    // A wrong password gets the same status. So does somebody whom a proxy does not let through.
    const { statusCode, reason } = sent.error ?? {};
    const isSignedOut = statusCode === 401 && route.access !== 'public';
    // The page may have asked who it is and got no answer, so this one counts each time.
    const isOutOfDate = reason === 'page-out-of-date';
    if (isOutOfDate || (isSignedOut && this.fromThisPage !== undefined)) {
      this.fromThisPage = undefined;
      // Whoever has asked just that knows it already.
      if (isOutOfDate || route !== ROUTES.whoIsSignedIn) this.parts.onWhoChanged();
    }
    return sent;
  }

  /** After signing out. */
  forget(): void {
    this.fromThisPage = undefined;
  }

  private headersFor({ method }: Route, body: unknown): Record<string, string> {
    return {
      accept: 'application/json',
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(method === 'GET' || this.fromThisPage === undefined
        ? {}
        : { [PAGE_HEADER]: this.fromThisPage }),
    };
  }
}

const failed = (failure: Failure): Extract<Sent<never>, { ok: false }> => ({
  ok: false,
  failure,
  error: failure.kind === 'answer' ? readError(failure.body) : undefined,
});

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Undefined for an id that the browser would take for a step up in the address, which leads to another
 * route, and for one that is no text. An id can come from the address bar, so anything can be in it.
 */
function addressOf(
  url: string,
  params: Readonly<Record<string, string>>,
  query: Readonly<Record<string, string | undefined>>,
): string | undefined {
  const names = Array.from(url.matchAll(/:(\w+)/g), ([, name = '']) => name);
  if (!names.every((name) => /^(?!\.{0,2}$)\P{Cs}*$/su.test(params[name] ?? ''))) return undefined;
  const path = url.replace(/:(\w+)/g, (_, name: string) => encodeURIComponent(params[name] ?? ''));
  const given = Object.entries(query).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  const search = new URLSearchParams(given).toString();
  return search === '' ? path : `${path}?${search}`;
}
