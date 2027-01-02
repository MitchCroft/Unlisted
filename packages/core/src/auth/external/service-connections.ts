import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { AccountRepository, WaysToSignIn } from '../../ports/account-repository.js';
import type { Connection } from '../../ports/service-account-repository.js';
import type { TokenGenerator } from '../../ports/token-generator.js';
import { loginNameOf } from '../login-name.js';
import {
  PasswordCheck,
  loginOfAccount,
  type PasswordCheckParts,
  type TypedPassword,
} from '../password-check.js';
import type { PreparedSession, Sessions } from '../sessions.js';
import type { ConnectRefusal } from './decide-connection.js';
import type { ForAWhile } from './for-a-while.js';
import type { RefreshTokens } from './refresh-tokens.js';
import type { ServiceAccounts } from './service-accounts.js';
import type { InSession, ServiceSignIn, WaitingPerson } from './service-sign-in.js';
import type { SignOutProofs } from './sign-out-proofs.js';

/** What the page shows of somebody whom the service has just proven. */
export interface WhoWaits {
  readonly email: string;
  /** Whether the service vouches for the address. */
  readonly isVerified: boolean;
  readonly displayName: string;
}

interface Asks {
  /** Of the account, as it was typed. */
  readonly password: Secret;
  /** The IP address of the visitor and the mark of the browser, as in `TypedLogin`. */
  readonly from: string | undefined;
  readonly browser: Secret | undefined;
}

export interface ConnectAsks extends Asks {
  /** From the cookie of this browser, see `ServiceSignInResult`. */
  readonly waiting: Secret | undefined;
  /** Who is signed in. Undefined for somebody who wants to sign in with it. */
  readonly accountId: AccountId | undefined;
  /** They have read that the account is no admin afterwards. */
  readonly withoutAdminRight: boolean;
  /** The token of the session that the browser has now. */
  readonly session: Secret | undefined;
}

export interface DisconnectAsks extends Asks {
  readonly accountId: AccountId;
  /** The token of the session that asks, if that began at the service. It ends, and another one begins. */
  readonly session: Secret | undefined;
}

/** The password was not right, or the account cannot be used. The answer does not say which. */
interface Refused {
  readonly ok: false;
  readonly reason: 'refused';
}
/** As in `SignInResult`. */
interface Wait {
  readonly ok: false;
  readonly reason: 'wait';
  readonly seconds: number;
}

export type ConnectAnswer =
  | {
      readonly ok: true;
      /** For somebody who was not signed in. The token is for the cookie of the browser. */
      readonly signedIn?: { readonly accountId: AccountId; readonly token: Secret };
    }
  | Refused
  | Wait
  /** Nobody waits to be connected in this browser, or not any more. They have to go to the service again. */
  | { readonly ok: false; readonly reason: 'nothing-waits' | ConnectRefusal };

export type DisconnectAnswer =
  /** With `token`, the browser has a new session, which began with the password. */
  | { readonly ok: true; readonly token: Secret | undefined }
  | Refused
  | Wait
  /** The account has no password, or nobody signs in with one. */
  | { readonly ok: false; readonly reason: 'no-other-way' };

export interface ServiceConnectionsParts extends PasswordCheckParts {
  readonly accounts: Pick<AccountRepository, 'find' | 'findLogin'>;
  readonly service: Pick<ServiceAccounts, 'connect' | 'disconnect' | 'connectionOf'>;
  readonly sessions: Pick<Sessions, 'prepare'>;
  readonly refreshTokens: Pick<RefreshTokens, 'sealInto'>;
  readonly signIn: Pick<ServiceSignIn, 'hasAccountNow'>;
  /** The same one as that of `ServiceSignIn`. */
  readonly proofs: Pick<SignOutProofs, 'keep'>;
  /** The same one as that of `ServiceSignIn`. */
  readonly waiting: ForAWhile<WaitingPerson>;
  readonly tokens: Pick<TokenGenerator, 'hashOf'>;
  readonly ways: WaysToSignIn;
}

const NOTHING_WAITS = { ok: false, reason: 'nothing-waits' } as const;
const NO_OTHER_WAY = { ok: false, reason: 'no-other-way' } as const;

/**
 * Connects an account that has a password with somebody from the sign-in service, and disconnects it again
 * (docs/architecture/decisions/0035-connecting-accounts.md). Both need the password, which also works for this while
 * nobody can sign in with one. So nobody gets an account by an address, or by a browser that somebody else
 * has left open.
 *
 * Whom it connects never comes from the page: the service has proven it a moment ago, and only the browser
 * that was there can name it.
 */
export class ServiceConnections {
  private readonly passwords: PasswordCheck;

  constructor(private readonly parts: ServiceConnectionsParts) {
    this.passwords = new PasswordCheck(parts);
  }

  /** How an account can sign in. */
  connectionOf(accountId: AccountId): Promise<Connection> {
    return this.parts.service.connectionOf(accountId);
  }

  /** Who waits in this browser to be connected, for whoever `asks` or for somebody who signs in with it. */
  waitingFor(waiting: Secret | undefined, asks: InSession | undefined): WhoWaits | undefined {
    const who = this.find(waiting, asks?.accountId, asks?.session)?.who;
    if (who === undefined) return undefined;
    const { email, emailVerified: isVerified, displayName } = who;
    return { email, isVerified, displayName };
  }

  async connect(asks: ConnectAsks): Promise<ConnectAnswer> {
    const { waiting, accountId, withoutAdminRight, session, ...typed } = asks;
    const person = this.find(waiting, accountId, session);
    if (waiting === undefined || person === undefined) return NOTHING_WAITS;
    const { service, sessions, signIn, proofs } = this.parts;
    const { who } = person;
    const begins =
      person.of === 'sign-in'
        ? this.prepare(person, sessions.prepare('service', session))
        : undefined;
    const checked = await this.passwords.whenRight(
      {
        ...typed,
        ...(await this.loginOf(person)),
        wrongIs: accountId === undefined ? 'wrong-password' : 'wrong-password-to-connect',
      },
      async (login) => {
        const sessionOf = begins?.of;
        const result = await service.connect(who, login, { withoutAdminRight, sessionOf });
        if (!result.ok) {
          const { reason } = result;
          return reason === 'not-proven' ? undefined : ({ ok: false, reason } as const);
        }
        const signedIn = begins && { accountId: login.accountId, token: begins.token };
        return { ok: true, ...(signedIn && { signedIn }) } as const;
      },
    );
    if (!checked.ok) return checked;
    if (checked.value.ok) {
      this.parts.waiting.forget(waiting);
      signIn.hasAccountNow(who);
      const { signedIn } = checked.value;
      if (signedIn !== undefined && person.of === 'sign-in') {
        await proofs.keep(signedIn.token, signedIn.accountId, person.proof);
      }
    }
    return checked.value;
  }

  async disconnect({ accountId, session, ...typed }: DisconnectAsks): Promise<DisconnectAnswer> {
    const { service, sessions, ways } = this.parts;
    const { hasPassword } = await service.connectionOf(accountId);
    if (!ways.password || !hasPassword) return NO_OTHER_WAY;
    const begins = session && sessions.prepare('local', session);
    const checked = await this.passwords.whenRight(
      {
        ...typed,
        ...(await loginOfAccount(this.parts.accounts, accountId)),
        wrongIs: 'wrong-password-to-connect',
      },
      async (login) => {
        const done = await service.disconnect(login, begins?.of(accountId));
        if (done === 'not-proven') return undefined;
        return { token: done === 'disconnected' ? begins?.token : undefined };
      },
    );
    return checked.ok ? { ok: true, token: checked.value.token } : checked;
  }

  /** The service spoke before they typed the password, so its answer is that old when the session begins. */
  private prepare(
    { who, refreshToken: token, since }: Extract<WaitingPerson, { readonly of: 'sign-in' }>,
    { token: ofSession, of }: PreparedSession,
  ): PreparedSession {
    const { refreshTokens, timers } = this.parts;
    return {
      token: ofSession,
      of: (accountId) =>
        refreshTokens.sealInto(
          of(accountId),
          { token, subject: who.subject },
          timers.now() - since,
        ),
    };
  }

  private find(
    waiting: Secret | undefined,
    accountId: AccountId | undefined,
    session: Secret | undefined,
  ): WaitingPerson | undefined {
    const { waiting: kept, tokens } = this.parts;
    const person = kept.find(waiting);
    if (person?.of !== 'account') return accountId === undefined ? person : undefined;
    const isTheirs = person.accountId === accountId;
    const isSameSession = session && tokens.hashOf(session) === person.sessionHash;
    return isTheirs && isSameSession === true ? person : undefined;
  }

  /** Whose password it has to be. */
  private async loginOf(person: WaitingPerson): Promise<Pick<TypedPassword, 'loginName' | 'of'>> {
    const accountId = person.of === 'account' ? person.accountId : person.disconnectedFrom;
    return accountId === undefined
      ? { loginName: loginNameOf(person.who.email) ?? '' }
      : loginOfAccount(this.parts.accounts, accountId);
  }
}
