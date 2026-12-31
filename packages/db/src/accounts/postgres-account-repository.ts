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
import { eq, sql } from 'drizzle-orm';
import { toRow } from '../audit/audit-row.js';
import type { PostgresDatabase } from '../postgres.js';
import * as schema from '../schema/postgres.js';
import {
  addedAccount,
  addedLogin,
  isAdminWhoCanSignIn,
  isTheOnly,
  toAccount,
  toLogin,
} from './account-row.js';

const { account, auditEvent, localLogin, session } = schema;

export class PostgresAccountRepository implements AccountRepository {
  constructor(
    private readonly db: PostgresDatabase,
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
    return this.inTurn((tx) => this.insert(tx, added, entry));
  }

  hasLocalAdmin(): Promise<boolean> {
    return hasLocalAdmin(this.db);
  }

  addFirstAdmin(added: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return this.inTurn(async (tx) =>
      (await hasLocalAdmin(tx)) ? 'has-admin' : this.insert(tx, added, entry),
    );
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    return this.inTurn(async (tx) => {
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.role === role) return 'unchanged';
      if (role !== 'admin' && (await isLastAdmin(tx, accountId, ways))) return 'last-admin';
      await this.change(tx, accountId, { role }, entry);
      return 'changed';
    });
  }

  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged> {
    return this.inTurn(async (tx) => {
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'disabled') return 'unchanged';
      if (await isLastAdmin(tx, accountId, ways)) return 'last-admin';
      await this.change(tx, accountId, { status: 'disabled' }, entry);
      await endSessions(tx, accountId);
      return 'changed';
    });
  }

  enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    return this.inTurn(async (tx) => {
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status !== 'disabled') return 'unchanged';
      await this.change(tx, accountId, { status: 'active' }, entry);
      return 'changed';
    });
  }

  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean> {
    return this.inTurn(async (tx) => {
      // The row of the account, not only the one of its login: a sign-in that is going on holds that one
      // until its session is there to be ended.
      await tx
        .select({ id: account.id })
        .from(account)
        .where(eq(account.id, accountId))
        .for('no key update');
      const changed = await tx
        .update(localLogin)
        .set({ passwordHash })
        .where(eq(localLogin.accountId, accountId))
        .returning({ accountId: localLogin.accountId });
      if (changed.length === 0) return false;
      await endSessions(tx, accountId);
      await this.record(tx, entry);
      return true;
    });
  }

  private async insert(
    tx: Transaction,
    added: NewLocalAccount,
    entry: NewAuditEntry,
  ): Promise<AccountAdded> {
    const taken = await tx
      .select({ accountId: localLogin.accountId })
      .from(localLogin)
      .where(eq(localLogin.loginName, added.loginName));
    if (taken.length > 0) return 'login-name-taken';
    await tx.insert(account).values(addedAccount(added, this.clock.now()));
    await tx.insert(localLogin).values(addedLogin(added));
    await this.record(tx, entry);
    return 'added';
  }

  private async change(
    tx: Transaction,
    accountId: AccountId,
    values: Partial<Pick<Account, 'role' | 'status'>>,
    entry: NewAuditEntry,
  ): Promise<void> {
    await tx
      .update(account)
      .set({ ...values, updatedAt: this.clock.now() })
      .where(eq(account.id, accountId));
    await this.record(tx, entry);
  }

  private async record(tx: Transaction, entry: NewAuditEntry): Promise<void> {
    await tx.insert(auditEvent).values(toRow(entry, this.clock.now()));
  }

  /**
   * Changes of accounts take turns, whichever process makes them. So two admins who take the right from
   * each other cannot both succeed, and only one of two first admins is added. Everybody else can go on
   * reading and signing in. Whatever else adds or changes accounts one day waits too.
   */
  private inTurn<Result>(work: (tx: Transaction) => Promise<Result>): Promise<Result> {
    return this.db.transaction(
      async (tx) => {
        await tx.execute(sql`lock table account in share row exclusive mode`);
        return work(tx);
      },
      // Each statement has to see what was committed while an earlier one waited.
      { isolationLevel: 'read committed' },
    );
  }
}

type Transaction = Parameters<Parameters<PostgresDatabase['transaction']>[0]>[0];

async function stateOf(
  tx: Transaction,
  accountId: AccountId,
): Promise<{ readonly role: AccountRole; readonly status: string } | undefined> {
  const [row] = await tx
    .select({ role: account.role, status: account.status })
    .from(account)
    .where(eq(account.id, accountId));
  return row;
}

const adminsWhoCanSignIn = (
  db: Pick<PostgresDatabase, 'select'>,
  ways: WaysToSignIn,
): Promise<readonly { readonly id: string }[]> =>
  Promise.resolve(db.select({ id: account.id }).from(account).where(isAdminWhoCanSignIn(ways)));

async function hasLocalAdmin(db: Pick<PostgresDatabase, 'select'>): Promise<boolean> {
  return (await adminsWhoCanSignIn(db, { password: true, service: undefined })).length > 0;
}

async function isLastAdmin(
  tx: Transaction,
  accountId: AccountId,
  ways: WaysToSignIn,
): Promise<boolean> {
  return isTheOnly(await adminsWhoCanSignIn(tx, ways), accountId);
}

async function endSessions(tx: Transaction, accountId: AccountId): Promise<void> {
  await tx.delete(session).where(eq(session.accountId, accountId));
}
