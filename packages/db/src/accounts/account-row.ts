import { asAccountId, loginNameOf } from '@unlisted/core';
import type {
  Account,
  AccountId,
  AccountWithLogins,
  AddressKnownBy,
  FirstPasswordAdded,
  LocalLogin,
  Logger,
  NewLocalAccount,
  NewServiceAccount,
  ServiceAddress,
  ServicePerson,
  ServiceSignInStep,
  WaysToSignIn,
} from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type AccountRow = typeof schema.account.$inferSelect;
type LoginRow = typeof schema.localLogin.$inferSelect;
type IdentityRow = typeof schema.identity.$inferSelect;

const KNOWN_BY: readonly string[] = [
  'link',
  'admin',
  'service',
  'operator',
] satisfies readonly AddressKnownBy[];

/** Whatever else is stored as a role, a status or who vouches for the address, it gives nobody a right. */
export const toAccount = ({
  id,
  displayName,
  email,
  role,
  status,
  ...more
}: AccountRow): Account => ({
  id: asAccountId(id),
  displayName,
  email,
  addressKnownBy: KNOWN_BY.includes(more.addressKnownBy)
    ? (more.addressKnownBy as AddressKnownBy)
    : 'nobody',
  role: role === 'admin' ? 'admin' : 'user',
  status: status === 'active' ? 'active' : 'disabled',
});

export const toLogin = ({ accountId, passwordHash }: LoginRow): LocalLogin => ({
  accountId: asAccountId(accountId),
  passwordHash,
});

/** From the accounts, the ids of those with a password, and who is connected with which service. */
export function withLogins(
  accounts: readonly AccountRow[],
  logins: readonly Pick<LoginRow, 'accountId'>[],
  identities: readonly Pick<IdentityRow, 'accountId' | 'issuer'>[],
): readonly AccountWithLogins[] {
  const withPassword = new Set(logins.map(({ accountId }) => accountId));
  return accounts.map((row) => ({
    account: toAccount(row),
    hasPassword: withPassword.has(row.id),
    services: identities
      .filter(({ accountId }) => accountId === row.id)
      .map(({ issuer }) => issuer),
  }));
}

export function addedAccount(account: Omit<Account, 'status'>, now: Date): AccountRow {
  const { id, displayName, email, addressKnownBy, role } = account;
  return {
    ...{ id, displayName, email, addressKnownBy, role, status: 'active' },
    ...{ createdAt: now, updatedAt: now },
  };
}

export const addedLogin = ({ id, loginName, passwordHash }: NewLocalAccount): LoginRow => ({
  accountId: id,
  loginName,
  passwordHash,
});

/** One of somebody from the service, who has no password. */
export const addedServiceAccount = (
  { id, displayName, role, address }: NewServiceAccount,
  now: Date,
): AccountRow =>
  addedAccount(
    {
      ...{ id, displayName, role, email: address.email },
      addressKnownBy: address.isVerified ? 'service' : 'nobody',
    },
    now,
  );

export const toAddress = ({ emailAtLogin, emailVerified }: IdentityRow): ServiceAddress => ({
  email: emailAtLogin,
  isVerified: emailVerified,
});

const addressValues = ({
  email,
  isVerified,
}: ServiceAddress): Pick<IdentityRow, 'emailAtLogin' | 'emailVerified'> => ({
  emailAtLogin: email,
  emailVerified: isVerified,
});

export const addedIdentity = (
  { id, identityId, address }: Pick<NewServiceAccount, 'id' | 'identityId' | 'address'>,
  { issuer, subject }: Pick<ServicePerson, 'issuer' | 'subject'>,
): IdentityRow => ({
  id: identityId,
  accountId: id,
  issuer,
  subject,
  ...addressValues(address),
});

/** The values that change, or undefined when none does, because a database takes no empty change. */
export function changedValues({
  role,
  email,
  addressKnownBy,
  address,
}: Pick<ServiceSignInStep<unknown>, 'role' | 'email' | 'addressKnownBy' | 'address'>): {
  readonly account: Partial<Pick<AccountRow, 'role' | 'email' | 'addressKnownBy'>> | undefined;
  readonly identity: Partial<IdentityRow> | undefined;
} {
  return {
    account:
      role === undefined && email === undefined && addressKnownBy === undefined
        ? undefined
        : {
            ...(role === undefined ? {} : { role }),
            ...(email === undefined ? {} : { email }),
            ...(addressKnownBy === undefined ? {} : { addressKnownBy }),
          },
    identity: address && addressValues(address),
  };
}

/**
 * Whether somebody else has this address. It compares in the app, because a database does not know the same
 * rules for capitals: SQLite knows only those of the letters a to z. There are few accounts.
 */
export const isTaken = (
  loginName: string,
  accounts: readonly Pick<AccountRow, 'id' | 'email'>[],
  by: string | undefined,
): boolean => accounts.some(({ id, email }) => id !== by && loginNameOf(email) === loginName);

/** An account that gets a password signs in with its own address. */
export function signsInWith({ email }: Account): string {
  const loginName = loginNameOf(email);
  // Whatever makes an account or changes its address has looked at it, so somebody else has written this.
  if (loginName === undefined)
    throw new Error('Nobody can sign in with the address of this account');
  return loginName;
}

/** With the logins that are in the way of a first password. */
export const whyNoFirstPassword = (
  accountId: AccountId,
  logins: readonly Pick<LoginRow, 'accountId'>[],
): FirstPasswordAdded =>
  logins.some((login) => login.accountId === accountId) ? 'has-password' : 'login-name-taken';

export const isActiveAdmin = sql`account.role = 'admin' and account.status = 'active'`;

/** Call it once the step is saved. People are told by the runner, as of every job that failed. */
export function sayNotStarted(logger: Logger | undefined, jobs: number): void {
  if (jobs === 0) return;
  logger?.warn('Jobs did not start: the account that asked for them was switched off', { jobs });
}

/** Which accounts are admins who can sign in, in one of these ways. */
export const isAdminWhoCanSignIn = (ways: WaysToSignIn): SQL =>
  sql`${isActiveAdmin} and ${canSignIn(ways)}`;

export const isActiveWithoutWay = (ways: WaysToSignIn): SQL =>
  sql`account.status = 'active' and not ${canSignIn(ways)}`;

export const isOnlyOfOtherServices = (service: string): SQL =>
  sql`account.status = 'active'
    and exists (select 1 from identity where identity.account_id = account.id)
    and not ${canSignIn({ password: false, service })}`;

function canSignIn({ password, service }: WaysToSignIn): SQL {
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
  return sql`(${sql.join(ways, sql` or `)})`;
}
