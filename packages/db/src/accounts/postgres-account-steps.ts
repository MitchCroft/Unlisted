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
import { and, eq, sql } from 'drizzle-orm';
import { toRow } from '../audit/audit-row.js';
import { notAllowed, waitingFor } from '../jobs/job-row.js';
import type { PostgresDatabase } from '../postgres.js';
import { endedBy, type ChangeOfAccount } from '../links/link-row.js';
import {
  account,
  accountLink,
  auditEvent,
  identity,
  job,
  localLogin,
  session,
} from '../schema/postgres.js';
import {
  addedAccount,
  addedLogin,
  isActiveAdmin,
  isAdminWhoCanSignIn,
  isTaken,
  toAccount,
} from './account-row.js';

/** What both account repositories do inside a step. */

export type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];

/**
 * Changes of accounts take turns, whichever process makes them. So two admins who take the right from each
 * other cannot both succeed, and only one of two first admins is added. Everybody else can go on reading
 * and signing in. Whatever else adds or changes accounts one day waits too.
 */
export function inTurn<Result>(
  db: PostgresDatabase,
  work: (tx: Transaction) => Promise<Result>,
): Promise<Result> {
  return db.transaction(
    async (tx) => {
      await tx.execute(sql`lock table account in share row exclusive mode`);
      return work(tx);
    },
    // Each statement has to see what was committed while an earlier one waited.
    { isolationLevel: 'read committed' },
  );
}

export async function adminsWhoCanSignIn(
  db: Pick<PostgresDatabase, 'select'>,
  ways: WaysToSignIn,
): Promise<readonly AccountId[]> {
  const rows = await db.select({ id: account.id }).from(account).where(isAdminWhoCanSignIn(ways));
  return rows.map(({ id }) => asAccountId(id));
}

export async function hasAdmin(db: Pick<PostgresDatabase, 'select'>): Promise<boolean> {
  const rows = await db.select({ id: account.id }).from(account).where(isActiveAdmin).limit(1);
  return rows.length > 0;
}

export const isActiveAdminNow = async (tx: Transaction, accountId: AccountId): Promise<boolean> =>
  (await tx.$count(account, and(eq(account.id, accountId), isActiveAdmin))) > 0;

/** Whether somebody signs in to this account through the service with this issuer. */
export const isOfService = async (
  tx: Transaction,
  accountId: AccountId,
  issuer: string,
): Promise<boolean> =>
  (await tx.$count(identity, and(eq(identity.accountId, accountId), eq(identity.issuer, issuer)))) >
  0;

/** Whether nobody could manage the app without this account. */
export async function isLastAdmin(
  tx: Transaction,
  accountId: AccountId,
  ways: WaysToSignIn,
): Promise<boolean> {
  const admins = await adminsWhoCanSignIn(tx, ways);
  return admins.length === 1 && admins[0] === accountId;
}

/** The account, if it is active and this is still its password. */
export async function findProven(
  tx: Transaction,
  { accountId, passwordHash }: ProvenAccount,
): Promise<Account | undefined> {
  const [row] = await tx
    .select({ account })
    .from(account)
    .innerJoin(localLogin, eq(localLogin.accountId, account.id))
    .where(and(eq(account.id, accountId), eq(localLogin.passwordHash, passwordHash)));
  const found = row && toAccount(row.account);
  return found?.status === 'active' ? found : undefined;
}

/** Whether another account than this one signs in with this address. */
export async function isLoginTaken(
  tx: Pick<Transaction, 'select'>,
  loginName: string,
  by: string | undefined,
): Promise<boolean> {
  const logins = await tx
    .select({ accountId: localLogin.accountId })
    .from(localLogin)
    .where(eq(localLogin.loginName, loginName));
  return logins.some(({ accountId }) => accountId !== by);
}

/** Adds an account with a password, unless another one has its address. It writes nothing for the audit trail. */
export async function addAccount(
  tx: Transaction,
  added: NewLocalAccount,
  now: Date,
  evenIfSecond = false,
): Promise<Exclude<AccountAdded, 'has-admin'>> {
  if (await isLoginTaken(tx, added.loginName, undefined)) return 'login-name-taken';
  if (!evenIfSecond) {
    const all = await tx.select({ id: account.id, email: account.email }).from(account);
    if (isTaken(added.loginName, all, undefined)) return 'address-has-account';
  }
  await tx.insert(account).values(addedAccount(added, now));
  await tx.insert(localLogin).values(addedLogin(added));
  return 'added';
}

/**
 * Holds the row of an account, as a sign-in does until its session is there. So whatever comes next waits
 * for a sign-in that is going on, and sees what it did.
 */
export async function hold(tx: Transaction, accountId: AccountId): Promise<void> {
  await tx
    .select({ id: account.id })
    .from(account)
    .where(eq(account.id, accountId))
    .for('no key update');
}

export async function endSessions(tx: Transaction, accountId: AccountId): Promise<void> {
  await hold(tx, accountId);
  await tx.delete(session).where(eq(session.accountId, accountId));
}

/**
 * Ends what this account asked for and what still waits. Gives how many jobs that were. One that another
 * process is taking up is waited for. It runs then, so it stays as it is.
 */
export async function endWaitingJobs(
  tx: Transaction,
  accountId: AccountId,
  now: Date,
): Promise<number> {
  const its = waitingFor(accountId, job);
  return (await tx.update(job).set(notAllowed(now)).where(its).returning({ id: job.id })).length;
}

/** Ends the links that do not count after this change. Call it in the step of every change of an account. */
export async function endLinks(
  tx: Transaction,
  accountId: AccountId,
  change: ChangeOfAccount,
): Promise<void> {
  const ended = endedBy(accountId, change);
  if (ended !== undefined) await tx.delete(accountLink).where(ended);
}

/**
 * Replaces the password of an account that has one, and ends its sessions and its links. Gives whether there was
 * one. It writes nothing for the audit trail.
 */
export async function setPassword(
  tx: Transaction,
  accountId: AccountId,
  passwordHash: string,
): Promise<boolean> {
  // First, not only before the sessions end: a sign-in compares the password while it holds the account.
  await hold(tx, accountId);
  const changed = await tx
    .update(localLogin)
    .set({ passwordHash })
    .where(eq(localLogin.accountId, accountId))
    .returning({ accountId: localLogin.accountId });
  if (changed.length === 0) return false;
  await endSessions(tx, accountId);
  await endLinks(tx, accountId, { hasNewPassword: true });
  return true;
}

export async function record(tx: Transaction, entry: NewAuditEntry, now: Date): Promise<void> {
  await tx.insert(auditEvent).values(toRow(entry, now));
}
