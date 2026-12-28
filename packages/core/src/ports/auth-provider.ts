/** What a login method proves about a user. Everything after this is shared code. */
export interface ExternalIdentity {
  readonly issuer: string;
  readonly subject: string;
  readonly email: string;
  readonly emailVerified: boolean;
  readonly displayName: string;
  readonly groups: readonly string[];
}

/**
 * A login-method plug-in (local accounts, generic OIDC, later trusted-header).
 * Matching, provisioning and sessions are shared code (docs/design.md, Authentication).
 */
export interface AuthProvider {
  readonly kind: string;
  /** Start a login and return where to send the browser. */
  startLogin(state: string): Promise<{ readonly redirectUrl: string }>;
  /** Turn the callback into an external identity, or reject. */
  completeLogin(callbackParams: Readonly<Record<string, string>>): Promise<ExternalIdentity>;
}
