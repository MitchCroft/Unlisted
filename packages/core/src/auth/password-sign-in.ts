import type { PasswordAuthProvider, SignInResult, TypedLogin } from '../ports/auth-provider.js';
import type { KnownBrowsers } from '../ports/known-browsers.js';
import { loginNameOf } from './login-name.js';
import { PasswordCheck, type PasswordCheckParts } from './password-check.js';
import type { Sessions } from './sessions.js';

export interface PasswordSignInParts extends PasswordCheckParts {
  readonly sessions: Pick<Sessions, 'start'>;
  readonly browsers: KnownBrowsers;
}

/** Signs somebody in with the email address and the password of their account, as `PasswordCheck` says. */
export class PasswordSignIn implements PasswordAuthProvider {
  readonly kind = 'local';

  private readonly passwords: PasswordCheck;

  constructor(private readonly parts: PasswordSignInParts) {
    this.passwords = new PasswordCheck(parts);
  }

  async signIn({ email, session, ...typed }: TypedLogin): Promise<SignInResult> {
    const { browsers, sessions } = this.parts;
    // Something that is no address is looked for all the same. Nobody has it.
    const loginName = loginNameOf(email) ?? '';
    const checked = await this.passwords.whenRight(
      { ...typed, loginName },
      async ({ accountId, passwordHash }) => {
        const token = await sessions.start(accountId, this.kind, passwordHash, session);
        return token && { accountId, token, browser: browsers.mark(loginName) };
      },
    );
    return checked.ok ? { ok: true, ...checked.value } : checked;
  }
}
