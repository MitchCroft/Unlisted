import { asAuditEntryId } from '../audit/audit-entry.js';
import type { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';
import type { AccountRepository, WaysToSignIn } from '../ports/account-repository.js';
import type { IdGenerator } from '../ports/id-generator.js';
import { passwordProblems, type AccountProblem } from './new-login.js';
import { PasswordCheck, loginOfAccount, type PasswordCheckParts } from './password-check.js';
import type { Sessions } from './sessions.js';

export interface ChangePasswordAsks {
  /** Who is signed in. */
  readonly accountId: AccountId;
  readonly oldPassword: Secret;
  readonly newPassword: Secret;
  /** The IP address of the visitor and the mark of the browser, as in `TypedLogin`. */
  readonly from: string | undefined;
  readonly browser: Secret | undefined;
}

export type ChangePasswordAnswer =
  /** All sessions have ended. The token is that of a new one, for the browser that asked. */
  | { readonly ok: true; readonly token: Secret }
  | {
      readonly ok: false;
      readonly reason: 'invalid';
      /** About the new one. */
      readonly problems: readonly AccountProblem[];
    }
  /** The old password is not right, or not any more. */
  | { readonly ok: false; readonly reason: 'refused' }
  /** As in `SignInResult`. */
  | { readonly ok: false; readonly reason: 'wait'; readonly seconds: number }
  /** Nobody signs in with a password here, or this account has none. It never gets one by this. */
  | { readonly ok: false; readonly reason: 'passwords-off' | 'no-password' };

export interface OwnPasswordParts extends PasswordCheckParts {
  readonly accounts: Pick<
    AccountRepository,
    'find' | 'findLogin' | 'hasPassword' | 'changePassword'
  >;
  readonly sessions: Pick<Sessions, 'prepare'>;
  readonly ids: IdGenerator;
  readonly ways: WaysToSignIn;
}

/**
 * People change their own password. It needs the old one, with the limits for guessing, so a browser that
 * somebody has left open is not enough to keep them out of their account.
 */
export class OwnPassword {
  private readonly passwords: PasswordCheck;

  constructor(private readonly parts: OwnPasswordParts) {
    this.passwords = new PasswordCheck(parts);
  }

  /** Whether there is one that can be changed now. */
  async canChange(accountId: AccountId): Promise<boolean> {
    const { accounts, ways } = this.parts;
    return ways.password && (await accounts.hasPassword(accountId));
  }

  /**
   * Somebody who is signed in everywhere else is signed out there, also where they came in through the
   * sign-in service. The browser that asks goes on with a session that began with the password, because
   * that is what they have just given.
   */
  async change({
    accountId,
    oldPassword,
    newPassword,
    ...visitor
  }: ChangePasswordAsks): Promise<ChangePasswordAnswer> {
    const { accounts, hasher, ids, sessions, ways } = this.parts;
    if (!ways.password) return { ok: false, reason: 'passwords-off' };
    if (!(await accounts.hasPassword(accountId))) return { ok: false, reason: 'no-password' };
    // Before the old one, so that a new one that is too short takes none of the tries.
    const problems = passwordProblems(newPassword);
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    const typed = {
      ...visitor,
      ...(await loginOfAccount(accounts, accountId)),
      password: oldPassword,
      wrongIs: 'wrong-old-password' as const,
    };
    const checked = await this.passwords.whenRight(typed, async (proven) => {
      const { token, of } = sessions.prepare('local');
      const isChanged = await accounts.changePassword({
        proven,
        passwordHash: await hasher.hash(newPassword),
        entry: {
          id: asAuditEntryId(ids.newId()),
          personId: undefined,
          accountId,
          action: 'password-changed',
          details: { account: accountId },
        },
        session: of(accountId),
      });
      return isChanged ? token : undefined;
    });
    return checked.ok ? { ok: true, token: checked.value } : checked;
  }
}
