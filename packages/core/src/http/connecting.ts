import { route } from './route.js';
import { object, optional, text, yesOrNo } from './shape.js';
import type { GoToService } from './signing-in.js';

/** What the service has just said about somebody who is to be connected with an account. */
export interface WhoIsToBeConnected {
  readonly email: string;
  /** The service vouches for the address. */
  readonly isVerified: boolean;
  readonly displayName: string;
}

/** Whom the browser brought back from the service and the app has not signed in, for a few minutes. */
export interface WaitsAnswer {
  readonly waits?: WhoIsToBeConnected | undefined;
}

/** What one's own account has to do with the sign-in service. */
export interface OwnServiceAnswer {
  /** There is one, as in `Door`. */
  readonly service?:
    | ({
        readonly name?: string | undefined;
        /** The address that the service gave the last time. Undefined without a connection. */
        readonly connectedWith?: { readonly email: string } | undefined;
        /** Without it, the account could not sign in in another way. */
        readonly canDisconnect: boolean;
      } & WaitsAnswer)
    | undefined;
}

type NoDetails = Readonly<Record<string, never>>;

/** Why an account is not connected or disconnected. Nothing was changed. */
export type ConnectingRefusal =
  /** Of the account. The answer does not say whether there is one that has a password. */
  | { readonly reason: 'wrong-password'; readonly details: NoDetails }
  /** It took too long, or the browser did not keep it. Somebody has to sign in at the service again. */
  | { readonly reason: 'nothing-to-connect'; readonly details: NoDetails }
  /** Whoever signed in there is connected with another account here, and that one stays as it is. */
  | { readonly reason: 'person-has-account'; readonly details: NoDetails }
  /** This account is connected with somebody else there. */
  | { readonly reason: 'account-has-service'; readonly details: NoDetails }
  /** Whoever signed in there may not use Unlisted, so they could not come in with it. */
  | { readonly reason: 'not-let-in'; readonly details: NoDetails }
  /**
   * They are in no group for admins there, so this account would be no admin any more. Ask, and then send the
   * same again with `withoutAdminRight`.
   */
  | { readonly reason: 'loses-admin-right'; readonly details: NoDetails }
  /** The service is the only way to sign in to this account. */
  | { readonly reason: 'no-other-way'; readonly details: NoDetails };

const password = text(256);
const toConnect = object({ password, withoutAdminRight: optional(yesOrNo) });

export const connectingRoutes = {
  /** After signing in at the service, for somebody who is not signed in here. */
  whoWaits: route<WaitsAnswer>()({ method: 'GET', url: '/api/oidc/waiting', access: 'public' }),
  /** Connects the account with the address of whoever waits, or that they had before, and signs in to it. */
  connectAndSignIn: route<undefined>()({
    method: 'POST',
    url: '/api/oidc/connect',
    access: 'public',
    body: toConnect,
  }),

  ownService: route<OwnServiceAnswer>()({
    method: 'GET',
    url: '/api/account/service',
    access: 'signed-in',
  }),
  /** As `beginAtService`, for connecting one's own account. The browser comes back to its page. */
  beginToConnect: route<GoToService>()({
    method: 'POST',
    url: '/api/account/service/login',
    access: 'signed-in',
  }),
  /** With whoever waits. */
  connectOwn: route<undefined>()({
    method: 'POST',
    url: '/api/account/service',
    access: 'signed-in',
    body: toConnect,
  }),
  /** A session that began at the service goes on as one that began with the password. */
  disconnectOwn: route<undefined>()({
    method: 'POST',
    url: '/api/account/service/disconnect',
    access: 'signed-in',
    body: object({ password }),
  }),
} as const;
