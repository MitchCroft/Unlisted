import type { AccountRole } from '../ports/access-repository.js';

/**
 * What the browser and the server say to each other about signing in. What is typed goes only one way: no
 * answer has a password, a code or a token in it. The session is in a cookie that no script can read.
 */

/** GET gives what the page to sign in has to know. */
export const DOOR_ADDRESS = '/api/door';
/** GET says who is signed in, POST signs in and DELETE signs out. */
export const SESSION_ADDRESS = '/api/session';
/** POST makes the first admin. */
export const FIRST_ADMIN_ADDRESS = '/api/first-admin';

/**
 * Both answers that say who is signed in have a token in this header. Each request that changes something
 * brings it back in the same header, so that the server knows that it comes from a page of the app. It is
 * another one for each session. Signing in and making the first admin need none.
 */
export const PAGE_HEADER = 'x-csrf-token';

/** The most characters of the code for the first admin, also of one that the operator has chosen. */
export const LONGEST_SETUP_CODE = 200;

/** What the page to sign in has to know, and nothing else about how the app is run. */
export interface Door {
  /** No admin has a password, so the first one is made with the code from the log. */
  readonly needsFirstAdmin: boolean;
  readonly takesPasswords: boolean;
  /**
   * The app is set to an https address. A page that was opened over http must not take a password then: the
   * server would refuse it, but others in the network could have read it on its way.
   */
  readonly needsHttps: boolean;
}

export interface WhoIsSignedIn {
  readonly id: string;
  readonly displayName: string;
  readonly email: string;
  readonly role: AccountRole;
}

export interface SignInRequest {
  readonly email: string;
  readonly password: string;
}

export interface FirstAdminRequest extends SignInRequest {
  /** From the log, or the one that the operator has chosen. */
  readonly code: string;
  readonly displayName: string;
}

/** Why the server says no, for the page to go on from. The sentence for the person is beside it. */
export type SignInRefusal =
  /** Email address or password: the answer does not say which. */
  | { readonly reason: 'wrong-login'; readonly details: Readonly<Record<string, never>> }
  /** Too many tries. The header `Retry-After` has the same number. */
  | { readonly reason: 'wait'; readonly details: { readonly seconds: number } }
  /** Nobody signs in with a password here. */
  | { readonly reason: 'passwords-off'; readonly details: Readonly<Record<string, never>> }
  | { readonly reason: 'wrong-code'; readonly details: Readonly<Record<string, never>> }
  /** An admin has a password already, or nobody signs in with one. */
  | { readonly reason: 'nothing-to-set-up'; readonly details: Readonly<Record<string, never>> };

/**
 * Any request that changes something can get this, with status 403, when the token in `PAGE_HEADER` is not
 * the one of the session. It is not there, or somebody has signed in again in another tab. Nothing was done.
 * The page can ask who is signed in, which gives it the right token, and send the request once more. **Only if
 * the `id` is still the same:** otherwise one person's change would be done in the name of another.
 */
export interface PageRefusal {
  readonly reason: 'page-out-of-date';
  readonly details: Readonly<Record<string, never>>;
}
