import {
  DatabaseError,
  LINK_RULES,
  UnreadableLinkError,
  asAccountId,
  asLinkId,
  isLinkPurpose,
  loginNameOf,
} from '@unlisted/core';
import type {
  Account,
  AccountId,
  AccountRole,
  DamagedLink,
  FoundLink,
  LinkList,
  LinkPurpose,
  NewLink,
  StoredLink,
} from '@unlisted/core';
import { sql, type SQL } from 'drizzle-orm';
import type * as schema from '../schema/sqlite.js';

/** The same in both databases; a test keeps their schemas in step. */
type LinkRow = typeof schema.accountLink.$inferSelect;

export const addedLink = (link: NewLink): LinkRow => ({
  id: link.id,
  tokenHash: link.tokenHash,
  purpose: link.purpose,
  accountId: link.accountId ?? null,
  email: link.email ?? null,
  sentByMail: link.isSentByMail,
  madeBy: link.madeBy ?? null,
  madeAt: link.madeAt,
  endsAt: link.endsAt,
});

const isTime = (value: Date): boolean => !Number.isNaN(value.getTime());
const isText = (value: unknown): value is string => typeof value === 'string';

/** What is stored has to be a link as this version makes them. With anything else, it does not work. */
export function toLink(row: LinkRow): StoredLink {
  const { id, purpose, accountId, email, sentByMail, madeBy, madeAt, endsAt } = row;
  const damaged = (column: string) => new UnreadableLinkError(`account_link.${column}`);
  if (!isText(id)) throw damaged('id');
  if (!isLinkPurpose(purpose)) throw damaged('purpose');
  if (!isTime(madeAt)) throw damaged('made_at');
  if (!isTime(endsAt)) throw damaged('ends_at');
  const isFor = LINK_RULES[purpose].for;
  if ((accountId !== null) !== (isFor !== 'address')) throw damaged('account_id');
  if (isText(email) !== (isFor !== 'account')) throw damaged('email');
  return {
    id: asLinkId(id),
    purpose,
    accountId: accountId === null ? undefined : asAccountId(accountId),
    email: email ?? undefined,
    isSentByMail: sentByMail,
    madeBy: madeBy === null ? undefined : asAccountId(madeBy),
    madeAt,
    endsAt,
  };
}

/** The purpose and the account as far as they can be read, for whoever deletes a damaged one. */
export const readableOf = ({
  purpose,
  accountId,
}: Pick<LinkRow, 'purpose' | 'accountId'>): {
  readonly purpose: LinkPurpose | undefined;
  readonly accountId: AccountId | undefined;
} => ({
  purpose: isLinkPurpose(purpose) ? purpose : undefined,
  accountId: isText(accountId) ? asAccountId(accountId) : undefined,
});

/** `accounts` are all those that the links name, and `withPassword` those of them that have one. */
export function toFound(
  link: StoredLink,
  accounts: readonly Account[],
  withPassword: readonly string[],
): FoundLink {
  const byId = (id: AccountId | undefined) => accounts.find((each) => each.id === id);
  const maker = byId(link.madeBy);
  return {
    link,
    account: byId(link.accountId),
    hasPassword: withPassword.some((id) => id === link.accountId),
    isMakerAdmin: maker?.role === 'admin' && maker.status === 'active',
  };
}

/** One that is damaged hides no other. `read` fails with a `DatabaseError` then. */
export function toList(
  found: readonly { readonly id: unknown; readonly read: () => FoundLink }[],
): LinkList {
  const links: FoundLink[] = [];
  const damaged: DamagedLink[] = [];
  for (const { id, read } of found) {
    try {
      links.push(read());
    } catch (error) {
      if (!(error instanceof DatabaseError) || error.place === undefined) throw error;
      damaged.push({ id: isText(id) ? asLinkId(id) : undefined, place: error.place });
    }
  }
  return { links, damaged };
}

/** What `endedByNew` and `readableOf` need, without the times, so that a damaged one cannot be in the way. */
export type PartOfLink = Pick<LinkRow, 'id' | 'purpose' | 'accountId' | 'email'>;

/** Which of these end because of the new one. They are all for the same purpose. */
export const endedByNew = (
  { accountId, email }: NewLink,
  others: readonly PartOfLink[],
): readonly string[] => {
  const loginName = loginNameOf(email ?? '');
  return others
    .filter((other) =>
      accountId === undefined
        ? other.accountId === null && isText(other.email) && loginNameOf(other.email) === loginName
        : other.accountId === accountId,
    )
    .map(({ id }) => id);
};

/** What happened to an account in this step. */
export interface ChangeOfAccount {
  /** The new one. */
  readonly role?: AccountRole | undefined;
  readonly email?: string | undefined;
  readonly isDisabled?: boolean;
  /** Also the first one. */
  readonly hasNewPassword?: boolean;
  /** With the sign-in service. */
  readonly isConnected?: boolean;
}

/**
 * Which links end with it, or undefined when none does. Whatever changes an account goes through `endLinks`
 * with this, in the same step, so each rule is here once:
 *
 * - Those for the account, when it is disabled, becomes an admin, or gets a new password or another address.
 * - Those that the account made as an admin, when it is disabled or is no admin any more. They do not come
 *   back with the right.
 * - The one for a move to another service, when the account is connected with one.
 */
export function endedBy(
  accountId: AccountId,
  { role, email, isDisabled = false, hasNewPassword = false, isConnected = false }: ChangeOfAccount,
): SQL | undefined {
  const own = sql`account_link.account_id = ${accountId}`;
  const ended: SQL[] = [];
  if (isDisabled || hasNewPassword || role === 'admin' || email !== undefined) ended.push(own);
  else if (isConnected) ended.push(sql`(${own} and account_link.purpose = 'other-service')`);
  if (isDisabled || role === 'user') ended.push(sql`account_link.made_by = ${accountId}`);
  return ended.length === 0 ? undefined : sql.join(ended, sql` or `);
}
