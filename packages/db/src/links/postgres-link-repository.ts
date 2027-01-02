import { loginNameOf } from '@unlisted/core';
import type {
  Account,
  AccountId,
  Clock,
  FoundForNewLink,
  FoundLink,
  LinkId,
  LinkList,
  LinkRepository,
  LinksOver,
  LinkStep,
  LinkUsed,
  NewAuditEntry,
  NewLink,
} from '@unlisted/core';
import { desc, eq, inArray, lte, or } from 'drizzle-orm';
import { isTaken, toAccount } from '../accounts/account-row.js';
import {
  inTurn,
  isLoginTaken,
  record,
  type Transaction,
} from '../accounts/postgres-account-steps.js';
import type { PostgresDatabase } from '../postgres.js';
import { account, accountLink, localLogin } from '../schema/postgres.js';
import type { LinkChanges } from './link-changes.js';
import { addedLink, endedByNew, readableOf, toFound, toLink, toList } from './link-row.js';
import { Refused, unlessRefused } from './refused.js';

export class PostgresLinkRepository<Change, Refusal extends string> implements LinkRepository<
  Change,
  Refusal
> {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
    private readonly change: LinkChanges<Change, Refusal>['postgres'],
  ) {}

  add<Reason>(
    link: NewLink,
    entry: NewAuditEntry,
    whyNot: (found: FoundForNewLink) => Reason | undefined,
  ): Promise<Reason | undefined> {
    return inTurn(this.db, async (tx) => {
      const { accountId, email, purpose } = link;
      const all = await allAccounts(tx);
      const have = await withPassword(tx);
      const { account: own, hasPassword, isMakerAdmin } = toFound(link, all, have);
      const loginName = loginNameOf(email ?? '');
      const isAddressTaken =
        loginName !== undefined &&
        (isTaken(loginName, all, accountId) || (await isLoginTaken(tx, loginName, accountId)));
      const reason = whyNot({ account: own, hasPassword, isMakerAdmin, isAddressTaken });
      if (reason !== undefined) return reason;
      const others = await tx
        .select(PART)
        .from(accountLink)
        .where(eq(accountLink.purpose, purpose));
      const ended = endedByNew(link, others);
      if (ended.length > 0) await tx.delete(accountLink).where(inArray(accountLink.id, ended));
      await tx.insert(accountLink).values(addedLink(link));
      await record(tx, entry, this.clock.now());
      return undefined;
    });
  }

  find(tokenHash: string): Promise<FoundLink | undefined> {
    return findLink(this.db, tokenHash);
  }

  use(
    tokenHash: string,
    decide: (found: FoundLink) => LinkStep<Change> | undefined,
  ): Promise<LinkUsed<Refusal>> {
    return unlessRefused(() =>
      inTurn(this.db, async (tx): Promise<LinkUsed<Refusal>> => {
        const found = await findLink(tx, tokenHash);
        const step = found && decide(found);
        if (step === undefined) return 'over';
        await tx.delete(accountLink).where(eq(accountLink.tokenHash, tokenHash));
        const now = this.clock.now();
        const refused = await this.change(tx, step.change, now);
        if (refused !== undefined) throw new Refused(refused);
        await record(tx, step.entry, now);
        return 'used';
      }),
    );
  }

  withdraw(
    id: LinkId,
    by: AccountId,
    entryOf: Parameters<LinkRepository<Change, Refusal>['withdraw']>[2],
  ): Promise<'withdrawn' | 'no-such-link' | 'not-allowed'> {
    return inTurn(this.db, async (tx) => {
      const [admin] = await accountsOf(tx, [by]);
      if (admin?.role !== 'admin' || admin.status !== 'active') return 'not-allowed';
      const [row] = await tx.select(PART).from(accountLink).where(eq(accountLink.id, id));
      if (row === undefined) return 'no-such-link';
      await tx.delete(accountLink).where(eq(accountLink.id, id));
      await record(tx, entryOf(readableOf(row)), this.clock.now());
      return 'withdrawn';
    });
  }

  list(): Promise<LinkList> {
    // One step, so that no account changes between the two.
    return this.db.transaction(
      async (tx) => {
        const newest = [desc(accountLink.madeAt), desc(accountLink.id)];
        const rows = await tx
          .select()
          .from(accountLink)
          .orderBy(...newest);
        const accounts = await allAccounts(tx);
        const have = await withPassword(tx);
        return toList(
          rows.map((row) => ({ id: row.id, read: () => toFound(toLink(row), accounts, have) })),
        );
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  async removeOver({ endedBefore, purposes }: LinksOver): Promise<number> {
    const removed = await this.db
      .delete(accountLink)
      .where(or(lte(accountLink.endsAt, endedBefore), inArray(accountLink.purpose, [...purposes])))
      .returning({ id: accountLink.id });
    return removed.length;
  }
}

type Reader = Pick<Transaction, 'select'>;

const { id, purpose, accountId, email } = accountLink;
const PART = { id, purpose, accountId, email };

/** There are few accounts. */
const allAccounts = async (db: Reader): Promise<readonly Account[]> =>
  (await db.select().from(account)).map(toAccount);

const accountsOf = async (db: Reader, ids: readonly AccountId[]): Promise<readonly Account[]> =>
  (
    await db
      .select()
      .from(account)
      .where(inArray(account.id, [...ids]))
  ).map(toAccount);

/** Those who have a password: of all, or only this one if it does. */
const withPassword = async (db: Reader, only?: AccountId): Promise<readonly string[]> =>
  (
    await db
      .select({ accountId: localLogin.accountId })
      .from(localLogin)
      .where(only && eq(localLogin.accountId, only))
  ).map(({ accountId }) => accountId);

async function findLink(db: Reader, tokenHash: string): Promise<FoundLink | undefined> {
  const [row] = await db.select().from(accountLink).where(eq(accountLink.tokenHash, tokenHash));
  if (row === undefined) return undefined;
  const link = toLink(row);
  const accounts = await accountsOf(db, [link.accountId, link.madeBy].filter(isGiven));
  return toFound(link, accounts, await withPassword(db, link.accountId));
}

const isGiven = (id: AccountId | undefined): id is AccountId => id !== undefined;
