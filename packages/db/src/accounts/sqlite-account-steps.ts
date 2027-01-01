import { asAccountId } from '@unlisted/core';
import type { AccountId, NewAuditEntry, WaysToSignIn } from '@unlisted/core';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { toRow } from '../audit/audit-row.js';
import * as schema from '../schema/sqlite.js';
import { isActiveAdmin, isAdminWhoCanSignIn } from './account-row.js';

/** What both account repositories do inside a step. */

const { account, auditEvent, session } = schema;

export type Database = BetterSQLite3Database<typeof schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The driver answers at once. What it throws in here becomes a rejection, as in every other method. */
export const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

/** While `work` goes on, no other process can write, so what it has read stays true. */
export const alone = <Result>(db: Database, work: (tx: Transaction) => Result): Promise<Result> =>
  answered(() => db.transaction(work, { behavior: 'immediate' }));

export const adminsWhoCanSignIn = (
  db: Pick<Database, 'select'>,
  ways: WaysToSignIn,
): readonly AccountId[] =>
  db
    .select({ id: account.id })
    .from(account)
    .where(isAdminWhoCanSignIn(ways))
    .all()
    .map(({ id }) => asAccountId(id));

export const hasAdmin = (db: Pick<Database, 'select'>): boolean =>
  db.select({ id: account.id }).from(account).where(isActiveAdmin).limit(1).all().length > 0;

/** Whether nobody could manage the app without this account. */
export function isLastAdmin(tx: Transaction, accountId: AccountId, ways: WaysToSignIn): boolean {
  const admins = adminsWhoCanSignIn(tx, ways);
  return admins.length === 1 && admins[0] === accountId;
}

export function endSessions(tx: Transaction, accountId: AccountId): void {
  tx.delete(session).where(eq(session.accountId, accountId)).run();
}

export function record(tx: Transaction, entry: NewAuditEntry, now: Date): void {
  tx.insert(auditEvent).values(toRow(entry, now)).run();
}
