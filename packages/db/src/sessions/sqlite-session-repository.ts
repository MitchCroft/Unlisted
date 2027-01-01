import type {
  AccountId,
  Clock,
  NewAuditEntry,
  NewSession,
  SessionQuestion,
  SessionRepository,
  SessionsOver,
  StoredSession,
  WaysToSignIn,
} from '@unlisted/core';
import { and, desc, eq, gt, inArray, lt, lte, not, or } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from '../schema/sqlite.js';
import { beganInAnotherWay, toSession } from './session-row.js';
import { addSession, isAskedWith, isAsRead } from './sqlite-session-steps.js';

const { account, localLogin, session } = schema;

export class SqliteSessionRepository implements SessionRepository {
  constructor(
    private readonly db: BetterSQLite3Database<typeof schema>,
    private readonly clock: Clock,
  ) {}

  add(
    added: NewSession,
    entry: NewAuditEntry,
    passwordHash?: string,
    over?: SessionsOver,
  ): Promise<boolean> {
    const { accountId } = added;
    return new Promise((resolve) => {
      // No other process can write in between, so the account is still as it was looked at.
      const isAdded = this.db.transaction(
        (tx) => {
          const active = tx
            .select({ id: account.id })
            .from(account)
            .where(and(eq(account.id, accountId), eq(account.status, 'active')))
            .all();
          if (active.length === 0) return false;
          if (passwordHash !== undefined) {
            const same = tx
              .select({ accountId: localLogin.accountId })
              .from(localLogin)
              .where(
                and(eq(localLogin.accountId, accountId), eq(localLogin.passwordHash, passwordHash)),
              )
              .all();
            if (same.length === 0) return false;
          }
          const now = this.clock.now();
          addSession(tx, { session: added, entry, over }, now);
          return true;
        },
        { behavior: 'immediate' },
      );
      resolve(isAdded);
    });
  }

  async find(tokenHash: string, ways?: WaysToSignIn): Promise<StoredSession | undefined> {
    const [row] = await this.db
      .select({ session, role: account.role })
      .from(session)
      .innerJoin(account, eq(account.id, session.accountId))
      .where(
        and(
          eq(session.tokenHash, tokenHash),
          eq(account.status, 'active'),
          ways && not(beganInAnotherWay(ways)),
        ),
      );
    return row && toSession(row);
  }

  async beginQuestion(read: StoredSession): Promise<SessionQuestion | undefined> {
    const askedAt = this.clock.now();
    const { changes } = await this.db.update(session).set({ askedAt }).where(isAsRead(read));
    return changes === 0 ? undefined : { tokenHash: read.tokenHash, askedAt };
  }

  async keepRefreshToken(question: SessionQuestion, refreshToken: string): Promise<void> {
    await this.db
      .update(session)
      .set({ encryptedRefreshToken: refreshToken })
      .where(isAskedWith(question));
  }

  async cameWithoutRefreshToken(): Promise<boolean> {
    const [last] = await this.db
      .select({ token: session.encryptedRefreshToken, answeredAt: session.answeredAt })
      .from(session)
      .where(eq(session.method, 'service'))
      .orderBy(desc(session.startedAt), desc(session.tokenHash))
      .limit(1);
    return last?.token === null && last.answeredAt !== null;
  }

  async whichGoOn(
    tokenHashes: readonly string[],
    over: SessionsOver,
  ): Promise<ReadonlySet<string>> {
    const found = await this.db
      .select({ tokenHash: session.tokenHash })
      .from(session)
      .innerJoin(account, eq(account.id, session.accountId))
      .where(
        and(
          inArray(session.tokenHash, [...tokenHashes]),
          eq(account.status, 'active'),
          gt(session.startedAt, over.startedBefore),
          gt(session.lastSeenAt, over.seenBefore),
          over.ways && not(beganInAnotherWay(over.ways)),
        ),
      );
    return new Set(found.map(({ tokenHash }) => tokenHash));
  }

  async touch(tokenHash: string): Promise<void> {
    const now = this.clock.now();
    await this.db
      .update(session)
      .set({ lastSeenAt: now })
      .where(and(eq(session.tokenHash, tokenHash), lt(session.lastSeenAt, now)));
  }

  async remove(tokenHash: string): Promise<void> {
    await this.db.delete(session).where(eq(session.tokenHash, tokenHash));
  }

  async removeAll(accountId: AccountId): Promise<void> {
    await this.db.delete(session).where(eq(session.accountId, accountId));
  }

  async removeOlder(over: SessionsOver): Promise<number> {
    const { changes } = await this.db
      .delete(session)
      .where(
        or(
          lte(session.startedAt, over.startedBefore),
          lte(session.lastSeenAt, over.seenBefore),
          over.ways && beganInAnotherWay(over.ways),
        ),
      );
    return changes;
  }
}
