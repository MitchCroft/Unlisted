import {
  ServiceSignInError,
  type ExternalIdentity,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type StartedLogin,
  type TokenGenerator,
} from '@unlisted/core';
import type { OidcSettings } from './oidc-settings.js';
import type { ServiceConnectionParts } from './service-connection.js';

export interface OidcSignInParts extends ServiceConnectionParts {
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
}

/** How long somebody has to sign in at the service. */
export const LOGIN_LIMIT_MS = 15 * 60_000;
/** With one more, the oldest one goes. */
export const MOST_OPEN_LOGINS = 10_000;
/** How long the app goes by what the service said about itself. */
export const DESCRIPTION_LIMIT_MS = 60 * 60_000;

/** Signs people in through a service that speaks OpenID Connect. */
export class OidcSignIn implements ServiceAuthProvider {
  readonly kind = 'service';

  constructor(
    readonly settings: OidcSettings,
    readonly parts: OidcSignInParts,
  ) {}

  startLogin(): Promise<StartedLogin> {
    return Promise.reject(new ServiceSignInError('answer-unusable'));
  }

  completeLogin(_answer: ServiceAnswer): Promise<ExternalIdentity> {
    return Promise.reject(new ServiceSignInError('answer-unusable'));
  }
}
