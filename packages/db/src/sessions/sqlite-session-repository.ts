import { MOST_SESSIONS } from '@unlisted/core';
import type {
  AccountId,
  Clock,
  NewAuditEntry,
  NewSession,
  SessionRepository,
  SessionsOver,
  StoredSession,
} from '@unlisted/core';
import { and, desc, eq, gt, inArray, lt, lte, ne, or } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { toRow } from '../audit/audit-row.js';
import * as schema from '../schema/sqlite.js';
import { toSession } from './session-row.js';

const { account, auditEvent, localLogin, session } = schema;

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
    const { tokenHash, accountId, method, replaces } = added;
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
          tx.insert(session)
            .values({ tokenHash, accountId, method, startedAt: now, lastSeenAt: now })
            .run();
          if (replaces !== undefined) {
            tx.delete(session)
              .where(and(eq(session.tokenHash, replaces), eq(session.accountId, accountId)))
              .run();
          }
          // Never the new one, whatever the times of the others are.
          const surplus = tx
            .select({ tokenHash: session.tokenHash })
            .from(session)
            .where(
              and(
                eq(session.accountId, accountId),
                ne(session.tokenHash, tokenHash),
                over && gt(session.startedAt, over.startedBefore),
                over && gt(session.lastSeenAt, over.seenBefore),
              ),
            )
            // The hash only so that both databases choose the same one.
            .orderBy(desc(session.lastSeenAt), desc(session.startedAt), desc(session.tokenHash))
            .all()
            .slice(MOST_SESSIONS - 1);
          if (surplus.length > 0) {
            const hashes = surplus.map((each) => each.tokenHash);
            tx.delete(session).where(inArray(session.tokenHash, hashes)).run();
          }
          tx.insert(auditEvent).values(toRow(entry, now)).run();
          return true;
        },
        { behavior: 'immediate' },
      );
      resolve(isAdded);
    });
  }

  async find(tokenHash: string): Promise<StoredSession | undefined> {
    const [row] = await this.db
      .select({ session, role: account.role })
      .from(session)
      .innerJoin(account, eq(account.id, session.accountId))
      .where(and(eq(session.tokenHash, tokenHash), eq(account.status, 'active')));
    return row && toSession(row);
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
        or(lte(session.startedAt, over.startedBefore), lte(session.lastSeenAt, over.seenBefore)),
      );
    return changes;
  }
}
