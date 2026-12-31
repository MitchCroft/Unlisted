import { describeError } from '../errors/describe-error.js';
import type { LocalLogin, AccountRepository } from '../ports/account-repository.js';
import type { PasswordAuthProvider, SignInResult, TypedLogin } from '../ports/auth-provider.js';
import type { KnownBrowsers } from '../ports/known-browsers.js';
import type { Logger } from '../ports/logger.js';
import { TooManyPasswordsError, type PasswordHasher } from '../ports/password-hasher.js';
import type { Timers } from '../ports/timers.js';
import { problemCodeOf } from '../problems/problems.js';
import type { FailedSignIns } from './failed-sign-ins.js';
import { loginNameOf } from './login-name.js';
import { isDamage, type Sessions } from './sessions.js';
import { isTooLong } from './new-login.js';
import { OnceAnHour } from './once-an-hour.js';
import type { SignInLimits } from './sign-in-limits.js';
import { visitorOf } from './visitor.js';

export interface PasswordSignInParts {
  readonly accounts: Pick<AccountRepository, 'findLogin'>;
  readonly sessions: Pick<Sessions, 'start'>;
  readonly hasher: PasswordHasher;
  readonly browsers: KnownBrowsers;
  readonly limits: SignInLimits;
  readonly failed: FailedSignIns;
  readonly logger: Logger;
  readonly timers: Pick<Timers, 'now'>;
}

const REFUSED = { ok: false, reason: 'refused' } as const;
/** When many people sign in at the same moment, the next one gets a turn after about this long. */
export const SECONDS_WHEN_BUSY = 5;

/**
 * Signs somebody in with the email address and the password of their account.
 *
 * Whoever fails learns only that it did not work. Whether somebody has the address shows neither in the
 * answer nor in the time it takes: each try looks for the address once and does the work of one hash. The
 * log and the audit trail never hold what was typed, because people also type a password into the wrong
 * field.
 */
export class PasswordSignIn implements PasswordAuthProvider {
  readonly kind = 'local';

  private readonly tooBusy: OnceAnHour;

  constructor(private readonly parts: PasswordSignInParts) {
    this.tooBusy = new OnceAnHour(parts.timers);
  }

  async signIn({ email, password, from, browser, session }: TypedLogin): Promise<SignInResult> {
    const { browsers, failed, limits, sessions } = this.parts;
    // It cannot be right, so nobody has guessed anything, and it takes no work and none of the tries.
    if (isTooLong(password)) return REFUSED;
    // Something that is no address is looked for all the same. Nobody has it.
    const loginName = loginNameOf(email) ?? '';
    const known = browser && browsers.numberOf(browser, loginName);
    const attempt = limits.take(loginName, visitorOf(from), known);
    if (!attempt.ok) {
      failed.add({ why: 'too-many-tries' });
      return { ok: false, reason: 'wait', seconds: attempt.seconds };
    }
    try {
      const login = await this.findLogin(loginName);
      const isRight = await this.verify(password, login);
      if (login === undefined || !isRight) {
        failed.add(
          login === undefined
            ? { why: 'unknown-address' }
            : { why: 'wrong-password', account: login.accountId },
        );
        return REFUSED;
      }
      const { accountId, passwordHash } = login;
      // It looks at the account only now, so that one that is disabled takes as long as any other.
      const token = await sessions.start(accountId, this.kind, passwordHash, session);
      if (token === undefined) {
        failed.add({ why: 'account-not-active', account: accountId });
        return REFUSED;
      }
      const mark = browsers.mark(loginName);
      attempt.succeeded();
      return { ok: true, accountId, token, browser: mark };
    } catch (error) {
      // The database failed, or the app is too busy. That is nobody's failed try.
      attempt.notChecked();
      if (!(error instanceof TooManyPasswordsError)) throw error;
      this.logBusy();
      return { ok: false, reason: 'wait', seconds: SECONDS_WHEN_BUSY };
    }
  }

  private logBusy(): void {
    this.tooBusy.run(() => {
      this.parts.logger.warn(
        'Too many people sign in at the same moment, so somebody was asked to try again. This is ' +
          'logged once an hour at most',
      );
    });
  }

  /** Undefined also for a login that is damaged. Nobody can sign in with it, and the log says why. */
  private async findLogin(loginName: string): Promise<LocalLogin | undefined> {
    try {
      return await this.parts.accounts.findLogin(loginName);
    } catch (error) {
      this.logDamage(error);
      return undefined;
    }
  }

  private async verify(
    password: TypedLogin['password'],
    login: LocalLogin | undefined,
  ): Promise<boolean> {
    const { hasher } = this.parts;
    try {
      return await hasher.verify(password, login?.passwordHash);
    } catch (error) {
      this.logDamage(error);
      return hasher.verify(password, undefined);
    }
  }

  /** Anything else is thrown again. */
  private logDamage(error: unknown): void {
    if (!isDamage(error)) throw error;
    this.parts.logger.error(
      'The stored login of an account cannot be read. It has to get a new password',
      { problemCode: problemCodeOf(error), ...describeError(error) },
    );
  }
}
