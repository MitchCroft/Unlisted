import type {
  Account,
  AccountAdded,
  AccountChanged,
  AccountId,
  AccountRepository,
  AccountRole,
  Clock,
  LocalLogin,
  NewAuditEntry,
  NewLocalAccount,
  WaysToSignIn,
} from '@unlisted/core';
import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { toRow } from '../audit/audit-row.js';
import * as schema from '../schema/sqlite.js';
import {
  addedAccount,
  addedLogin,
  isAdminWhoCanSignIn,
  isTheOnly,
  toAccount,
  toLogin,
} from './account-row.js';

const { account, auditEvent, localLogin, session } = schema;

export class SqliteAccountRepository implements AccountRepository {
  constructor(
    private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  async find(accountId: AccountId): Promise<Account | undefined> {
    const [row] = await this.db.select().from(account).where(eq(account.id, accountId));
    return row === undefined ? undefined : toAccount(row);
  }

  async findLogin(loginName: string): Promise<LocalLogin | undefined> {
    const [row] = await this.db
      .select()
      .from(localLogin)
      .where(eq(localLogin.loginName, loginName));
    return row && toLogin(row);
  }

  addLocal(added: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return this.alone((tx) => this.insert(tx, added, entry));
  }

  hasLocalAdmin(): Promise<boolean> {
    return answered(() => hasLocalAdmin(this.db));
  }

  addFirstAdmin(added: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return this.alone((tx) => (hasLocalAdmin(tx) ? 'has-admin' : this.insert(tx, added, entry)));
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    return this.alone((tx) => {
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.role === role) return 'unchanged';
      if (role !== 'admin' && isLastAdmin(tx, accountId, ways)) return 'last-admin';
      this.change(tx, accountId, { role }, entry);
      return 'changed';
    });
  }

  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged> {
    return this.alone((tx) => {
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'disabled') return 'unchanged';
      if (isLastAdmin(tx, accountId, ways)) return 'last-admin';
      this.change(tx, accountId, { status: 'disabled' }, entry);
      endSessions(tx, accountId);
      return 'changed';
    });
  }

  enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    return this.alone((tx) => {
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status !== 'disabled') return 'unchanged';
      this.change(tx, accountId, { status: 'active' }, entry);
      return 'changed';
    });
  }

  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean> {
    return this.alone((tx) => {
      const { changes } = tx
        .update(localLogin)
        .set({ passwordHash })
        .where(eq(localLogin.accountId, accountId))
        .run();
      if (changes === 0) return false;
      endSessions(tx, accountId);
      this.record(tx, entry);
      return true;
    });
  }

  private insert(tx: Transaction, added: NewLocalAccount, entry: NewAuditEntry): AccountAdded {
    const taken = tx
      .select({ accountId: localLogin.accountId })
      .from(localLogin)
      .where(eq(localLogin.loginName, added.loginName))
      .all();
    if (taken.length > 0) return 'login-name-taken';
    tx.insert(account).values(addedAccount(added, this.clock.now())).run();
    tx.insert(localLogin).values(addedLogin(added)).run();
    this.record(tx, entry);
    return 'added';
  }

  private change(
    tx: Transaction,
    accountId: AccountId,
    values: Partial<Pick<Account, 'role' | 'status'>>,
    entry: NewAuditEntry,
  ): void {
    tx.update(account)
      .set({ ...values, updatedAt: this.clock.now() })
      .where(eq(account.id, accountId))
      .run();
    this.record(tx, entry);
  }

  private record(tx: Transaction, entry: NewAuditEntry): void {
    tx.insert(auditEvent).values(toRow(entry, this.clock.now())).run();
  }

  /** While `work` goes on, no other process can write, so what it has read stays true. */
  private alone<Result>(work: (tx: Transaction) => Result): Promise<Result> {
    return answered(() => this.db.transaction(work, { behavior: 'immediate' }));
  }
}

type Database = BetterSQLite3Database<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** The driver answers at once. What it throws in here becomes a rejection, as in every other method. */
const answered = <Result>(work: () => Result): Promise<Result> =>
  new Promise((resolve) => {
    resolve(work());
  });

const stateOf = (
  tx: Transaction,
  accountId: AccountId,
): { readonly role: AccountRole; readonly status: string } | undefined =>
  tx
    .select({ role: account.role, status: account.status })
    .from(account)
    .where(eq(account.id, accountId))
    .get();

const adminsWhoCanSignIn = (
  db: Pick<Database, 'select'>,
  ways: WaysToSignIn,
): readonly { readonly id: string }[] =>
  db.select({ id: account.id }).from(account).where(isAdminWhoCanSignIn(ways)).all();

const hasLocalAdmin = (db: Pick<Database, 'select'>): boolean =>
  adminsWhoCanSignIn(db, { password: true, service: undefined }).length > 0;

const isLastAdmin = (tx: Transaction, accountId: AccountId, ways: WaysToSignIn): boolean =>
  isTheOnly(adminsWhoCanSignIn(tx, ways), accountId);

function endSessions(tx: Transaction, accountId: AccountId): void {
  tx.delete(session).where(eq(session.accountId, accountId)).run();
}
