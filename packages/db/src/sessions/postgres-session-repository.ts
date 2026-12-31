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
import { toRow } from '../audit/audit-row.js';
import type { PostgresDatabase } from '../postgres.js';
import { account, auditEvent, localLogin, session } from '../schema/postgres.js';
import { toSession } from './session-row.js';

export class PostgresSessionRepository implements SessionRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
  ) {}

  add(
    added: NewSession,
    entry: NewAuditEntry,
    passwordHash?: string,
    over?: SessionsOver,
  ): Promise<boolean> {
    const { tokenHash, accountId, method, replaces } = added;
    return this.db.transaction(
      async (tx) => {
        // Whoever disables the account or replaces its password waits until this is over, and then ends
        // this session with the others. If they were first, this waits, and sees what they did. Other
        // sign-ins with this account wait too, or each would miss the sessions that the others add.
        const active = await tx
          .select({ id: account.id })
          .from(account)
          .where(and(eq(account.id, accountId), eq(account.status, 'active')))
          .for('no key update');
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
        if (replaces !== undefined) {
          await tx
            .delete(session)
            .where(and(eq(session.tokenHash, replaces), eq(session.accountId, accountId)));
        }
        // Never the new one, whatever the times of the others are.
        const surplus = await tx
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
          .offset(MOST_SESSIONS - 1);
        if (surplus.length > 0) {
          const hashes = surplus.map((each) => each.tokenHash);
          await tx.delete(session).where(inArray(session.tokenHash, hashes));
        }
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
    await this.db.transaction(
      async (tx) => {
        // Whatever ends several sessions of one account holds the account first. Two that end the same
        // ones in another order could otherwise wait for each other for ever.
        await tx
          .select({ id: account.id })
          .from(account)
          .where(eq(account.id, accountId))
          .for('no key update');
        await tx.delete(session).where(eq(session.accountId, accountId));
      },
      { isolationLevel: 'read committed' },
    );
  }

  async removeOlder(over: SessionsOver): Promise<number> {
    const ended = this.db
      .select({ tokenHash: session.tokenHash })
      .from(session)
      .where(
        or(lte(session.startedAt, over.startedBefore), lte(session.lastSeenAt, over.seenBefore)),
      )
      // Those of many accounts, so it cannot hold each account first. It never waits for anybody instead:
      // what something else changes or ends at this moment is left for the next time.
      .for('update', { skipLocked: true });
    const removed = await this.db
      .delete(session)
      .where(inArray(session.tokenHash, ended))
      .returning({ accountId: session.accountId });
    return removed.length;
  }
}
