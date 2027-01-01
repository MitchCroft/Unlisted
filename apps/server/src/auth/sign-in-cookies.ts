import type { FastifyReply, FastifyRequest } from 'fastify';
import { KNOWN_BROWSER_MS, SERVICE_LOGIN_MS, Secret, type SessionLimits } from '@unlisted/core';

/** What a sign-in gives the browser to keep. */
export interface KeptBySignIn {
  /** Says who is signed in. */
  readonly token: Secret;
  /** Says only that somebody has signed in here before, see `KnownBrowsers`. */
  readonly browser: Secret;
}

export interface SignInCookiesConfig {
  readonly baseUrl: string;
  readonly sessionLimits: SessionLimits;
}

/** The tokens and marks of the app have only these letters, so nothing has to be written in another way. */
const VALUE = /^[\w.-]{1,200}$/;

/**
 * The cookies of the app. No script can read them, and the browser sends them only to the app.
 *
 * With `https` in BASE_URL they are `Secure`, whatever a proxy says about the protocol. Their names then begin
 * with `__Host-`: browsers take such a cookie only from the app itself, over https. Without that, another
 * website at a name next to the app's, or somebody in the network, could put a session of theirs into the
 * browser. Without https there is no protection against that, and a browser would drop such a cookie.
 */
export class SignInCookies {
  private readonly session: string;
  private readonly browser: string;
  private readonly login: string;
  private readonly waiting: string;
  private readonly attributes: string;
  private readonly sessionSeconds: number;

  constructor({ baseUrl, sessionLimits }: SignInCookiesConfig) {
    const isEncrypted = baseUrl.startsWith('https:');
    const prefix = isEncrypted ? '__Host-' : '';
    this.session = `${prefix}unlisted-session`;
    this.browser = `${prefix}unlisted-browser`;
    this.login = `${prefix}unlisted-login`;
    this.waiting = `${prefix}unlisted-waiting`;
    this.attributes = `Path=/; HttpOnly; SameSite=Lax${isEncrypted ? '; Secure' : ''}`;
    this.sessionSeconds = seconds(sessionLimits.absoluteMs);
  }

  sessionOf(request: CookieRequest): Secret | undefined {
    return readCookie(request, this.session);
  }

  browserOf(request: CookieRequest): Secret | undefined {
    return readCookie(request, this.browser);
  }

  /** After a sign-in. The server decides when the session is over, which can be long before the cookie is. */
  keep(reply: FastifyReply, { token, browser }: KeptBySignIn): void {
    reply.header('set-cookie', [
      this.cookie(this.session, token.reveal(), this.sessionSeconds),
      this.cookie(this.browser, browser.reveal(), seconds(KNOWN_BROWSER_MS)),
    ]);
  }

  /**
   * After a sign-in through the service. That says nothing about a password, so the browser is not known for
   * one.
   */
  keepSession(reply: FastifyReply, token: Secret): void {
    reply.header('set-cookie', this.cookie(this.session, token.reveal(), this.sessionSeconds));
  }

  /** Of a login at the service that has begun in this browser, see `StartedLogin`. */
  begunOf(request: CookieRequest): Secret | undefined {
    return readCookie(request, this.login);
  }

  /**
   * In the place of one that is there. `Lax` lets the browser bring it along when the service sends it back,
   * because that is a step to another page.
   */
  keepBegun(reply: FastifyReply, login: Secret): void {
    reply.header('set-cookie', this.cookie(this.login, login.reveal(), seconds(SERVICE_LOGIN_MS)));
  }

  dropBegun(reply: FastifyReply): void {
    reply.header('set-cookie', this.cookie(this.login, '', 0));
  }

  /** Of somebody who has to be connected with an account, see `ServiceSignInResult`. */
  waitingOf(request: CookieRequest): Secret | undefined {
    return readCookie(request, this.waiting);
  }

  keepWaiting(reply: FastifyReply, waiting: Secret): void {
    const maxAge = seconds(SERVICE_LOGIN_MS);
    reply.header('set-cookie', this.cookie(this.waiting, waiting.reveal(), maxAge));
  }

  dropWaiting(reply: FastifyReply): void {
    reply.header('set-cookie', this.cookie(this.waiting, '', 0));
  }

  /** After signing out. The browser stays known. */
  dropSession(reply: FastifyReply): void {
    reply.header('set-cookie', this.cookie(this.session, '', 0));
  }

  private cookie(name: string, value: string, maxAge: number): string {
    return `${name}=${value}; Max-Age=${String(maxAge)}; ${this.attributes}`;
  }
}

type CookieRequest = Pick<FastifyRequest, 'headers'>;

const seconds = (milliseconds: number): number => Math.floor(milliseconds / 1000);

/**
 * Undefined also when there are two with this name. Browsers send that when another website has added one, and
 * nobody can tell which one the app has given out.
 */
function readCookie({ headers }: CookieRequest, name: string): Secret | undefined {
  const values = (headers.cookie ?? '')
    .split(';')
    .map((pair) => pair.trim())
    .filter((pair) => pair.startsWith(`${name}=`))
    .map((pair) => pair.slice(name.length + 1));
  const [value] = values;
  return values.length === 1 && value !== undefined && VALUE.test(value)
    ? new Secret(value)
    : undefined;
}
