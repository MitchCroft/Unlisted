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
  /** Lets the address of the service begin with `http`. Then anybody in between can read and change it all. */
  readonly allowHttp?: boolean;
  /** What to ask for. `openid profile email` unless it is set, and always with `openid`. */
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
