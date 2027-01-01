import { MOST_SESSIONS } from '@unlisted/core';
import type { SessionToAdd } from '@unlisted/core';
import { and, desc, eq, gt, inArray, ne, not } from 'drizzle-orm';
import { record, type Transaction } from '../accounts/sqlite-account-steps.js';
import { session } from '../schema/sqlite.js';
import { beganInAnotherWay } from './session-row.js';

/**
 * Adds the session and ends those that it takes the place of (`SessionRepository.add`). Only for an account
 * that is active, and in a step in which no other process can write.
 */
export function addSession(
  tx: Transaction,
  { session: added, entry, over }: SessionToAdd,
  now: Date,
): void {
  const { tokenHash, accountId, method, replaces } = added;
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
        over?.ways && not(beganInAnotherWay(over.ways)),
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
  record(tx, entry, now);
}
