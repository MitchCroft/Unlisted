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
import type { PostgresDatabase } from '../postgres.js';
import { account, localLogin, session } from '../schema/postgres.js';
import { addSession, isAskedWith, isAsRead } from './postgres-session-steps.js';
import { beganInAnotherWay, toSession } from './session-row.js';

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
    const { accountId } = added;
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
        await addSession(tx, { session: added, entry, over }, now);
        return true;
      },
      // Each statement has to see what was committed while an earlier one waited.
      { isolationLevel: 'read committed' },
    );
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
    const begun = await this.db.transaction(
      (tx) =>
        tx
          .update(session)
          .set({ askedAt })
          .where(isAsRead(read))
          .returning({ tokenHash: session.tokenHash }),
      // Two that begin at once wait for each other, and the second one sees what the first one did.
      { isolationLevel: 'read committed' },
    );
    return begun.length === 0 ? undefined : { tokenHash: read.tokenHash, askedAt };
  }

  async keepRefreshToken(question: SessionQuestion, refreshToken: string): Promise<void> {
    await this.db.transaction(
      (tx) =>
        tx
          .update(session)
          .set({ encryptedRefreshToken: refreshToken })
          .where(isAskedWith(question)),
      { isolationLevel: 'read committed' },
    );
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
        or(
          lte(session.startedAt, over.startedBefore),
          lte(session.lastSeenAt, over.seenBefore),
          over.ways && beganInAnotherWay(over.ways),
        ),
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
