import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import { TooManyPasswordsError, type PasswordHasher } from '../../ports/password-hasher.js';
import type { Connection } from '../../ports/service-account-repository.js';
import type { Timers } from '../../ports/timers.js';
import { passwordProblems, type AccountProblem } from '../new-login.js';
import { SECONDS_WHEN_BUSY } from '../password-check.js';
import type { Sessions } from '../sessions.js';
import type { ForAWhile } from './for-a-while.js';
import type { ServiceAccounts } from './service-accounts.js';
import type { Begun, ServiceSignIn, SignedInAnew } from './service-sign-in.js';

/** Why this account gets none by this, whoever asks. */
export type NoFirstPassword = 'passwords-off' | 'has-password' | 'not-connected';

interface Refused<Reason extends string> {
  readonly ok: false;
  readonly reason: Reason;
}

export type FirstPasswordAnswer =
  /** All sessions have ended. The token is that of a new one, for the browser that asked. */
  | { readonly ok: true; readonly token: Secret }
  | (Refused<'invalid'> & { readonly problems: readonly AccountProblem[] })
  /** As in `SignInResult`. */
  | (Refused<'wait'> & { readonly seconds: number })
  /** They have not signed in at the service for this in this browser, or not within the last minutes. */
  | Refused<'sign-in-again'>
  /** Another account signs in with the address of this one. */
  | Refused<'address-taken'>
  | Refused<NoFirstPassword>;

export interface ChooseAsks {
  /** Who is signed in. */
  readonly accountId: AccountId;
  /** From the cookie of this browser, see `ServiceSignInResult`. */
  readonly signedIn: Secret | undefined;
  readonly password: Secret;
}

export interface FirstPasswordParts {
  readonly service: Pick<ServiceAccounts, 'connectionOf' | 'addFirstPassword'>;
  readonly signIn: Pick<ServiceSignIn, 'begin'>;
  /** The same one as that of `ServiceSignIn`. */
  readonly signedInAnew: ForAWhile<SignedInAnew>;
  readonly sessions: Pick<Sessions, 'prepare'>;
  readonly hasher: Pick<PasswordHasher, 'hash'>;
  readonly timers: Pick<Timers, 'now'>;
  readonly ways: WaysToSignIn;
}

/**
 * Somebody whose account the sign-in service made chooses a password for it, so that they can also get in
 * without the service (docs/architecture/decisions/0035-connecting-accounts.md, #542).
 *
 * There is no old password to ask for, and a browser that was left open must never be enough. So they sign in
 * at the service once more. What that allows is for one account, one browser, this one thing, one time and a
 * few minutes.
 */
export class FirstPassword {
  constructor(private readonly parts: FirstPasswordParts) {}

  /**
   * What somebody has to do for it next: sign in at the service, or choose one now. Undefined when there is
   * none to choose.
   */
  next(
    { accountId, signedIn }: Omit<ChooseAsks, 'password'>,
    connection: Connection,
  ): 'after-sign-in' | 'now' | undefined {
    if (this.whyNone(connection) !== undefined) return undefined;
    return this.find(signedIn, accountId) === undefined ? 'after-sign-in' : 'now';
  }

  /** `from` is as in `TypedLogin`. */
  async begin(
    from: string | undefined,
    accountId: AccountId,
  ): Promise<Begun | Refused<NoFirstPassword>> {
    const why = await this.whyNoneFor(accountId);
    if (why !== undefined) return { ok: false, reason: why };
    return this.parts.signIn.begin(from, accountId, 'first-password');
  }

  async choose({ accountId, signedIn, password }: ChooseAsks): Promise<FirstPasswordAnswer> {
    const { service, sessions, hasher, signedInAnew } = this.parts;
    const why = await this.whyNoneFor(accountId);
    if (why !== undefined) return { ok: false, reason: why };
    const person = this.find(signedIn, accountId);
    if (signedIn === undefined || person === undefined) {
      return { ok: false, reason: 'sign-in-again' };
    }
    const problems = passwordProblems(password);
    if (problems.length > 0) return { ok: false, reason: 'invalid', problems };
    // Nothing waits between the look and this, so of two at the same moment only one goes on.
    signedInAnew.forget(signedIn);
    let passwordHash;
    try {
      passwordHash = await hasher.hash(password);
    } catch (error) {
      if (!(error instanceof TooManyPasswordsError)) throw error;
      signedInAnew.keep(signedIn, person);
      return { ok: false, reason: 'wait', seconds: SECONDS_WHEN_BUSY };
    }
    const { token, of } = sessions.prepare('local');
    const { subject } = person;
    const added = await service.addFirstPassword({
      ...{ accountId, subject, passwordHash },
      session: of(accountId),
    });
    if (added === 'added') return { ok: true, token };
    const reasons = {
      'not-theirs': 'not-connected',
      'has-password': 'has-password',
      'login-name-taken': 'address-taken',
    } as const;
    return { ok: false, reason: reasons[added] };
  }

  private find(signedIn: Secret | undefined, accountId: AccountId): SignedInAnew | undefined {
    const person = this.parts.signedInAnew.find(signedIn);
    const counts = person?.accountId === accountId && this.parts.timers.now() < person.until;
    return counts ? person : undefined;
  }

  private async whyNoneFor(accountId: AccountId): Promise<NoFirstPassword | undefined> {
    if (!this.parts.ways.password) return 'passwords-off';
    return this.whyNone(await this.parts.service.connectionOf(accountId));
  }

  private whyNone({ hasPassword, connectedWith }: Connection): NoFirstPassword | undefined {
    if (!this.parts.ways.password) return 'passwords-off';
    if (hasPassword) return 'has-password';
    return connectedWith === undefined ? 'not-connected' : undefined;
  }
}
