import { describeError } from '../errors/describe-error.js';
import type { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';
import type { AccountRepository, LocalLogin } from '../ports/account-repository.js';
import type { KnownBrowsers } from '../ports/known-browsers.js';
import type { Logger } from '../ports/logger.js';
import { TooManyPasswordsError, type PasswordHasher } from '../ports/password-hasher.js';
import type { Timers } from '../ports/timers.js';
import { problemCodeOf } from '../problems/problems.js';
import type { FailedSignIns } from './failed-sign-ins.js';
import { loginNameOf } from './login-name.js';
import { isTooLong } from './new-login.js';
import { OnceAnHour } from './once-an-hour.js';
import { isDamage } from './sessions.js';
import type { SignInLimits } from './sign-in-limits.js';
import { visitorOf } from './visitor.js';

export interface PasswordCheckParts {
  readonly accounts: Pick<AccountRepository, 'findLogin'>;
  readonly hasher: PasswordHasher;
  readonly browsers: Pick<KnownBrowsers, 'numberOf'>;
  /** One for the whole app, so that all tries at a password count together. */
  readonly limits: SignInLimits;
  readonly failed: Pick<FailedSignIns, 'add'>;
  readonly logger: Logger;
  readonly timers: Pick<Timers, 'now'>;
}

type WrongPassword = 'wrong-password' | 'wrong-old-password' | 'wrong-password-to-connect';

export interface TypedPassword {
  /** In the form of `loginNameOf`, or empty when it is no address. */
  readonly loginName: string;
  /** Whose login it has to be. Without it, that of anybody will do. */
  readonly of?: AccountId | undefined;
  readonly password: Secret;
  /** What the audit trail says when it is wrong. Without it, that somebody wanted to sign in. */
  readonly wrongIs?: WrongPassword | undefined;
  /** As in `TypedLogin`. */
  readonly from: string | undefined;
  readonly browser: Secret | undefined;
}

/** An account with a password signs in with its own address. */
export async function loginOfAccount(
  accounts: Pick<AccountRepository, 'find'>,
  accountId: AccountId,
): Promise<Pick<TypedPassword, 'loginName' | 'of'>> {
  const account = await accounts.find(accountId);
  return { loginName: loginNameOf(account?.email ?? '') ?? '', of: accountId };
}

export type Checked<Value> =
  | { readonly ok: true; readonly value: Value }
  | { readonly ok: false; readonly reason: 'refused' }
  | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number };

const REFUSED = { ok: false, reason: 'refused' } as const;
/** When many people sign in at the same moment, the next one gets a turn after about this long. */
export const SECONDS_WHEN_BUSY = 5;

/**
 * Looks at a password, wherever somebody has to give theirs, with the limits for guessing.
 *
 * Whoever fails learns only that it did not work. Whether somebody has the address shows neither in the
 * answer nor in the time it takes: each try looks for the address once and does the work of one hash. The
 * log and the audit trail never hold what was typed, because people also type a password into the wrong
 * field.
 */
export class PasswordCheck {
  private readonly tooBusy: OnceAnHour;

  constructor(private readonly parts: PasswordCheckParts) {
    this.tooBusy = new OnceAnHour(parts.timers);
  }

  /**
   * Calls `use` once the password was right. It has to make sure, in one step with what it does, that the
   * account is active and that this is still its password. If not, it gives undefined, which nobody can tell
   * from a wrong one.
   */
  async whenRight<Value>(
    { loginName, of, password, wrongIs = 'wrong-password', from, browser }: TypedPassword,
    use: (login: LocalLogin) => Promise<Value | undefined>,
  ): Promise<Checked<Value>> {
    const { browsers, failed, limits } = this.parts;
    // It cannot be right, so nobody has guessed anything, and it takes no work and none of the tries.
    if (isTooLong(password)) return REFUSED;
    const known = browser && browsers.numberOf(browser, loginName);
    const attempt = limits.take(loginName, visitorOf(from), known);
    if (!attempt.ok) {
      failed.add({ why: 'too-many-tries' });
      return { ok: false, reason: 'wait', seconds: attempt.seconds };
    }
    try {
      const found = await this.findLogin(loginName);
      const login = of === undefined || found?.accountId === of ? found : undefined;
      const isRight = await this.verify(password, login);
      if (login === undefined || !isRight) {
        failed.add(
          login === undefined
            ? { why: 'unknown-address' }
            : { why: wrongIs, account: login.accountId },
        );
        return REFUSED;
      }
      // It looks at the account only now, so that one that is disabled takes as long as any other.
      const value = await use(login);
      if (value === undefined) {
        failed.add({ why: 'account-not-active', account: login.accountId });
        return REFUSED;
      }
      attempt.succeeded();
      return { ok: true, value };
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

  private async verify(password: Secret, login: LocalLogin | undefined): Promise<boolean> {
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
