import type { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';

/** What a sign-in service proves about a user. Everything after this is shared code. */
export interface ExternalIdentity {
  /** The address of the service, exactly as it stands in the settings of the app. */
  readonly issuer: string;
  /** Who it is, in a form that never changes. Another service can use the same one for somebody else. */
  readonly subject: string;
  /** As the service wrote it. Nothing has looked at whether it is an address. */
  readonly email: string;
  /** Whether the service says that this address really belongs to them. False too if it says nothing. */
  readonly emailVerified: boolean;
  /** The email address if the service gives no name. */
  readonly displayName: string;
  /**
   * In which groups of the service they are. Undefined when the answer does not say. That is not the same
   * as being in none, which is an empty list: never decide about somebody's rights by what was not said.
   */
  readonly groups: readonly string[] | undefined;
}

/** What a finished login gives. */
export interface FinishedLogin {
  readonly who: ExternalIdentity;
  /**
   * What the service has signed about them, as it came. Some services want to see it again before they send a
   * browser back that signs out, and take it only in an address. So it is undefined as soon as anything in it says
   * who somebody is. It is never stored or logged all the same.
   */
  readonly proof: Secret | undefined;
  /**
   * To ask the service about them again while they are signed in, see `askAgain`. Whoever has it and the
   * client secret can do the same, so it is stored sealed. Undefined when the service gives none.
   */
  readonly refreshToken: Secret | undefined;
  /**
   * How long before this answer they signed in at the service, both by its own clock. Undefined when it does
   * not say that in what it signs: then it can be any time ago. `unusable` when it says a time that cannot be.
   */
  readonly signedInAgoMs: number | 'unusable' | undefined;
}

/** What the service says when it is asked about somebody again. */
export interface AskedAgain {
  /** Takes the place of the one that was used, which may work no more. Undefined when that one stays. */
  readonly refreshToken: Secret | undefined;
  /** Or why the answer cannot be used. `refreshToken` counts then too. */
  readonly who: ExternalIdentity | ServiceSignInError;
}

/** What somebody typed into the sign-in form of the app. */
export interface TypedLogin {
  readonly email: string;
  /** A `Secret` cannot be empty, so without a password there is nothing to ask. */
  readonly password: Secret;
  /**
   * The IP address of the visitor, for the limits. Undefined when it is not known. All of those count
   * together, and so does anything that is no address.
   */
  readonly from: string | undefined;
  /** What the browser has kept from the last time that somebody signed in there, see `KnownBrowsers`. */
  readonly browser: Secret | undefined;
  /** The token of the session that the browser has now. A sign-in that works takes its place. */
  readonly session: Secret | undefined;
}

export type SignInResult =
  | {
      readonly ok: true;
      readonly accountId: AccountId;
      /** For the cookie of the browser, and nothing else. The database has only a hash of it. */
      readonly token: Secret;
      /** For a cookie that stays when the session is over, see `KnownBrowsers`. */
      readonly browser: Secret;
    }
  /** One answer for a wrong password, an address that nobody signs in with, and a disabled account. */
  | { readonly ok: false; readonly reason: 'refused' }
  /** Nothing was looked at. The answer does not depend on whether somebody has this address. */
  | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number };

/** A form of the app itself. What is typed there is checked at once. */
export interface PasswordAuthProvider {
  /** With a password of the app itself. */
  readonly kind: 'local';
  signIn(typed: TypedLogin): Promise<SignInResult>;
}

/** How long somebody has to sign in at the service. */
export const SERVICE_LOGIN_MS = 15 * 60_000;

/** Where a login begins. */
export interface StartedLogin {
  /** Send the browser there. */
  readonly redirectUrl: string;
  /**
   * For a cookie of this browser, and nothing else. Without it, somebody could begin a login, and have
   * another person finish it and work in the wrong account without noticing.
   */
  readonly login: Secret;
}

/** Where a browser signs out at the service. */
export interface ServiceSignOutAddress {
  /** Send the browser there. */
  readonly redirectUrl: string;
  /**
   * The browser comes back with this text as `state`. That shows that the service has sent it, and not a link
   * that anybody can write. It is no secret. Undefined when the browser does not come back.
   */
  readonly sentBackWith: string | undefined;
}

/** What the browser brings back from the service. */
export interface ServiceAnswer {
  /** From the cookie. Undefined when the browser has none. */
  readonly login: Secret | undefined;
  /** The fields of the return address, as they came. */
  readonly returned: Readonly<Record<string, string>>;
}

/**
 * Why nobody was signed in. There is nothing secret or personal in these words, so the log may have them.
 * One that was used once keeps its meaning.
 */
export const SERVICE_SIGN_IN_PROBLEMS = [
  // The app could not ask the service, or got nothing from it that it can use.
  /** The app may not connect to this address of the service, because nobody has allowed it. */
  'address-not-allowed',
  /** The address, or one that the service named, begins with http, and nobody has allowed that. */
  'not-encrypted',
  'not-reached',
  /** It was reached, and did not answer in time. */
  'no-answer',
  'answer-too-large',
  /** It sent the app on to another address. The app never follows, because it would take its secret along. */
  'redirected',
  /** It is no sign-in service, or an answer of it is not what the standard says. */
  'answer-unusable',

  // The settings here do not fit those at the service.
  /**
   * The service at this address calls itself by another one, which is in `namedIssuer`. A slash at the end
   * is enough. The settings need exactly that one, if it is the right service.
   */
  'another-issuer',
  /** It does not accept the client id or the secret. */
  'client-refused',
  /** Neither side has a way to show the secret that the other one knows. */
  'nothing-in-common',

  // This login cannot be finished. Somebody who begins again can succeed.
  /** It was finished before, has taken too long, or began in another browser. */
  'login-unknown',
  /** The answer belongs to another login. */
  'another-login',
  /** The answer came from another service, or does not say from which one although it should. */
  'another-service',
  /** The person, or a rule of the service, said no. */
  'denied',
  /** The service said that something is wrong. */
  'service-refused',
  /** The service does not know the code that the browser brought back, or not any more. */
  'code-refused',
  /**
   * It refused the whole login, and the app had asked for a refresh token by itself. Services have several words
   * for refusing that, so nobody knows whether that was the reason. The login can work without.
   */
  'refresh-not-given',

  // The app asked about somebody who is signed in.
  /** The service does not know the refresh token any more. It can have been used up, or taken back. */
  'refresh-refused',
  /** It gives this app refresh tokens, and does not let it use any. That says nothing about the person. */
  'refresh-not-allowed',

  // What the service says about the person is not proven.
  'proof-not-signed',
  /** It is signed in a way that the service did not announce, or that the app does not accept. */
  'proof-algorithm',
  /** It is over, or not valid yet. The clock of one of the two can be wrong. */
  'proof-time',
  /** It is meant for another app. */
  'proof-audience',
  /** It comes from another service. */
  'proof-issuer',
  /** It was made for another login. */
  'proof-login',
  /** Two answers of the service are about two people. */
  'another-person',

  // It is proven, and the app cannot use it.
  'no-email',
  /** A part that the app needs is not of the right kind, such as a name that is a number. */
  'claim-unusable',
] as const;
export type ServiceSignInProblem = (typeof SERVICE_SIGN_IN_PROBLEMS)[number];

/** In characters. Longer than any real address of a service. */
export const LONGEST_NAMED_ISSUER = 300;

/**
 * What a sign-in service throws. The message is fixed. It has no `cause`, because what went wrong there
 * often has a code, a token or the name of somebody in it.
 */
export class ServiceSignInError extends Error {
  override readonly name = 'ServiceSignInError';
  /**
   * With `another-issuer`: what the service calls itself, for whoever runs the app. It is no secret, and it
   * comes from outside. So it has no hidden characters, and ends with "…" if it was too long.
   */
  readonly namedIssuer: string | undefined;

  constructor(
    readonly problem: ServiceSignInProblem,
    /** More for the log, such as `ECONNREFUSED`. One of a fixed list, and never text from outside. */
    readonly code?: string,
    namedIssuer?: string,
  ) {
    super(`Nobody could be signed in with the service (${problem})`);
    this.namedIssuer = namedIssuer === undefined ? undefined : fitToShow(namedIssuer);
  }
}

function fitToShow(text: string): string {
  const seen = Array.from(text.replace(/[\p{C}\p{Zl}\p{Zp}\p{DI}]/gu, ''));
  const start = seen.slice(0, LONGEST_NAMED_ISSUER).join('');
  return seen.length > LONGEST_NAMED_ISSUER ? `${start}…` : start;
}

export interface ServiceSaysOfItself {
  /** False when it says what can be asked for, and a refresh token is not among it. */
  readonly givesRefreshTokens: boolean;
}

/**
 * A sign-in service: the browser goes there and comes back with an answer. Both steps throw a
 * `ServiceSignInError`, and nothing else, when the service or the answer is at fault.
 */
export interface ServiceAuthProvider {
  readonly kind: 'service';
  /**
   * Begins a login. It asks for a refresh token too, unless the service says that it knows no such thing, or
   * with `withoutRefresh`. That is for a login that starts no session, and for one after another that failed
   * with `refresh-not-given`.
   *
   * With `fresh`, the service is asked to have them sign in again, even when it knows who they are. Not every
   * service does so. `signedInAgoMs` tells, with one that says it.
   */
  startLogin(how?: {
    readonly withoutRefresh?: boolean;
    readonly fresh?: boolean;
  }): Promise<StartedLogin>;
  /**
   * Says who it is. Each login can be finished once, whether it works or not. It knows nothing of the
   * accounts here, so whoever calls it decides whether this person gets in.
   */
  completeLogin(answer: ServiceAnswer): Promise<FinishedLogin>;
  /**
   * Asks the service anew about somebody who signed in there before, without their browser. The answer is
   * checked as one to a login is, and is about the same `subject`. It takes 10 seconds at most.
   *
   * Throws a `ServiceSignInError` when there is no new answer at all. With `refresh-refused`, `denied` and
   * `another-person` the service does not vouch for them any more. With every other word nobody knows, also
   * not whether `refreshToken` still works.
   */
  askAgain(refreshToken: Secret, subject: string): Promise<AskedAgain>;
  /**
   * Where a browser signs out at the service. Undefined when the service names no address for it. The browser
   * comes back only with the `proof` of its login: without it, the app does not ask for that, because a service
   * can refuse the whole question then. It asks the service anew each time, so that nobody is sent to one that is
   * not there any more. Throws a `ServiceSignInError` when the service is at fault.
   */
  signOutAddress(proof: Secret | undefined): Promise<ServiceSignOutAddress | undefined>;
  /**
   * Asks the service what it says about itself, and not only what the app remembers. Throws what
   * `startLogin` would throw. Nobody signs in for it, so it cannot tell whether the client id and the secret
   * are right.
   */
  check(): Promise<ServiceSaysOfItself>;
}

/**
 * A way to sign in. Which accounts there are, their rights and their sessions are shared code
 * (docs/design.md, Authentication).
 */
export type AuthProvider = PasswordAuthProvider | ServiceAuthProvider;
/** Stored with each session. */
export type SignInMethod = AuthProvider['kind'];
