import type { AccountId } from '@unlisted/core';
import { eq } from 'drizzle-orm';
import { endLinks as endPostgresLinks } from '../accounts/postgres-account-steps.js';
import { endLinks as endSqliteLinks } from '../accounts/sqlite-account-steps.js';
import * as postgres from '../schema/postgres.js';
import * as sqlite from '../schema/sqlite.js';
import type { LinkChanges } from './link-changes.js';

/**
 * What a link does in the tests, as long as the app has none that does something. It changes the name of an
 * account, and only then it finds out whether that works, so a test sees whether it was undone.
 */
export interface TestChange {
  readonly accountId: AccountId;
  readonly displayName: string;
  readonly then: 'works' | 'is refused' | 'fails';
}
export type TestRefusal = 'made-up-reason';

/** What follows after the change was made. */
export function outcomeOf({ then }: TestChange): TestRefusal | undefined {
  if (then === 'fails') throw new Error('The change failed');
  return then === 'is refused' ? 'made-up-reason' : undefined;
}

/** In the way in which each part of the app adds its own. */
export const TEST_CHANGES: LinkChanges<TestChange, TestRefusal> = {
  sqlite(tx, change, now) {
    const { accountId, displayName } = change;
    const { account } = sqlite;
    tx.update(account).set({ displayName, updatedAt: now }).where(eq(account.id, accountId)).run();
    endSqliteLinks(tx, accountId, {});
    return outcomeOf(change);
  },
  async postgres(tx, change, now) {
    const { accountId, displayName } = change;
    const { account } = postgres;
    await tx.update(account).set({ displayName, updatedAt: now }).where(eq(account.id, accountId));
    await endPostgresLinks(tx, accountId, {});
    return outcomeOf(change);
  },
};
