import type {
  AccountId,
  Clock,
  NewAuditEntry,
  NewSession,
  SessionRepository,
  StoredSession,
} from '@unlisted/core';
import { and, eq, lt, lte, or } from 'drizzle-orm';
import { toRow } from '../audit/audit-row.js';
import type { PostgresDatabase } from '../postgres.js';
import { account, auditEvent, localLogin, session } from '../schema/postgres.js';
import { toSession } from './session-row.js';

export class PostgresSessionRepository implements SessionRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  add(added: NewSession, entry: NewAuditEntry, passwordHash?: string): Promise<boolean> {
    const { tokenHash, accountId, method } = added;
    return this.db.transaction(
      async (tx) => {
        // Whoever disables the account or replaces its password waits until this is over, and then ends
        // this session with the others. If they were first, this waits, and sees what they did.
        const active = await tx
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.id, accountId), eq(account.status, 'active')))
          .for('share');
        if (active.length === 0) return false;
        if (passwordHash !== undefined) {
          const same = await tx
            .select({ accountId: localLogin.accountId })
            .from(localLogin)
            .where(
              and(eq(localLogin.accountId, accountId), eq(localLogin.passwordHash, passwordHash)),
            );
          if (same.length === 0) return false;
        }
        const now = this.clock.now();
        await tx
          .insert(session)
          .values({ tokenHash, accountId, method, startedAt: now, lastSeenAt: now });
        await tx.insert(auditEvent).values(toRow(entry, now));
        return true;
      },
      // Each statement has to see what was committed while an earlier one waited.
      { isolationLevel: 'read committed' },
    );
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

  async removeOlder(limits: {
    readonly startedBefore: Date;
    readonly seenBefore: Date;
  }): Promise<number> {
    const removed = await this.db
      .delete(session)
      .where(
        or(
          lte(session.startedAt, limits.startedBefore),
          lte(session.lastSeenAt, limits.seenBefore),
        ),
      )
      .returning({ accountId: session.accountId });
    return removed.length;
  }
}
