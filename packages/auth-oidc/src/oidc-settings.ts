import type { Secret } from '@unlisted/core';

/** In which field of the answer each thing stands. Only a field at the top is looked at. */
export interface ClaimNames {
  /** `email` unless it is set. */
  readonly email?: string;
  /**
   * The field that says whether the address in `email` is verified. Unless it is set, it is
   * `email_verified`, and only as long as `email` is not set either: that field is about the usual one and
   * says nothing about an address from anywhere else, which is then never taken as verified.
   */
  readonly emailVerified?: string;
  /** `name` unless it is set. */
  readonly name?: string;
  /**
   * The list of groups. Set it only if a group decides about anything here. Without it, nobody looks for
   * groups, and `ExternalIdentity.groups` is undefined.
   */
  readonly groups?: string;
}

/** What the operator has to set for the sign-in service. */
export interface OidcSettings {
  /** The address of the service, exactly as it calls itself. A slash at the end counts. */
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: Secret;
  /** Where the service sends the browser back to. It has to be registered there in exactly this form. */
  readonly redirectUri: string;
  /** Where it sends the browser back to after signing out. It has to be registered there too. */
  readonly signedOutUri: string;
  /** Lets the address of the service begin with `http`. Then anybody in between can read and change it all. */
  readonly allowHttp?: boolean;
  /**
   * What to ask for. `openid profile email` unless it is set, and always with `openid`. The app asks for
   * `offline_access` too, by itself. Name it here only if the service does not say that it knows it.
   */
  readonly scopes?: readonly string[];
  readonly claims?: ClaimNames;
  /**
   * Where the client secret goes: in a header (`client_secret_basic`) or in the form
   * (`client_secret_post`). Unless it is set, the service decides, and the header comes first.
   */
  readonly secretIn?: 'header' | 'form';
}

/** A setting that cannot work, whatever the service says. */
export class OidcSettingsError extends Error {
  override readonly name = 'OidcSettingsError';

  constructor(
    readonly setting: keyof OidcSettings,
    /** Fixed words, without the value. */
    readonly reason: string,
  ) {
    super(`${setting}: ${reason}`);
  }
}

export interface CheckedSettings extends Pick<
  OidcSettings,
  'issuer' | 'clientId' | 'clientSecret' | 'secretIn'
> {
  readonly address: URL;
  readonly redirectUri: URL;
  readonly signedOutUri: URL;
  readonly scope: string;
  readonly claims: ClaimNames;
  /**
   * Whether the app may ask without encryption. Never if the address of the service itself is encrypted,
   * because then nobody expects that something of it is not.
   */
  readonly mayBePlain: boolean;
}

const USUAL_SCOPES = ['profile', 'email'];
/** Whoever asks for it gets a refresh token (OpenID Connect Core 1.0, section 11). */
export const REFRESH_SCOPE = 'offline_access';
/** RFC 6749, section 3.3. */
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]+$/;

export function checkSettings(settings: OidcSettings): CheckedSettings {
  const { issuer, clientId, clientSecret, secretIn, claims = {}, scopes = USUAL_SCOPES } = settings;
  const address = addressOfService(issuer, settings.allowHttp === true);
  if (clientId === '') throw new OidcSettingsError('clientId', 'is empty');

  const redirectUri = addressOfPage(settings, 'redirectUri');
  const signedOutUri = addressOfPage(settings, 'signedOutUri');
  if (!scopes.every((scope) => SCOPE.test(scope))) {
    throw new OidcSettingsError('scopes', 'has one that is empty or has a space in it');
  }
  if (Object.values(claims).includes('')) {
    throw new OidcSettingsError('claims', 'has an empty name');
  }
  return {
    issuer,
    address,
    clientId,
    clientSecret,
    redirectUri,
    signedOutUri,
    scope: [...new Set(['openid', ...scopes])].join(' '),
    claims,
    mayBePlain: address.protocol === 'http:',
    ...(secretIn === undefined ? {} : { secretIn }),
  };
}

function addressOfPage(settings: OidcSettings, setting: 'redirectUri' | 'signedOutUri'): URL {
  const address = URL.parse(settings[setting]);
  if (address === null || !/^https?:$/.test(address.protocol)) {
    throw new OidcSettingsError(setting, 'is no address of a page');
  }
  if (/[?#]/.test(settings[setting])) {
    throw new OidcSettingsError(setting, 'has something after a ? or a #');
  }
  return address;
}

function addressOfService(issuer: string, allowHttp: boolean): URL {
  const problem = (reason: string): OidcSettingsError => new OidcSettingsError('issuer', reason);
  const address = URL.parse(issuer);
  if (address === null || !/^https?:$/.test(address.protocol)) {
    throw problem('is no address that begins with https');
  }
  if (address.protocol === 'http:' && !allowHttp) {
    throw problem('begins with http, and that is not allowed');
  }
  if (address.username !== '' || address.password !== '') {
    throw problem('has a name or a password in it');
  }
  // The standard allows neither (Discovery 1.0, section 3).
  if (/[?#]/.test(issuer)) throw problem('has something after a ? or a #');
  // It has to be the address of the service itself, which is compared with the one that the service gives.
  if (address.pathname.includes('/.well-known/')) {
    throw problem('has /.well-known/ in it. Leave that and everything after it away');
  }
  return address;
}
