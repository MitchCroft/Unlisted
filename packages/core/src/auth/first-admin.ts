import { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';
import type { AdminsBefore, WaysToSignIn } from '../ports/account-repository.js';
import type { Logger } from '../ports/logger.js';
import { TooManyPasswordsError } from '../ports/password-hasher.js';
import type { Timers } from '../ports/timers.js';
import type { TokenGenerator } from '../ports/token-generator.js';
import type { Accounts } from './accounts.js';
import type { AccountProblem, NewLogin } from './new-login.js';
import { OnceAnHour } from './once-an-hour.js';
import { SECONDS_WHEN_BUSY } from './password-check.js';
import { SignInLimits } from './sign-in-limits.js';
import { visitorOf } from './visitor.js';

export interface SetUp extends NewLogin {
  /** What was typed as the code. */
  readonly code: Secret;
  /** The IP address of the visitor, as in `TypedLogin`. */
  readonly from: string | undefined;
  /** They know that it will be a second account for this address. */
  readonly evenIfSecond?: boolean | undefined;
}

export type SetUpResult =
  | { readonly ok: true; readonly accountId: AccountId }
  /** There is nothing to set up: there is an admin, or nobody signs in with a password. */
  | { readonly ok: false; readonly reason: 'closed' }
  | { readonly ok: false; readonly reason: 'wrong-code' }
  /**
   * An account from the service has this address. Nothing was made, and the code still works: ask, and then
   * send the same again with `evenIfSecond`.
   */
  | { readonly ok: false; readonly reason: 'will-be-second-account' }
  | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number }
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      readonly problems: readonly AccountProblem[];
    };

export interface FirstAdminParts {
  readonly accounts: Pick<Accounts, 'needsFirstAdmin' | 'addFirstAdmin' | 'adminsFrom'>;
  readonly tokens: TokenGenerator;
  readonly timers: Timers;
  readonly logger: Logger;
  readonly ways: WaysToSignIn;
}

const CLOSED = { ok: false, reason: 'closed' } as const;

/**
 * Lets whoever runs the app make the first admin. They show that the app is theirs with a code that only
 * they can read: it stands in the log, or they chose it themselves. A stranger who finds a new copy of the
 * app on the internet does not have it.
 *
 * The code is there only while no active admin has a password, and works once. It also ends when somebody
 * becomes an admin through the sign-in service. The app keeps only its hash, in memory, so a restart makes
 * another one. The same way leads back in when a sign-in service is broken that all admins came from: those
 * who were there at the start do not count.
 */
export class FirstAdmin {
  private codeHash: string | undefined;
  /** The admins who were there when the code was made. */
  private before: AdminsBefore | undefined;
  /** Of its own, so that nobody who tries passwords keeps the operator waiting here. */
  private readonly limits: SignInLimits;
  private readonly wrongCodes: OnceAnHour;

  constructor(private readonly parts: FirstAdminParts) {
    this.limits = new SignInLimits(parts.timers);
    this.wrongCodes = new OnceAnHour(parts.timers);
  }

  /**
   * For each start of the app. `chosen` is the code that the operator has set. Gives back a code only if it
   * made one, for the operator to read, and never the chosen one, which they know.
   */
  async open(chosen: Secret | undefined): Promise<Secret | undefined> {
    const { accounts, tokens, ways } = this.parts;
    this.codeHash = undefined;
    this.before = ways.service === undefined ? undefined : await accounts.adminsFrom(ways.service);
    if (!ways.password || !(await accounts.needsFirstAdmin(this.before))) return undefined;
    const code = chosen ?? tokens.newToken();
    this.codeHash = this.hashOf(code);
    return chosen === undefined ? code : undefined;
  }

  /** Whether somebody with the code can make an admin now. */
  async isOpen(): Promise<boolean> {
    if (this.codeHash === undefined) return false;
    if (await this.parts.accounts.needsFirstAdmin(this.before)) return true;
    // Another copy of the app has made one, or one has come from the service.
    this.codeHash = undefined;
    return false;
  }

  /**
   * Whether there is no admin at all, so that the first page should ask for the code. When all admins come
   * from the service, the code works too, but nobody has to set anything up.
   */
  async isNeeded(): Promise<boolean> {
    const { accounts, ways } = this.parts;
    if (!(await this.isOpen())) return false;
    return (
      ways.service === undefined || (await accounts.adminsFrom(ways.service)).admins.length === 0
    );
  }

  async setUp({ code, from, evenIfSecond, ...typed }: SetUp): Promise<SetUpResult> {
    if (this.codeHash === undefined) return CLOSED;
    // One key for both, so that each visitor counts alone. Together, strangers could use up all tries.
    const visitor = visitorOf(from) ?? 'unknown';
    const attempt = this.limits.take(visitor, visitor);
    if (!attempt.ok) return { ok: false, reason: 'wait', seconds: attempt.seconds };
    // Hashes are compared, so the time that it takes says nothing about the code.
    if (this.hashOf(code) !== this.codeHash) {
      this.logWrongCode();
      return { ok: false, reason: 'wrong-code' };
    }
    // Whoever has the code guesses nothing.
    attempt.notChecked();
    try {
      const added = await this.parts.accounts.addFirstAdmin(typed, this.before, evenIfSecond);
      if (!added.ok) {
        if (added.reason === 'invalid') return added;
        if (added.reason === 'will-be-second-account') return { ok: false, reason: added.reason };
      }
      // Only now, because a mistake in the form or a question must not use the code up. Of two at the same moment, the
      // database lets one through.
      this.codeHash = undefined;
      return added.ok ? added : CLOSED;
    } catch (error) {
      if (!(error instanceof TooManyPasswordsError)) throw error;
      return { ok: false, reason: 'wait', seconds: SECONDS_WHEN_BUSY };
    }
  }

  /** Without the spaces and line breaks that come along when a code is copied. */
  private hashOf(code: Secret): string {
    return this.parts.tokens.hashOf(new Secret(code.reveal().trim() || code.reveal()));
  }

  private logWrongCode(): void {
    this.wrongCodes.run(() => {
      this.parts.logger.warn(
        'Somebody has entered a wrong code for the first admin. Without the right one, nobody gets in. ' +
          'This is logged once an hour at most',
      );
    });
  }
}
