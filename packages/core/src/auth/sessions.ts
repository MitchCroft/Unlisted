import { asAuditEntryId } from '../audit/audit-entry.js';
import type { Actor } from '../access/authorise.js';
import type { Secret } from '../credentials/secret.js';
import { describeError } from '../errors/describe-error.js';
import type { AccountId } from '../ids.js';
import type { WaysToSignIn } from '../ports/account-repository.js';
import type { SignInMethod } from '../ports/auth-provider.js';
import type { Clock } from '../ports/clock.js';
import { DatabaseError } from '../ports/database-error.js';
import type { IdGenerator } from '../ports/id-generator.js';
import type { Logger } from '../ports/logger.js';
import type {
  SessionRepository,
  SessionsOver,
  SessionToAdd,
  StoredSession,
} from '../ports/session-repository.js';
import type { TokenGenerator } from '../ports/token-generator.js';
import { problemCodeOf } from '../problems/problems.js';

export interface SessionLimits {
  /** After so long without being used, a session ends. */
  readonly idleMs: number;
  /** After so long it ends, however much it is used. */
  readonly absoluteMs: number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
export const DEFAULT_SESSION_LIMITS: SessionLimits = { idleMs: 7 * DAY, absoluteMs: 30 * DAY };

/** How far ahead of the clock a session may have begun. Two computers never agree to the second. */
export const CLOCKS_DIFFER_BY = 5 * MINUTE;

/** Who asks, and how they signed in. */
export interface SignedIn extends Actor {
  readonly method: SignInMethod;
}

/** A session that has not begun. */
export interface PreparedSession {
  /** Belongs to nobody until the session is stored. */
  readonly token: Secret;
  /** What to store, for the account that it turns out to be. */
  readonly of: (accountId: AccountId) => SessionToAdd;
}

/** Whether somebody from the sign-in service may still come in, see `ServiceSessions`. */
export interface VouchesForSessions {
  /**
   * The session as it is now. That can be another role than before. Undefined when nobody gets in with it at
   * this moment. `readAgain` reads it anew. It can ask the service and wait for it.
   */
  stillVouchedFor(
    session: StoredSession,
    readAgain: () => Promise<StoredSession | undefined>,
  ): Promise<StoredSession | undefined>;
}

export interface SessionsParts {
  readonly repository: SessionRepository;
  readonly tokens: TokenGenerator;
  readonly ids: IdGenerator;
  readonly clock: Clock;
  readonly logger: Logger;
  readonly limits: SessionLimits;
  /** A session counts only while the way in which it began is one of these. */
  readonly ways: WaysToSignIn;
  /** For those that began at the sign-in service. Without it, nobody gets in with one of them. */
  readonly service: VouchesForSessions | undefined;
}

/**
 * Who is signed in. The browser has a random token, and the database only a hash of it, so nobody can
 * sign in with what is in a copy of the database. Every way to sign in starts its sessions here.
 *
 * Whether the account is active and what it may do is looked up each time, so a change of either counts at
 * once. What changes at the sign-in service counts as soon as that is asked again (`ServiceSessions`).
 *
 * Whatever goes on for longer than one request, such as a connection that stays open, has to call `find` again
 * and again.
 */
export class Sessions {
  constructor(private readonly parts: SessionsParts) {
    const { idleMs, absoluteMs } = parts.limits;
    // With anything else, no session would ever end.
    if (![idleMs, absoluteMs].every((limit) => Number.isSafeInteger(limit) && limit > 0)) {
      throw new RangeError('The limits of a session have to be whole numbers above 0');
    }
  }

  /**
   * Starts a session with a new token, after a sign-in. Undefined when the account is not active, or when
   * its password was replaced since `passwordHash` was read: then the sign-in did not work.
   *
   * An account has at most `MOST_SESSIONS`. With one more, the one that was not used for the longest time
   * ends. `before` is the session that the browser had until now. It ends only when the new one starts, and
   * only when it is one of this account.
   */
  async start(
    accountId: AccountId,
    method: SignInMethod,
    passwordHash?: string,
    before?: Secret,
  ): Promise<Secret | undefined> {
    const { token, of } = this.prepare(method, before);
    const { session, entry, over } = of(accountId);
    const isStarted = await this.parts.repository.add(session, entry, passwordHash, over);
    return isStarted ? token : undefined;
  }

  /**
   * For whoever stores the session together with something else, in one step. They have to look at whether
   * the account is active, in that step. `before` is as for `start`.
   */
  prepare(method: SignInMethod, before?: Secret): PreparedSession {
    const { tokens, ids } = this.parts;
    const token = tokens.newToken();
    return {
      token,
      of: (accountId) => ({
        session: {
          tokenHash: tokens.hashOf(token),
          accountId,
          method,
          replaces: before && tokens.hashOf(before),
        },
        entry: {
          id: asAuditEntryId(ids.newId()),
          personId: undefined,
          accountId,
          action: method === 'service' ? 'login-with-service' : 'login-with-password',
          details: {},
        },
        over: this.over(),
      }),
    };
  }

  /** Who has this token. Undefined for nobody. Counts as a use of the session. */
  async find(token: Secret): Promise<SignedIn | undefined> {
    const { repository, tokens, clock, limits } = this.parts;
    const tokenHash = tokens.hashOf(token);
    const read = () => this.read(tokenHash, this.parts.ways);
    const session = await read();
    if (session === undefined) return undefined;
    const now = clock.now().getTime();
    const age = now - session.startedAt.getTime();
    const idle = now - session.lastSeenAt.getTime();
    if (age >= limits.absoluteMs || idle >= limits.idleMs) {
      await repository.remove(tokenHash);
      return undefined;
    }
    // The clock was wrong then, or is now, so nobody can tell how old it is. It is not removed, because it
    // counts again when the clock is right.
    if (Math.min(age, idle) < -CLOCKS_DIFFER_BY) return undefined;
    const vouchedFor =
      session.method === 'service'
        ? await this.parts.service?.stillVouchedFor(session, read)
        : session;
    if (vouchedFor === undefined) return undefined;
    // Not with each request, because each would then write to the disk.
    if (idle >= Math.min(10 * MINUTE, limits.idleMs / 10)) await repository.touch(tokenHash);
    const { accountId, role, method } = vouchedFor;
    return { accountId, role, method };
  }

  /**
   * The session as it is: also one that lets nobody in at this moment, such as one from a sign-in service that
   * does not answer. Asks no service, and is no use of the session. Undefined when there is none.
   *
   * Only for whoever signs out of it. Never let somebody in by this.
   */
  async look(token: Secret): Promise<SignedIn | undefined> {
    const session = await this.read(this.parts.tokens.hashOf(token), undefined);
    return session && { accountId: session.accountId, role: session.role, method: session.method };
  }

  /** Signs out. Works for every session that `look` finds, and asks nobody. */
  end(token: Secret): Promise<void> {
    return this.parts.repository.remove(this.parts.tokens.hashOf(token));
  }

  /** Signs the account out everywhere. */
  endAll(accountId: AccountId): Promise<void> {
    return this.parts.repository.removeAll(accountId);
  }

  /**
   * Deletes what has ended without being used again, and what began in a way that is switched off now, so
   * that it is not back when that is on again. For each start of the app, and once a day.
   */
  removeEnded(): Promise<number> {
    return this.parts.repository.removeOlder(this.over());
  }

  /**
   * Which of these have not ended, by the hash of their token. Asks no service, and is no use of them. For whatever
   * is kept outside the database for as long as a session lasts.
   */
  whichGoOn(tokenHashes: readonly string[]): Promise<ReadonlySet<string>> {
    return this.parts.repository.whichGoOn(tokenHashes, this.over());
  }

  private over(): SessionsOver {
    const { clock, limits, ways } = this.parts;
    const now = clock.now().getTime();
    return {
      ways,
      startedBefore: new Date(now - limits.absoluteMs),
      seenBefore: new Date(now - limits.idleMs),
    };
  }

  /** Without `ways`, also one that began in a way that is off. */
  private async read(
    tokenHash: string,
    ways: WaysToSignIn | undefined,
  ): ReturnType<SessionRepository['find']> {
    try {
      return await this.parts.repository.find(tokenHash, ways);
    } catch (error) {
      if (!isDamage(error)) throw error;
      this.parts.logger.error('A session cannot be read, so whoever has it is signed out', {
        problemCode: problemCodeOf(error),
        ...describeError(error),
      });
      // Signing in again gives a new one, and nobody has to read about this one twice.
      await this.parts.repository.remove(tokenHash);
      return undefined;
    }
  }
}

/** Whether one stored value is at fault, and not the database as a whole. */
export const isDamage = (error: unknown): boolean =>
  error instanceof DatabaseError && error.place !== undefined;
