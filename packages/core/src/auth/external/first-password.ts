import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { WaysToSignIn } from '../../ports/account-repository.js';
import { TooManyPasswordsError, type PasswordHasher } from '../../ports/password-hasher.js';
import type { Connection } from '../../ports/service-account-repository.js';
import type { Timers } from '../../ports/timers.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import { passwordProblems, type AccountProblem } from '../new-login.js';
import { SECONDS_WHEN_BUSY } from '../password-check.js';
import type { Sessions } from '../sessions.js';
import type { ForAWhile } from './for-a-while.js';
import type { ServiceAccounts } from './service-accounts.js';
import type { InSession, SignedInAnew } from './service-sign-in.js';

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

/** Who is signed in, and what they bring. */
export interface ChooseAsks extends InSession {
  /** From the cookie of this browser, see `ServiceSignInResult`. */
  readonly signedIn: Secret | undefined;
  readonly password: Secret;
}

export interface FirstPasswordParts {
  readonly service: Pick<ServiceAccounts, 'connectionOf' | 'addFirstPassword'>;
  /** The same one as that of `ServiceSignIn`. */
  readonly signedInAnew: ForAWhile<SignedInAnew>;
  readonly sessions: Pick<Sessions, 'prepare'>;
  readonly hasher: Pick<PasswordHasher, 'hash'>;
  readonly timers: Pick<Timers, 'now'>;
  readonly tokens: Pick<TokenGenerator, 'hashOf'>;
  readonly ways: WaysToSignIn;
}

/**
 * Somebody whose account the sign-in service made chooses a password for it, so that they can also get in
 * without the service (docs/architecture/decisions/0035-connecting-accounts.md, #542).
 *
 * There is no old password to ask for, and a browser that was left open must never be enough. So they sign in
 * at the service once more. What that allows is for one account, one session, this one thing, one time and a
 * few minutes.
 */
export class FirstPassword {
  constructor(private readonly parts: FirstPasswordParts) {}

  /**
   * What somebody has to do for it next: sign in at the service, or choose one now. Undefined when there is
   * none to choose.
   */
  next(
    asks: Omit<ChooseAsks, 'password'>,
    connection: Connection,
  ): 'after-sign-in' | 'now' | undefined {
    if (this.whyNone(connection) !== undefined) return undefined;
    return this.find(asks) === undefined ? 'after-sign-in' : 'now';
  }

  /**
   * Why there is none to choose. Ask it before the login that is for a first password: see `ServiceSignIn`, whose
   * `begin` knows nothing about the account.
   */
  async whyNot(accountId: AccountId): Promise<NoFirstPassword | undefined> {
    if (!this.parts.ways.password) return 'passwords-off';
    return this.whyNone(await this.parts.service.connectionOf(accountId));
  }

  async choose(asks: ChooseAsks): Promise<FirstPasswordAnswer> {
    const { accountId, signedIn, password } = asks;
    const { service, sessions, hasher, signedInAnew } = this.parts;
    const why = await this.whyNot(accountId);
    if (why !== undefined) return { ok: false, reason: why };
    const person = this.find(asks);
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

  private find({
    accountId,
    session,
    signedIn,
  }: Omit<ChooseAsks, 'password'>): SignedInAnew | undefined {
    const { signedInAnew, timers, tokens } = this.parts;
    const person = signedInAnew.find(signedIn);
    if (person?.accountId !== accountId || person.sessionHash !== tokens.hashOf(session)) {
      return undefined;
    }
    return timers.now() < person.until ? person : undefined;
  }

  private whyNone({ hasPassword, connectedWith }: Connection): NoFirstPassword | undefined {
    if (!this.parts.ways.password) return 'passwords-off';
    if (hasPassword) return 'has-password';
    return connectedWith === undefined ? 'not-connected' : undefined;
  }
}
