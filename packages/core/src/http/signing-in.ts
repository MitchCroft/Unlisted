import type { AccountRole } from '../ports/access-repository.js';
import type { SignInMethod } from '../ports/auth-provider.js';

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
/** POST changes the password of whoever is signed in. */
export const OWN_PASSWORD_ADDRESS = '/api/account/password';
/** POST begins to sign in through the sign-in service, and says where the browser has to go for it. */
export const SERVICE_LOGIN_ADDRESS = '/api/oidc/login';
/**
 * The browser comes back from the service here. This address is registered there, so it must never change.
 * It is no address for the screens: it sends the browser on to a page.
 */
export const SERVICE_RETURN_ADDRESS = '/api/oidc/callback';
/**
 * The service sends the browser here after signing out there. This address is registered there too, so it must
 * never change. It is a page of the app, and opening it does nothing: the page to sign in is there.
 */
export const SIGNED_OUT_ADDRESS = '/signed-out';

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
  /** There is no admin at all, and the first one can be made with the code from the log. */
  readonly needsFirstAdmin: boolean;
  /**
   * The code from the log works. Also without `needsFirstAdmin`, when all admins come from the sign-in
   * service: it is the way back in for a day on which the service does not work. Then it is nothing to ask
   * everybody for.
   */
  readonly takesCode: boolean;
  readonly takesPasswords: boolean;
  /** There is a sign-in service. `name` is what the operator calls it, for the button. */
  readonly service?: { readonly name?: string | undefined } | undefined;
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
  /** How this session began. */
  readonly signedInWith: SignInMethod;
  /** The account has a password, and people sign in with one here. An account that the service made has none. */
  readonly canChangePassword: boolean;
}

/** Where the page has to send the browser. It is at the sign-in service, and for this browser only. */
export interface GoToService {
  readonly goTo: string;
}

/**
 * After signing out of a session that began at the service. The session here is over already. This is how the
 * browser signs out there too.
 */
export interface SignOutAtService extends GoToService {
  /**
   * The browser comes back to `SIGNED_OUT_ADDRESS` with this text as `state`. Without it there, nobody knows
   * whether the service has done anything. Undefined when the browser stays at the service.
   */
  readonly sentBackWith?: string | undefined;
}

/**
 * How a sign-in through the service ended that did not work. The browser comes back to a page with one of
 * these words, and the page has the sentence. None says more than the person can know or do something about.
 */
export const SERVICE_OUTCOMES = [
  /** It took too long, was finished before, or began in another browser. Pressing the button again helps. */
  'again',
  /** The person, or the service, said no. */
  'denied',
  /** Too many tries. */
  'wait',
  /** They may not use Unlisted. Whoever runs it or the service can change that. */
  'no-access',
  /** They have no account, and get none by themselves. */
  'no-account',
  /**
   * An account has their address, and nobody knows whether it is theirs. Do not say how that one signs in:
   * it may be the account of somebody else.
   */
  'address-taken',
  /** They have disconnected their account from the service. With its password it can be connected again. */
  'disconnected',
  /** They wanted to choose a first password, and the service does not say when they signed in there. */
  'time-unknown',
  /** The same, and the service let them through without signing in again. A minute later it can work. */
  'not-anew',
  /** The same, and somebody else signed in there than the one whose account this is. */
  'another-person',
  /** They wanted to connect their account, and the service let them through without signing in again. */
  'not-anew-to-connect',
  /** Something is wrong that they cannot change. The log says what. */
  'not-possible',
] as const;
export type ServiceOutcome = (typeof SERVICE_OUTCOMES)[number];

/** The words have only small letters and dashes, so nothing in an address has to be written in another way. */
const WORD_OF_SERVICE = /^\?(?:.*&)?service=([a-z-]+)(?:&|$)/;

/** The page that says how it ended. It is the first page of the app, because nobody is signed in. */
export const pageAfterService = (outcome: ServiceOutcome): string => `/?service=${outcome}`;

/** What the page reads from `location.search`. Undefined for anything that the server did not write. */
export function outcomeOfService(search: string): ServiceOutcome | undefined {
  const word = WORD_OF_SERVICE.exec(search)?.[1];
  return SERVICE_OUTCOMES.find((outcome) => outcome === word);
}

/** What is set about signing in, for the admin to look up. Nobody can change it in the app. */
export interface SignInSettingsAnswer {
  readonly takesPasswords: boolean;
  /** Without the client secret. The names are those of the service. */
  readonly service?:
    | {
        /**
         * How many active accounts belong to another sign-in service than this one, and not to this one. Above
         * 0 after a move to another service, or when its address has changed.
         */
        readonly accountsOfOthers: number;
        readonly name?: string | undefined;
        /** What it calls itself, as in the settings. */
        readonly address: string;
        readonly clientId: string;
        /** To be registered at the service. */
        readonly returnAddress: string;
        /** To be registered there too, as the way back after signing out. */
        readonly signedOutAddress: string;
        readonly scopes: readonly string[];
        /** In which field of the service each thing is. One that is left out is not asked for. */
        readonly fields: {
          readonly email: string;
          /** Without it, no address counts as verified. */
          readonly emailVerified?: string | undefined;
          readonly name: string;
          readonly groups?: string | undefined;
        };
        readonly adminGroup?: string | undefined;
        readonly userGroup?: string | undefined;
        /** Whether somebody gets an account by signing in. */
        readonly makesAccounts: boolean;
        readonly allowedDomains?: readonly string[] | undefined;
        readonly allowsHttp: boolean;
        readonly allowsPrivateAddress: boolean;
        /** After how long the service is asked again about somebody who is signed in. */
        readonly askAgainMinutes: number;
      }
    | undefined;
}

export interface SignInRequest {
  readonly email: string;
  readonly password: string;
}

export interface FirstAdminRequest extends SignInRequest {
  /** From the log, or the one that the operator has chosen. */
  readonly code: string;
  readonly displayName: string;
  /** After `will-be-second-account`. */
  readonly evenIfSecond?: boolean;
}

export interface PasswordChangeRequest {
  /** It is asked for so that nobody can do this at a browser that was left open. */
  readonly oldPassword: string;
  readonly newPassword: string;
}

/** Why the server says no, for the page to go on from. The sentence for the person is beside it. */
export type SignInRefusal =
  /** Email address or password: the answer does not say which. */
  | { readonly reason: 'wrong-login'; readonly details: Readonly<Record<string, never>> }
  /** Too many tries. The header `Retry-After` has the same number. */
  | { readonly reason: 'wait'; readonly details: { readonly seconds: number } }
  /** Nobody signs in with a password here. */
  | { readonly reason: 'passwords-off'; readonly details: Readonly<Record<string, never>> }
  /** This account has no password, so there is none to change. */
  | { readonly reason: 'no-password'; readonly details: Readonly<Record<string, never>> }
  | { readonly reason: 'wrong-code'; readonly details: Readonly<Record<string, never>> }
  /**
   * With the right code only, which is not used up by it: an account from the sign-in service has this
   * address. Ask, and then send the same again with `evenIfSecond`.
   */
  | {
      readonly reason: 'will-be-second-account';
      readonly details: Readonly<Record<string, never>>;
    }
  /** An admin has a password already, or nobody signs in with one. */
  | { readonly reason: 'nothing-to-set-up'; readonly details: Readonly<Record<string, never>> }
  /** Nobody signs in through a service here. */
  | { readonly reason: 'no-service'; readonly details: Readonly<Record<string, never>> }
  /** With status 503. Something is wrong with the service, and only the log says what. */
  | { readonly reason: 'service-not-ready'; readonly details: Readonly<Record<string, never>> };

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
