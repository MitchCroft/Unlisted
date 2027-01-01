import {
  Secret,
  ServiceSignInError,
  type FinishedLogin,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type ServiceSignOutAddress,
  type StartedLogin,
  type Timers,
  type TokenGenerator,
} from '@unlisted/core';
import {
  allowInsecureRequests,
  authorizationCodeGrant,
  buildAuthorizationUrl,
  buildEndSessionUrl,
  calculatePKCECodeChallenge,
  ClientSecretBasic,
  ClientSecretPost,
  clockTolerance,
  customFetch,
  discovery,
  enableNonRepudiationChecks,
  fetchUserInfo,
  type ClientAuth,
  type Configuration,
} from 'openid-client';
import { fieldsFor, isComplete, whatIsSaid, type Claims } from './claims.js';
import { checkSettings, type CheckedSettings, type OidcSettings } from './oidc-settings.js';
import { OpenLogins } from './open-logins.js';
import { withoutSecrets } from './problems.js';
import { fetchFromService, type ServiceConnectionParts } from './service-connection.js';

export interface OidcSignInParts extends ServiceConnectionParts {
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
  readonly timers: Timers;
}

/** How long the app goes by what the service said about itself. */
export const DESCRIPTION_LIMIT_MS = 60 * 60_000;
/** How far the clocks of the two may be apart. */
const CLOCKS_APART_SECONDS = 30;
/** As the standard says (OpenID Connect Core 1.0, section 2). */
const LONGEST_SUBJECT = 255;

// eslint-disable-next-line @typescript-eslint/no-deprecated -- marked so that it stands out, not to go away
const allowHttp = allowInsecureRequests;

interface Login {
  /** As it was when the login began. */
  readonly service: Configuration;
  readonly state: Secret;
  readonly nonce: Secret;
  readonly verifier: Secret;
}

/**
 * Signs people in through a service that speaks OpenID Connect: the authorization code flow with PKCE. The
 * package `openid-client` does every check of the standard. This class decides what it asks for, keeps the
 * logins that have begun, and makes one `ExternalIdentity` of the answer.
 */
export class OidcSignIn implements ServiceAuthProvider {
  readonly kind = 'service';

  private readonly settings: CheckedSettings;
  private readonly logins: OpenLogins<Login>;
  private described: { readonly at: number; readonly service: Promise<Configuration> } | undefined;

  /** Asks nobody. Throws an `OidcSettingsError` for a setting that cannot work. */
  constructor(
    settings: OidcSettings,
    private readonly parts: OidcSignInParts,
  ) {
    this.settings = checkSettings(settings);
    this.logins = new OpenLogins(parts.tokens, parts.timers);
  }

  async startLogin(): Promise<StartedLogin> {
    const { tokens } = this.parts;
    const { redirectUri, scope } = this.settings;
    const service = await this.describedService();
    const login = {
      service,
      state: tokens.newToken(),
      nonce: tokens.newToken(),
      verifier: tokens.newToken(),
    };
    const address = await withoutSecrets({ withSecret: false }, async () =>
      buildAuthorizationUrl(service, {
        redirect_uri: redirectUri.href,
        scope,
        state: login.state.reveal(),
        nonce: login.nonce.reveal(),
        code_challenge: await calculatePKCECodeChallenge(login.verifier.reveal()),
        code_challenge_method: 'S256',
      }),
    );
    return { redirectUrl: address.href, login: this.logins.add(login) };
  }

  async completeLogin({ login: token, returned }: ServiceAnswer): Promise<FinishedLogin> {
    const login = token && this.logins.take(token);
    if (login === undefined) throw new ServiceSignInError('login-unknown');
    const { service, verifier } = login;
    const state = login.state.reveal();
    const address = new URL(this.settings.redirectUri);
    for (const [name, value] of Object.entries(returned)) address.searchParams.set(name, value);

    const { proof, idToken, accessToken } = await withoutSecrets(
      { withSecret: true, state },
      async () => {
        const answer = await authorizationCodeGrant(service, address, {
          expectedState: state,
          expectedNonce: login.nonce.reveal(),
          pkceCodeVerifier: verifier.reveal(),
          idTokenExpected: true,
        });
        return {
          ...{ proof: answer.claims(), idToken: answer.id_token },
          accessToken: answer.access_token,
        };
      },
    );
    if (proof === undefined || !idToken) throw new ServiceSignInError('answer-unusable');
    const subject = proof.sub;
    if (subject === '' || subject.length > LONGEST_SUBJECT) {
      throw new ServiceSignInError('claim-unusable');
    }
    const fields = fieldsFor(this.settings.claims);
    const answers: Claims[] = [proof];
    const canSayMore = service.serverMetadata().userinfo_endpoint !== undefined;
    if (canSayMore && !isComplete(proof, fields)) {
      answers.push(
        await withoutSecrets({ withSecret: false }, () =>
          // It compares the subject, so that the answer is about the same person.
          fetchUserInfo(service, accessToken, subject),
        ),
      );
    }
    return {
      who: { issuer: this.settings.issuer, subject, ...whatIsSaid(answers, fields) },
      proof: new Secret(idToken),
    };
  }

  async signOutAddress(proof: Secret | undefined): Promise<ServiceSignOutAddress | undefined> {
    const service = await this.describedService();
    if (service.serverMetadata().end_session_endpoint === undefined) return undefined;
    const sentBackWith = proof && this.parts.tokens.newToken().reveal();
    // The library looks at the address as it does at the others, and adds the client id.
    const address = await withoutSecrets({ withSecret: false }, () =>
      Promise.resolve(
        buildEndSessionUrl(
          service,
          proof === undefined || sentBackWith === undefined
            ? {}
            : {
                id_token_hint: proof.reveal(),
                post_logout_redirect_uri: this.settings.signedOutUri.href,
                state: sentBackWith,
              },
        ),
      ),
    );
    return { redirectUrl: address.href, sentBackWith };
  }

  async check(): Promise<void> {
    // A login that begins at this moment waits for the same answer.
    this.described = undefined;
    await this.describedService();
  }

  /** What the service says about itself: its addresses, its keys and what it can do. */
  private describedService(): Promise<Configuration> {
    const now = this.parts.timers.now();
    if (this.described !== undefined && now - this.described.at < DESCRIPTION_LIMIT_MS) {
      return this.described.service;
    }
    const described = { at: now, service: this.askForDescription() };
    this.described = described;
    described.service.catch(() => {
      if (this.described === described) this.described = undefined;
    });
    return described.service;
  }

  private async askForDescription(): Promise<Configuration> {
    const { issuer, address, clientId, mayBePlain } = this.settings;
    const service = await withoutSecrets({ withSecret: false }, () =>
      discovery(address, clientId, { [clockTolerance]: CLOCKS_APART_SECONDS }, this.showSecret(), {
        [customFetch]: fetchFromService(this.parts),
        execute: [
          // Without it, the library trusts the connection and never looks at the signature of the proof.
          enableNonRepudiationChecks,
          ...(mayBePlain ? [allowHttp] : []),
        ],
      }),
    );
    // The library lets two large services call themselves by another address, because one address of theirs
    // is for the users of every customer. Here it has to be one service, so that one subject is one person.
    // It also takes two ways to write one address for the same. Here the texts have to be the same, because
    // the one in the settings is stored with each person, who would be somebody new if it were tidied up.
    const named = service.serverMetadata().issuer;
    if (named !== issuer) throw new ServiceSignInError('another-issuer', undefined, named);
    return service;
  }

  private showSecret(): ClientAuth {
    const { clientSecret, secretIn } = this.settings;
    const ways = {
      header: ClientSecretBasic(clientSecret.reveal()),
      form: ClientSecretPost(clientSecret.reveal()),
    };
    return (service, ...rest) => {
      const way = secretIn ?? wayThatItTakes(service);
      if (way === undefined) throw new ServiceSignInError('nothing-in-common');
      ways[way](service, ...rest);
    };
  }
}

/** Without a word about it, a service takes the secret in the header (Discovery 1.0, section 3). */
function wayThatItTakes({
  token_endpoint_auth_methods_supported: known = ['client_secret_basic'],
}: Parameters<ClientAuth>[0]): OidcSettings['secretIn'] {
  if (known.includes('client_secret_basic')) return 'header';
  return known.includes('client_secret_post') ? 'form' : undefined;
}
