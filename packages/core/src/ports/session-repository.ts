import type { NewAuditEntry } from '../audit/audit-entry.js';
import type { AccountId } from '../ids.js';
import type { AccountRole } from './access-repository.js';
import type { SignInMethod } from './auth-provider.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

export interface NewSession {
  /** From `TokenGenerator.hashOf`, never the token. */
  readonly tokenHash: string;
  readonly accountId: AccountId;
  readonly method: SignInMethod;
}

/** A session with what its account may do at this moment, not when it began. */
export interface StoredSession extends NewSession {
  readonly role: AccountRole;
  readonly startedAt: Date;
  /** Up to a few minutes old, see `Sessions`. */
  readonly lastSeenAt: Date;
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
   */
  add(session: NewSession, entry: NewAuditEntry, passwordHash?: string): Promise<boolean>;
  /** Undefined also when the account is not active. Fails with `UnreadableSessionError`. */
  find(tokenHash: string): Promise<StoredSession | undefined>;
  /** Writes down that it is in use now. Does nothing when it has ended. */
  touch(tokenHash: string): Promise<void>;
  remove(tokenHash: string): Promise<void>;
  /** All of this account. */
  removeAll(accountId: AccountId): Promise<void>;
  /** Those that began or were last seen before these times. Answers with how many. */
  removeOlder(limits: { readonly startedBefore: Date; readonly seenBefore: Date }): Promise<number>;
}
