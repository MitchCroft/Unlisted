import { asAccountId } from '@unlisted/core';
import type { Account, LocalLogin, NewLocalAccount, WaysToSignIn } from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type AccountRow = typeof schema.account.$inferSelect;
type LoginRow = typeof schema.localLogin.$inferSelect;

/** Whatever else is stored as a role or a status, it gives nobody a right. */
export const toAccount = ({ id, displayName, email, role, status }: AccountRow): Account => ({
  id: asAccountId(id),
  displayName,
  email,
  role: role === 'admin' ? 'admin' : 'user',
  status: status === 'active' ? 'active' : 'disabled',
});

export const toLogin = ({ accountId, passwordHash }: LoginRow): LocalLogin => ({
  accountId: asAccountId(accountId),
  passwordHash,
});

export function addedAccount(account: NewLocalAccount, now: Date): AccountRow {
  const { id, displayName, email, role } = account;
  return { id, displayName, email, role, status: 'active', createdAt: now, updatedAt: now };
}

export const addedLogin = ({ id, loginName, passwordHash }: NewLocalAccount): LoginRow => ({
  accountId: id,
  loginName,
  passwordHash,
});

/** Which accounts are admins who can sign in, in one of these ways. */
export function isAdminWhoCanSignIn({ password, service }: WaysToSignIn): SQL {
  const ways = [
    // So that there is a condition also when nobody can sign in at all.
    sql`1 = 0`,
    ...(password
      ? [sql`exists (select 1 from local_login where local_login.account_id = account.id)`]
      : []),
    ...(service === undefined
      ? []
      : [
          sql`exists (select 1 from identity
            where identity.account_id = account.id and identity.issuer = ${service})`,
        ]),
  ];
  return sql`account.role = 'admin' and account.status = 'active' and (${sql.join(ways, sql` or `)})`;
}

/** Whether nobody could manage the app without this account. */
export const isTheOnly = (admins: readonly { readonly id: string }[], accountId: string): boolean =>
  admins.length === 1 && admins[0]?.id === accountId;
