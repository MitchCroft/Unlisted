import type { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';

/** What a sign-in service proves about a user. Everything after this is shared code. */
export interface ExternalIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly groups: readonly string[];
}

/** What somebody typed into the sign-in form of the app. */
export interface TypedLogin {
  readonly email: string;
  /** A `Secret` cannot be empty, so without a password there is nothing to ask. */
  readonly password: Secret;
  /**
   * What counts as one visitor for the limits: an IPv4 address, or the first 64 bits of an IPv6 one,
   * because one connection has all addresses that begin with them. Undefined when it is not known. All
   * of those count together.
   */
  readonly from: string | undefined;
}

export type SignInResult =
  | {
      readonly ok: true;
      readonly accountId: AccountId;
      /** For the cookie of the browser, and nothing else. The database has only a hash of it. */
      readonly token: Secret;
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

/** A sign-in service: the browser goes there and comes back with an answer. */
export interface ServiceAuthProvider {
  readonly kind: 'service';
  /** Start a login and return where to send the browser. */
  startLogin(state: string): Promise<{ readonly redirectUrl: string }>;
  /** Turn the callback into an external identity, or reject. */
  completeLogin(callbackParams: Readonly<Record<string, string>>): Promise<ExternalIdentity>;
}

/**
 * A way to sign in. Which accounts there are, their rights and their sessions are shared code
 * (docs/design.md, Authentication).
 */
export type AuthProvider = PasswordAuthProvider | ServiceAuthProvider;
/** Stored with each session. */
export type SignInMethod = AuthProvider['kind'];
