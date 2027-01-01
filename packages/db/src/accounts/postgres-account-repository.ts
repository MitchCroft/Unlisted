import { hasNewAdmin } from '@unlisted/core';
import type {
  Account,
  AccountAdded,
  AccountChanged,
  AccountId,
  AccountRepository,
  AccountRole,
  AdminsBefore,
  Clock,
  LocalLogin,
  NewAuditEntry,
  NewLocalAccount,
  WaysToSignIn,
} from '@unlisted/core';
import { eq } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { account, localLogin } from '../schema/postgres.js';
import {
  addedAccount,
  addedLogin,
  isActiveWithoutWay,
  isOnlyOfOtherServices,
  toAccount,
  toLogin,
} from './account-row.js';
import {
  adminsWhoCanSignIn,
  endSessions,
  hold,
  inTurn,
  hasAdmin,
  isLastAdmin,
  record,
  type Transaction,
} from './postgres-account-steps.js';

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
    return inTurn(this.db, (tx) => this.insert(tx, added, entry));
  }

  hasAdmin(): Promise<boolean> {
    return hasAdmin(this.db);
  }

  hasLocalAdmin(): Promise<boolean> {
    return hasLocalAdmin(this.db);
  }

  adminsFrom(service: string): Promise<readonly AccountId[]> {
    return adminsWhoCanSignIn(this.db, { password: false, service });
  }

  async countWithoutWay(ways: WaysToSignIn): Promise<number> {
    const rows = await this.db
      .select({ id: account.id })
      .from(account)
      .where(isActiveWithoutWay(ways));
    return rows.length;
  }

  async countOfOtherServices(service: string): Promise<number> {
    return await this.db.$count(account, isOnlyOfOtherServices(service));
  }

  addFirstAdmin(
    added: NewLocalAccount,
    entry: NewAuditEntry,
    before?: AdminsBefore,
  ): Promise<AccountAdded> {
    return inTurn(this.db, async (tx) => {
      if (await hasLocalAdmin(tx)) return 'has-admin';
      if (before !== undefined) {
        const now = await adminsWhoCanSignIn(tx, { password: false, service: before.service });
        if (hasNewAdmin(before, now)) return 'has-admin';
      }
      return this.insert(tx, added, entry);
    });
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    return inTurn(this.db, async (tx) => {
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.role === role) return 'unchanged';
      if (role !== 'admin' && (await isLastAdmin(tx, accountId, ways))) return 'last-admin';
      await this.change(tx, accountId, { role }, entry);
      return 'changed';
    });
  }

  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged> {
    return inTurn(this.db, async (tx) => {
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
    return inTurn(this.db, async (tx) => {
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status !== 'disabled') return 'unchanged';
      await this.change(tx, accountId, { status: 'active' }, entry);
      return 'changed';
    });
  }

  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean> {
    return inTurn(this.db, async (tx) => {
      // First, not only before the sessions end: a sign-in compares the password while it holds the account.
      await hold(tx, accountId);
      const changed = await tx
        .update(localLogin)
        .set({ passwordHash })
        .where(eq(localLogin.accountId, accountId))
        .returning({ accountId: localLogin.accountId });
      if (changed.length === 0) return false;
      await endSessions(tx, accountId);
      await record(tx, entry, this.clock.now());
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
    await record(tx, entry, this.clock.now());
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
    await record(tx, entry, this.clock.now());
  }
}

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

async function hasLocalAdmin(db: Pick<PostgresDatabase, 'select'>): Promise<boolean> {
  return (await adminsWhoCanSignIn(db, { password: true, service: undefined })).length > 0;
}
