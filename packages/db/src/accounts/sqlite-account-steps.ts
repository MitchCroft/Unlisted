import { asAccountId } from '@unlisted/core';
import type {
  Account,
  AccountAdded,
  AccountId,
  NewAuditEntry,
  NewLocalAccount,
  ProvenAccount,
  WaysToSignIn,
} from '@unlisted/core';
import { and, eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { toRow } from '../audit/audit-row.js';
import { notAllowed, waitingFor } from '../jobs/job-row.js';
import { endedBy, type ChangeOfAccount } from '../links/link-row.js';
import * as schema from '../schema/sqlite.js';
import {
  addedAccount,
  addedLogin,
  isActiveAdmin,
  isAdminWhoCanSignIn,
  isTaken,
  toAccount,
} from './account-row.js';

/** What both account repositories do inside a step. */

const { account, accountLink, auditEvent, identity, job, localLogin, session } = schema;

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

export const isActiveAdminNow = (tx: Transaction, accountId: AccountId): boolean =>
  tx
    .select({ id: account.id })
    .from(account)
    .where(and(eq(account.id, accountId), isActiveAdmin))
    .all().length > 0;

/** Whether somebody signs in to this account through the service with this issuer. */
export const isOfService = (tx: Transaction, accountId: AccountId, issuer: string): boolean =>
  tx
    .select({ id: identity.id })
    .from(identity)
    .where(and(eq(identity.accountId, accountId), eq(identity.issuer, issuer)))
    .all().length > 0;

/** Whether nobody could manage the app without this account. */
export function isLastAdmin(tx: Transaction, accountId: AccountId, ways: WaysToSignIn): boolean {
  const admins = adminsWhoCanSignIn(tx, ways);
  return admins.length === 1 && admins[0] === accountId;
}

/** The account, if it is active and this is still its password. */
export function findProven(
  tx: Transaction,
  { accountId, passwordHash }: ProvenAccount,
): Account | undefined {
  const row = tx
    .select({ account })
    .from(account)
    .innerJoin(localLogin, eq(localLogin.accountId, account.id))
    .where(and(eq(account.id, accountId), eq(localLogin.passwordHash, passwordHash)))
    .get();
  const found = row && toAccount(row.account);
  return found?.status === 'active' ? found : undefined;
}

/** Whether another account than this one signs in with this address. */
export const isLoginTaken = (
  tx: Pick<Transaction, 'select'>,
  loginName: string,
  by: string | undefined,
): boolean =>
  tx
    .select({ accountId: localLogin.accountId })
    .from(localLogin)
    .where(eq(localLogin.loginName, loginName))
    .all()
    .some(({ accountId }) => accountId !== by);

/** Adds an account with a password, unless another one has its address. It writes nothing for the audit trail. */
export function addAccount(
  tx: Transaction,
  added: NewLocalAccount,
  now: Date,
  evenIfSecond = false,
): Exclude<AccountAdded, 'has-admin'> {
  if (isLoginTaken(tx, added.loginName, undefined)) return 'login-name-taken';
  if (!evenIfSecond) {
    const all = tx.select({ id: account.id, email: account.email }).from(account).all();
    if (isTaken(added.loginName, all, undefined)) return 'address-has-account';
  }
  tx.insert(account).values(addedAccount(added, now)).run();
  tx.insert(localLogin).values(addedLogin(added)).run();
  return 'added';
}

export function endSessions(tx: Transaction, accountId: AccountId): void {
  tx.delete(session).where(eq(session.accountId, accountId)).run();
}

/** Ends what this account asked for and what still waits. Gives how many jobs that were. */
export const endWaitingJobs = (tx: Transaction, accountId: AccountId, now: Date): number =>
  tx.update(job).set(notAllowed(now)).where(waitingFor(accountId, job)).run().changes;

/** Ends the links that do not count after this change. Call it in the step of every change of an account. */
export function endLinks(tx: Transaction, accountId: AccountId, change: ChangeOfAccount): void {
  const ended = endedBy(accountId, change);
  if (ended !== undefined) tx.delete(accountLink).where(ended).run();
}

/**
 * Replaces the password of an account that has one, and ends its sessions and its links. Gives whether there was
 * one. It writes nothing for the audit trail.
 */
export function setPassword(tx: Transaction, accountId: AccountId, passwordHash: string): boolean {
  const { changes } = tx
    .update(localLogin)
    .set({ passwordHash })
    .where(eq(localLogin.accountId, accountId))
    .run();
  if (changes === 0) return false;
  endSessions(tx, accountId);
  endLinks(tx, accountId, { hasNewPassword: true });
  return true;
}

export function record(tx: Transaction, entry: NewAuditEntry, now: Date): void {
  tx.insert(auditEvent).values(toRow(entry, now)).run();
}
