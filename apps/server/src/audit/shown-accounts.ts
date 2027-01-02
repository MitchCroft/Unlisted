import {
  DatabaseError,
  UNREADABLE_VALUE,
  type AccountId,
  type Accounts,
  type Actor,
  type ReplySummary,
  type ShownAccount,
} from '@unlisted/core';

export const SOMEBODY: ShownAccount = { is: 'somebody' };

/** Something stored that is damaged, and not a database that does not answer. */
export const isDamage = (error: unknown): boolean =>
  error instanceof DatabaseError && 'code' in error && error.code === UNREADABLE_VALUE;

/** An account for a page. Only the owner of a person may get the names of those who help. */
export async function shownAccount(
  accounts: Pick<Accounts, 'find'>,
  actor: Actor,
  id: AccountId,
  mayHaveName: boolean,
): Promise<ShownAccount> {
  if (id === actor.accountId) return { is: 'you' };
  const found = await accounts.find(id);
  if (found === undefined) return { is: 'deleted' };
  // A sign-in service that says no name leaves the address in its place.
  const isName = mayHaveName && !found.displayName.includes('@');
  return isName ? { is: 'somebody', name: found.displayName } : SOMEBODY;
}

/** How a page calls whoever said what an answer means. */
export type WhoSaid = (account: AccountId | undefined) => ShownAccount;

/** For all who said something about one of these replies. One that is damaged has no name. */
export async function whoSaid(
  accounts: Pick<Accounts, 'find'>,
  actor: Actor,
  isOwner: boolean,
  replies: readonly Pick<ReplySummary, 'said'>[],
): Promise<WhoSaid> {
  const ids = replies.flatMap(({ said }) => (typeof said === 'object' ? (said.by ?? []) : []));
  const shown = new Map<AccountId, ShownAccount>();
  for (const id of new Set(ids)) {
    try {
      shown.set(id, await shownAccount(accounts, actor, id, isOwner));
    } catch (error) {
      if (!isDamage(error)) throw error;
    }
  }
  return (account) => (account === undefined ? undefined : shown.get(account)) ?? SOMEBODY;
}

/** At the start of a sentence, as in "Anna said: ...". */
export const nameIn = ({ is, name }: ShownAccount): string =>
  is === 'you' ? 'You' : (name ?? 'Somebody');
