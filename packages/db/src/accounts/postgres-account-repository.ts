import { hasNewAdmin } from '@unlisted/core';
import type {
  Account,
  AccountAdded,
  AccountChanged,
  AccountId,
  AccountRepository,
  AccountRole,
  AccountWithLogins,
  AdminsBefore,
  Clock,
  LocalLogin,
  Logger,
  NewAuditEntry,
  NewLocalAccount,
  PasswordChange,
  WaysToSignIn,
} from '@unlisted/core';
import { eq } from 'drizzle-orm';
import type { PostgresDatabase } from '../postgres.js';
import { account, identity, localLogin } from '../schema/postgres.js';
import { addSession } from '../sessions/postgres-session-steps.js';
import {
  addedAccount,
  addedLogin,
  isActiveWithoutWay,
  isOnlyOfOtherServices,
  isTaken,
  sayNotStarted,
  toAccount,
  toLogin,
  withLogins,
} from './account-row.js';
import {
  adminsWhoCanSignIn,
  endLinks,
  endSessions,
  endWaitingJobs,
  findProven,
  hold,
  inTurn,
  hasAdmin,
  isActiveAdminNow,
  isLastAdmin,
  isOfService,
  record,
  type Transaction,
} from './postgres-account-steps.js';

export class PostgresAccountRepository implements AccountRepository {
  constructor(
    private readonly db: PostgresDatabase,
    private readonly clock: Clock,
    private readonly logger?: Logger,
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

  async hasPassword(accountId: AccountId): Promise<boolean> {
    return (await this.db.$count(localLogin, eq(localLogin.accountId, accountId))) > 0;
  }

  all(): Promise<readonly AccountWithLogins[]> {
    return this.db.transaction(
      async (tx) =>
        withLogins(
          await tx.select().from(account),
          await tx.select({ accountId: localLogin.accountId }).from(localLogin),
          await tx
            .select({ accountId: identity.accountId, issuer: identity.issuer })
            .from(identity),
        ),
      // All three see the same moment.
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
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
    evenIfSecond = false,
  ): Promise<AccountAdded> {
    return inTurn(this.db, async (tx) => {
      if (await hasLocalAdmin(tx)) return 'has-admin';
      if (before !== undefined) {
        const now = await adminsWhoCanSignIn(tx, { password: false, service: before.service });
        if (hasNewAdmin(before, now)) return 'has-admin';
      }
      return this.insert(tx, added, entry, evenIfSecond);
    });
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
    deciding?: string,
  ): Promise<AccountChanged> {
    return inTurn(this.db, async (tx) => {
      if (!(await mayChange(tx, entry))) return 'not-allowed';
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (deciding !== undefined && (await isOfService(tx, accountId, deciding)))
        return 'service-decides';
      if (before.role === role) return 'unchanged';
      if (role !== 'admin' && (await isLastAdmin(tx, accountId, ways))) return 'last-admin';
      await this.change(tx, accountId, { role }, entry);
      await endLinks(tx, accountId, { role });
      return 'changed';
    });
  }

  async disable(
    accountId: AccountId,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    let jobs = 0;
    const result = await inTurn(this.db, async (tx): Promise<AccountChanged> => {
      if (!(await mayChange(tx, entry))) return 'not-allowed';
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'disabled') return 'unchanged';
      if (await isLastAdmin(tx, accountId, ways)) return 'last-admin';
      await this.change(tx, accountId, { status: 'disabled' }, entry);
      await endSessions(tx, accountId);
      jobs = await endWaitingJobs(tx, accountId, this.clock.now());
      await endLinks(tx, accountId, { isDisabled: true });
      return 'changed';
    });
    sayNotStarted(this.logger, jobs);
    return result;
  }

  async enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    let jobs = 0;
    const result = await inTurn(this.db, async (tx): Promise<AccountChanged> => {
      if (!(await mayChange(tx, entry))) return 'not-allowed';
      const before = await stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'active') return 'unchanged';
      await this.change(tx, accountId, { status: 'active' }, entry);
      // A request that was let in right before the account was switched off can have added one after that.
      jobs = await endWaitingJobs(tx, accountId, this.clock.now());
      return 'changed';
    });
    sayNotStarted(this.logger, jobs);
    return result;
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
      await endLinks(tx, accountId, { hasNewPassword: true });
      await record(tx, entry, this.clock.now());
      return true;
    });
  }

  changePassword({ proven, passwordHash, entry, session }: PasswordChange): Promise<boolean> {
    return inTurn(this.db, async (tx) => {
      const { accountId } = proven;
      // First, as in `setPassword`.
      await hold(tx, accountId);
      if ((await findProven(tx, proven)) === undefined) return false;
      const now = this.clock.now();
      await tx.update(localLogin).set({ passwordHash }).where(eq(localLogin.accountId, accountId));
      await endSessions(tx, accountId);
      await endLinks(tx, accountId, { hasNewPassword: true });
      await record(tx, entry, now);
      await addSession(tx, session, now);
      return true;
    });
  }

  private async insert(
    tx: Transaction,
    added: NewLocalAccount,
    entry: NewAuditEntry,
    evenIfSecond = false,
  ): Promise<AccountAdded> {
    const taken = await tx
      .select({ accountId: localLogin.accountId })
      .from(localLogin)
      .where(eq(localLogin.loginName, added.loginName));
    if (taken.length > 0) return 'login-name-taken';
    if (!evenIfSecond) {
      const all = await tx.select({ id: account.id, email: account.email }).from(account);
      if (isTaken(added.loginName, all, undefined)) return 'address-has-account';
    }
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

/** Whether whoever asked is an admin now. The app itself needs no right. */
const mayChange = async (tx: Transaction, { accountId }: NewAuditEntry): Promise<boolean> =>
  accountId === undefined || (await isActiveAdminNow(tx, accountId));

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
