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
import { desc, eq, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import { isTaken, toAccount } from '../accounts/account-row.js';
import {
  alone,
  answered,
  isLoginTaken,
  record,
  type Database,
  type Transaction,
} from '../accounts/sqlite-account-steps.js';
import { account, accountLink, localLogin } from '../schema/sqlite.js';
import type { LinkChanges } from './link-changes.js';
import { addedLink, endedByNew, readableOf, toFound, toLink, toList } from './link-row.js';
import { Refused, unlessRefused } from './refused.js';

export class SqliteLinkRepository<Change, Refusal extends string> implements LinkRepository<
  Change,
  Refusal
> {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
    private readonly change: LinkChanges<Change, Refusal>['sqlite'],
  ) {}

  add<Reason>(
    link: NewLink,
    entry: NewAuditEntry,
    whyNot: (found: FoundForNewLink) => Reason | undefined,
  ): Promise<Reason | undefined> {
    return alone(this.db, (tx) => {
      const { accountId, email, purpose } = link;
      const all = allAccounts(tx);
      const { account: own, hasPassword, isMakerAdmin } = toFound(link, all, withPassword(tx));
      const loginName = loginNameOf(email ?? '');
      const isAddressTaken =
        loginName !== undefined &&
        (isTaken(loginName, all, accountId) || isLoginTaken(tx, loginName, accountId));
      const reason = whyNot({ account: own, hasPassword, isMakerAdmin, isAddressTaken });
      if (reason !== undefined) return reason;
      const others = tx
        .select(PART)
        .from(accountLink)
        .where(eq(accountLink.purpose, purpose))
        .all();
      const ended = endedByNew(link, others);
      if (ended.length > 0) tx.delete(accountLink).where(inArray(accountLink.id, ended)).run();
      tx.insert(accountLink).values(addedLink(link)).run();
      record(tx, entry, this.clock.now());
      return undefined;
    });
  }

  find(tokenHash: string): Promise<FoundLink | undefined> {
    return answered(() => findLink(this.db, tokenHash));
  }

  use(
    tokenHash: string,
    decide: (found: FoundLink) => LinkStep<Change> | undefined,
  ): Promise<LinkUsed<Refusal>> {
    return unlessRefused(() =>
      alone(this.db, (tx): LinkUsed<Refusal> => {
        const found = findLink(tx, tokenHash);
        const step = found && decide(found);
        if (step === undefined) return 'over';
        tx.delete(accountLink).where(eq(accountLink.tokenHash, tokenHash)).run();
        const now = this.clock.now();
        const refused = this.change(tx, step.change, now);
        if (refused !== undefined) throw new Refused(refused);
        record(tx, step.entry, now);
        return 'used';
      }),
    );
  }

  withdraw(
    id: LinkId,
    by: AccountId,
    entryOf: Parameters<LinkRepository<Change, Refusal>['withdraw']>[2],
  ): Promise<'withdrawn' | 'no-such-link' | 'not-allowed'> {
    return alone(this.db, (tx) => {
      const [admin] = accountsOf(tx, [by]);
      if (admin?.role !== 'admin' || admin.status !== 'active') return 'not-allowed';
      const row = tx.select(PART).from(accountLink).where(eq(accountLink.id, id)).get();
      if (row === undefined) return 'no-such-link';
      tx.delete(accountLink).where(eq(accountLink.id, id)).run();
      record(tx, entryOf(readableOf(row)), this.clock.now());
      return 'withdrawn';
    });
  }

  list(): Promise<LinkList> {
    // One step, so that no account changes between the two.
    return answered(() =>
      this.db.transaction((tx) => {
        const [accounts, have] = [allAccounts(tx), withPassword(tx)];
        const newest = [desc(accountLink.madeAt), desc(accountLink.id)];
        const all = tx
          .select({ id: accountLink.id, rowid })
          .from(accountLink)
          .orderBy(...newest)
          .all();
        // Each by itself, because reading a damaged time fails for all that are read with it.
        return toList(
          all.map(({ id, rowid: row }) => ({
            id,
            read: () => toFound(toLink(rowOf(tx, sql`rowid = ${row}`)), accounts, have),
          })),
        );
      }),
    );
  }

  async removeOver({ endedBefore, purposes }: LinksOver): Promise<number> {
    const { changes } = await this.db
      .delete(accountLink)
      .where(or(lte(accountLink.endsAt, endedBefore), inArray(accountLink.purpose, [...purposes])));
    return changes;
  }
}

type Reader = Pick<Transaction, 'select'>;

const { id, purpose, accountId, email } = accountLink;
const PART = { id, purpose, accountId, email };
const rowid = sql<number>`rowid`;

function rowOf(db: Reader, where: SQL): typeof accountLink.$inferSelect {
  const row = db.select().from(accountLink).where(where).get();
  if (row === undefined) throw new Error('A link went while the list was read');
  return row;
}

/** There are few accounts. */
const allAccounts = (db: Reader): readonly Account[] =>
  db.select().from(account).all().map(toAccount);

const accountsOf = (db: Reader, ids: readonly AccountId[]): readonly Account[] =>
  db
    .select()
    .from(account)
    .where(inArray(account.id, [...ids]))
    .all()
    .map(toAccount);

/** Those who have a password: of all, or only this one if it does. */
const withPassword = (db: Reader, only?: AccountId): readonly string[] =>
  db
    .select({ accountId: localLogin.accountId })
    .from(localLogin)
    .where(only && eq(localLogin.accountId, only))
    .all()
    .map(({ accountId }) => accountId);

function findLink(db: Reader, tokenHash: string): FoundLink | undefined {
  const row = db.select().from(accountLink).where(eq(accountLink.tokenHash, tokenHash)).get();
  if (row === undefined) return undefined;
  const link = toLink(row);
  const accounts = accountsOf(db, [link.accountId, link.madeBy].filter(isGiven));
  return toFound(link, accounts, withPassword(db, link.accountId));
}

const isGiven = (id: AccountId | undefined): id is AccountId => id !== undefined;
