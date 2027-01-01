import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId } from '../ids.js';
import type { AccountRole } from './access-repository.js';
import type { WaysToSignIn } from './account-repository.js';
import type { SignInMethod } from './auth-provider.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

/** How many open sessions one account can have. With one more, the one unused for the longest ends. */
export const MOST_SESSIONS = 20;

/** A session that began at or before the one time, or was last seen at or before the other, is over. */
export interface SessionsOver {
  readonly startedBefore: Date;
  readonly seenBefore: Date;
  /**
   * The ways to sign in that are on. One that began in another way is over too, also one from another
   * service than this. Without it, all ways count.
   */
  readonly ways?: WaysToSignIn | undefined;
}

export interface NewSession {
  /** From `TokenGenerator.hashOf`, never the token. */
  readonly tokenHash: string;
  readonly accountId: AccountId;
  readonly method: SignInMethod;
  /**
   * The hash of the session that the browser had before. When it is one of the same account, it ends in the
   * same step, so that it takes no place of another one. One of somebody else stays as it is.
   */
  readonly replaces?: string | undefined;
  /**
   * For one from the sign-in service: what the app asks the service with about them again, sealed by
   * `RefreshTokens`. It is gone with the session. Without it, the service gave none.
   */
  readonly refreshToken?: string | undefined;
  /**
   * For one from the sign-in service: how long before the session the service vouched for them. That is a while when they
   * had to enter a password in between. 0 if absent.
   */
  readonly answerAgeMs?: number | undefined;
}

/** A session together with what belongs into the same step. */
export interface SessionToAdd {
  readonly session: NewSession;
  /** For the audit trail. */
  readonly entry: NewAuditEntry;
  /** Those that are over take no place of another one. Without it, all count. */
  readonly over: SessionsOver | undefined;
}

/** A session with what its account may do at this moment, not when it began. */
export interface StoredSession extends Omit<NewSession, 'answerAgeMs'> {
  readonly role: AccountRole;
  readonly startedAt: Date;
  /** Up to a few minutes old, see `Sessions`. */
  readonly lastSeenAt: Date;
  /** When the service last vouched for them. Not for a session from before the app asked for refresh tokens. */
  readonly answeredAt?: Date | undefined;
  /**
   * When the app asked the service and has not stored an answer. That can be at this moment, or the answer was
   * lost.
   */
  readonly askedAt?: Date | undefined;
}

/** A question to the service about one session, from `beginQuestion`. */
export interface SessionQuestion {
  readonly tokenHash: string;
  readonly askedAt: Date;
}

/** A session is damaged, so nobody can tell whose it is or when it ends. Holds no stored value. */
export class UnreadableSessionError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;

  constructor(
    /** With its table: `session.started_at`. */
    readonly place: string,
  ) {
    super('A session cannot be read');
  }
}

/** Who is signed in. The time comes from the app's clock. */
export interface SessionRepository {
  /**
   * Adds the session, and writes the entry into the audit trail in the same step. False, with neither of
   * them, when the account is not active, or when `passwordHash` is given and is not its password any more.
   * Checking a password takes a moment in which both can change.
   *
   * Also in this step, others of the account end until it has `MOST_SESSIONS` with the new one: those that
   * were not used for the longest time, and never the new one. Those that are `over` do not count. Without
   * `over`, all count. Ending them writes nothing into the audit trail, as with `remove`.
   */
  add(
    session: NewSession,
    entry: NewAuditEntry,
    passwordHash?: string,
    over?: SessionsOver,
  ): Promise<boolean>;
  /**
   * Undefined also when the account is not active, and when the session began in none of these `ways`, as in
   * `SessionsOver`. Fails with `UnreadableSessionError`.
   */
  find(tokenHash: string, ways?: WaysToSignIn): Promise<StoredSession | undefined>;
  /**
   * Writes down that the service is being asked about this session from now on, if it is still as it was read.
   * Undefined when it is not: it has ended, or something else asks or has asked, whichever process that is.
   * So of two that begin with the same session, one asks.
   */
  beginQuestion(session: StoredSession): Promise<SessionQuestion | undefined>;
  /**
   * Keeps another refresh token without an answer about the person, so it is still a question without one.
   * Does nothing when this question is not the last one.
   */
  keepRefreshToken(question: SessionQuestion, refreshToken: string): Promise<void>;
  /**
   * Whether the session that began last at the service has no refresh token although the app had asked for one.
   */
  cameWithoutRefreshToken(): Promise<boolean>;
  /**
   * Which of these somebody can still get in with: they are there, their account is active, and they are not
   * `over`. Is no use of them, and removes none.
   */
  whichGoOn(tokenHashes: readonly string[], over: SessionsOver): Promise<ReadonlySet<string>>;
  /** Writes down that it is in use now. Does nothing when it has ended. */
  touch(tokenHash: string): Promise<void>;
  remove(tokenHash: string): Promise<void>;
  /** All of this account. */
  removeAll(accountId: AccountId): Promise<void>;
  /**
   * Those that are over. Answers with how many. One that something else changes at this moment can stay
   * until the next time.
   */
  removeOlder(over: SessionsOver): Promise<number>;
}
