import { MOST_SESSIONS } from '@unlisted/core';
import type { SessionToAdd } from '@unlisted/core';
import { and, desc, eq, gt, inArray, ne, not } from 'drizzle-orm';
import { record, type Transaction } from '../accounts/postgres-account-steps.js';
import { session } from '../schema/postgres.js';
import { beganInAnotherWay } from './session-row.js';

/**
 * Adds the session and ends those that it takes the place of (`SessionRepository.add`). Only for an account
 * that is active, and whose row this step holds: others that add sessions would each miss the new ones.
 */
export async function addSession(
  tx: Transaction,
  { session: added, entry, over }: SessionToAdd,
  now: Date,
): Promise<void> {
  const { tokenHash, accountId, method, replaces } = added;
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
        over?.ways && not(beganInAnotherWay(over.ways)),
      ),
    )
    // The hash only so that both databases choose the same one.
    .orderBy(desc(session.lastSeenAt), desc(session.startedAt), desc(session.tokenHash))
    .offset(MOST_SESSIONS - 1);
  if (surplus.length > 0) {
    const hashes = surplus.map((each) => each.tokenHash);
    await tx.delete(session).where(inArray(session.tokenHash, hashes));
  }
  await record(tx, entry, now);
}
