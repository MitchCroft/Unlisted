import {
  Secret,
  ServiceSignInError,
  type AskedAgain,
  type ExternalIdentity,
  type FinishedLogin,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type ServiceSaysOfItself,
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
  Configuration,
  customFetch,
  discovery,
  enableNonRepudiationChecks,
  fetchUserInfo,
  refreshTokenGrant,
  type ClientAuth,
  type TokenEndpointResponse,
  type TokenEndpointResponseHelpers,
} from 'openid-client';
import { fieldsFor, isComplete, whatIsSaid, type Claims } from './claims.js';
import { saysNothingPersonal } from './nothing-personal.js';
import {
  checkSettings,
  REFRESH_SCOPE,
  type CheckedSettings,
  type OidcSettings,
} from './oidc-settings.js';
import { OpenLogins } from './open-logins.js';
import { withoutSecrets } from './problems.js';
import {
  ANSWER_LIMIT_MS,
  fetchFromService,
  unlessStopped,
  type ServiceConnectionParts,
} from './service-connection.js';

export interface OidcSignInParts extends ServiceConnectionParts {
  readonly tokens: Pick<TokenGenerator, 'newToken'>;
  readonly timers: Timers;
}

/** How long the app goes by what the service said about itself. */
export const DESCRIPTION_LIMIT_MS = 60 * 60_000;
/** How far the clocks of the two may be apart. */
const CLOCKS_APART_SECONDS = 30;
/**
 * How old a sign-in at the service may be that is to be a fresh one. Above 0, because some services take that
 * for another word. Short, so that somebody who was let through with an older one is soon asked again.
 */
const FRESH_SECONDS = 60;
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
  /** Whether it asks for a refresh token although nobody has set that. */
  readonly asksToRefresh: boolean;
}

/** What the service gave for a code or a refresh token, as far as it says something about a person. */
interface Given {
  /** The ID token. Its signature and all that the standard asks for were checked. */
  readonly proof: Claims | undefined;
  /** The same as it came, if nothing in it says something about a person. */
  readonly impersonal: Secret | undefined;
  readonly accessToken: string;
  readonly refreshToken: Secret | undefined;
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

  async startLogin({ withoutRefresh = false, fresh = false } = {}): Promise<StartedLogin> {
    const { tokens } = this.parts;
    const { redirectUri, scope } = this.settings;
    const service = await this.describedService();
    const scopes = scope.split(' ');
    const others = scopes.filter((each) => each !== REFRESH_SCOPE);
    const asksToRefresh =
      others.length === scopes.length && !withoutRefresh && givesRefreshTokens(service);
    const asked = withoutRefresh ? others : asksToRefresh ? [...scopes, REFRESH_SCOPE] : scopes;
    const login = {
      asksToRefresh,
      service,
      state: tokens.newToken(),
      nonce: tokens.newToken(),
      verifier: tokens.newToken(),
    };
    const address = await withoutSecrets({ withSecret: false }, async () =>
      buildAuthorizationUrl(service, {
        redirect_uri: redirectUri.href,
        scope: asked.join(' '),
        state: login.state.reveal(),
        nonce: login.nonce.reveal(),
        code_challenge: await calculatePKCECodeChallenge(login.verifier.reveal()),
        code_challenge_method: 'S256',
        // OpenID Connect Core 1.0, section 3.1.2.1. A service that does not know one of them goes on without.
        // With the second, it also has to say when they signed in.
        ...(fresh ? { prompt: 'login', max_age: String(FRESH_SECONDS) } : {}),
      }),
    );
    return { redirectUrl: address.href, login: this.logins.add(login) };
  }

  async completeLogin({ login: token, returned }: ServiceAnswer): Promise<FinishedLogin> {
    const login = token && this.logins.take(token);
    if (login === undefined) throw new ServiceSignInError('login-unknown');
    const { service, verifier } = login;
    const canDoWithout = login.asksToRefresh ? 'refresh' : undefined;
    const state = login.state.reveal();
    const address = new URL(this.settings.redirectUri);
    for (const [name, value] of Object.entries(returned)) address.searchParams.set(name, value);

    const given = await withoutSecrets({ withSecret: true, state, canDoWithout }, async () =>
      givenIn(
        await authorizationCodeGrant(service, address, {
          expectedState: state,
          expectedNonce: login.nonce.reveal(),
          pkceCodeVerifier: verifier.reveal(),
          idTokenExpected: true,
        }),
      ),
    );
    const subject = given.proof?.['sub'];
    if (typeof subject !== 'string') throw new ServiceSignInError('answer-unusable');
    if (subject === '' || subject.length > LONGEST_SUBJECT) {
      throw new ServiceSignInError('claim-unusable');
    }
    return {
      who: await this.whoIsIn(given, subject, service),
      proof: given.impersonal,
      refreshToken: given.refreshToken,
      signedInAgoMs: signedInAgoMs(given.proof),
    };
  }

  async signOutAddress(proof: Secret | undefined): Promise<ServiceSignOutAddress | undefined> {
    const service = await this.describedAnew();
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

  async askAgain(refreshToken: Secret, subject: string): Promise<AskedAgain> {
    // One limit for all that it takes: the description, the answer, the keys, and the rest about the person.
    // Afterwards nothing of it goes on, so nobody uses this refresh token any more.
    const limit = new AbortController();
    const cancel = this.parts.timers.after(ANSWER_LIMIT_MS, () => {
      limit.abort();
    });
    try {
      const described = await unlessStopped(this.describedService(), limit.signal);
      const service = this.askedUntil(limit.signal, described);
      const given = await withoutSecrets({ withSecret: true, isAboutSession: true }, async () =>
        givenIn(await refreshTokenGrant(service, refreshToken.reveal())),
      );
      const who = await this.whoIsIn(given, subject, service).catch((error: unknown) => {
        // The refresh token has come all the same, and the one that was used may be worth nothing now.
        if (error instanceof ServiceSignInError) return error;
        throw error;
      });
      return { refreshToken: given.refreshToken, who };
    } finally {
      cancel();
    }
  }

  async check(): Promise<ServiceSaysOfItself> {
    // A login that begins at this moment waits for the same answer.
    this.described = undefined;
    return { givesRefreshTokens: givesRefreshTokens(await this.describedService()) };
  }

  /** What the service says about this person. When the proof does not have all of it, it is asked for more. */
  private async whoIsIn(
    { proof, accessToken }: Given,
    subject: string,
    service: Configuration,
  ): Promise<ExternalIdentity> {
    if (proof !== undefined && proof['sub'] !== subject) {
      throw new ServiceSignInError('another-person');
    }
    const fields = fieldsFor(this.settings.claims);
    const answers: Claims[] = proof === undefined ? [] : [proof];
    const canSayMore = service.serverMetadata().userinfo_endpoint !== undefined;
    if (canSayMore && !(proof !== undefined && isComplete(proof, fields))) {
      answers.push(
        await withoutSecrets({ withSecret: false }, () =>
          // It compares the subject, so that the answer is about the same person.
          fetchUserInfo(service, accessToken, subject),
        ),
      );
    }
    // A service need not prove anything again when it refreshes, but then it has to say it when it is asked.
    if (answers.length === 0) throw new ServiceSignInError('answer-unusable');
    return { issuer: this.settings.issuer, subject, ...whatIsSaid(answers, fields) };
  }

  /** The service as it was described, for questions that all end when `until` comes. */
  private askedUntil(until: AbortSignal, described: Configuration): Configuration {
    const { clientId } = this.settings;
    const service = new Configuration(
      described.serverMetadata(),
      clientId,
      { [clockTolerance]: CLOCKS_APART_SECONDS },
      this.showSecret(),
    );
    service[customFetch] = fetchFromService({ ...this.parts, until });
    for (const change of this.changes()) change(service);
    return service;
  }

  /** What is different from how the library does it by itself. */
  private changes(): readonly ((service: Configuration) => void)[] {
    return [
      // Without it, the library trusts the connection and never looks at the signature of the proof.
      enableNonRepudiationChecks,
      ...(this.settings.mayBePlain ? [allowHttp] : []),
    ];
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

  /**
   * The same, asked for at this moment. Everybody else goes by the last answer until there is a new one, so they do
   * not wait for this.
   */
  private async describedAnew(): Promise<Configuration> {
    const at = this.parts.timers.now();
    const service = await this.askForDescription();
    this.described = { at, service: Promise.resolve(service) };
    return service;
  }

  private async askForDescription(): Promise<Configuration> {
    const { issuer, address, clientId } = this.settings;
    const service = await withoutSecrets({ withSecret: false }, () =>
      discovery(address, clientId, { [clockTolerance]: CLOCKS_APART_SECONDS }, this.showSecret(), {
        [customFetch]: fetchFromService(this.parts),
        execute: [...this.changes()],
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

const givenIn = (answer: TokenEndpointResponse & TokenEndpointResponseHelpers): Given => ({
  proof: answer.claims(),
  impersonal:
    answer.id_token !== undefined && saysNothingPersonal(answer.id_token)
      ? new Secret(answer.id_token)
      : undefined,
  accessToken: answer.access_token,
  refreshToken: answer.refresh_token === undefined ? undefined : new Secret(answer.refresh_token),
});

/**
 * Only from the proof, which is signed and for this one login. Both times are of the service, so it does not matter
 * whether its clock is right.
 */
function signedInAgoMs({ iat, auth_time: signedIn }: Claims = {}): FinishedLogin['signedInAgoMs'] {
  if (signedIn === undefined) return undefined;
  if (typeof iat !== 'number' || typeof signedIn !== 'number') return 'unusable';
  const ago = iat - signedIn;
  // A service can have several clocks. What is later than that is no time in seconds.
  return ago < -CLOCKS_APART_SECONDS ? 'unusable' : Math.max(0, ago) * 1000;
}

/** Only recommended, so a service that says nothing about it may still do it (Discovery 1.0, section 3). */
function givesRefreshTokens(service: Configuration): boolean {
  const { scopes_supported: known } = service.serverMetadata();
  return known?.includes(REFRESH_SCOPE) ?? true;
}

/** Without a word about it, a service takes the secret in the header (Discovery 1.0, section 3). */
function wayThatItTakes({
  token_endpoint_auth_methods_supported: known = ['client_secret_basic'],
}: Parameters<ClientAuth>[0]): OidcSettings['secretIn'] {
  if (known.includes('client_secret_basic')) return 'header';
  return known.includes('client_secret_post') ? 'form' : undefined;
}
