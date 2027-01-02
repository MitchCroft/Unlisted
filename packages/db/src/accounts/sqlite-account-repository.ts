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
import { account, identity, localLogin } from '../schema/sqlite.js';
import { addSession } from '../sessions/sqlite-session-steps.js';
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
  alone,
  answered,
  endLinks,
  endSessions,
  endWaitingJobs,
  findProven,
  hasAdmin,
  isActiveAdminNow,
  isLastAdmin,
  isOfService,
  record,
  type Database,
  type Transaction,
} from './sqlite-account-steps.js';

export class SqliteAccountRepository implements AccountRepository {
  constructor(
    private readonly db: Database,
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
    // Together, so that no change of another process comes in between.
    return answered(() =>
      this.db.transaction((tx) =>
        withLogins(
          tx.select().from(account).all(),
          tx.select({ accountId: localLogin.accountId }).from(localLogin).all(),
          tx
            .select({ accountId: identity.accountId, issuer: identity.issuer })
            .from(identity)
            .all(),
        ),
      ),
    );
  }

  addLocal(added: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return alone(this.db, (tx) => this.insert(tx, added, entry));
  }

  hasAdmin(): Promise<boolean> {
    return answered(() => hasAdmin(this.db));
  }

  hasLocalAdmin(): Promise<boolean> {
    return answered(() => hasLocalAdmin(this.db));
  }

  adminsFrom(service: string): Promise<readonly AccountId[]> {
    return answered(() => adminsWhoCanSignIn(this.db, { password: false, service }));
  }

  countWithoutWay(ways: WaysToSignIn): Promise<number> {
    return answered(
      () =>
        this.db.select({ id: account.id }).from(account).where(isActiveWithoutWay(ways)).all()
          .length,
    );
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
    return alone(this.db, (tx) => {
      if (hasLocalAdmin(tx)) return 'has-admin';
      if (before !== undefined) {
        const now = adminsWhoCanSignIn(tx, { password: false, service: before.service });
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
    return alone(this.db, (tx) => {
      if (!mayChange(tx, entry)) return 'not-allowed';
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (deciding !== undefined && isOfService(tx, accountId, deciding)) return 'service-decides';
      if (before.role === role) return 'unchanged';
      if (role !== 'admin' && isLastAdmin(tx, accountId, ways)) return 'last-admin';
      this.change(tx, accountId, { role }, entry);
      endLinks(tx, accountId, { role });
      return 'changed';
    });
  }

  async disable(
    accountId: AccountId,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    let jobs = 0;
    const result = await alone(this.db, (tx): AccountChanged => {
      if (!mayChange(tx, entry)) return 'not-allowed';
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'disabled') return 'unchanged';
      if (isLastAdmin(tx, accountId, ways)) return 'last-admin';
      this.change(tx, accountId, { status: 'disabled' }, entry);
      endSessions(tx, accountId);
      jobs = endWaitingJobs(tx, accountId, this.clock.now());
      endLinks(tx, accountId, { isDisabled: true });
      return 'changed';
    });
    sayNotStarted(this.logger, jobs);
    return result;
  }

  async enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    let jobs = 0;
    const result = await alone(this.db, (tx): AccountChanged => {
      if (!mayChange(tx, entry)) return 'not-allowed';
      const before = stateOf(tx, accountId);
      if (before === undefined) return 'no-such-account';
      if (before.status === 'active') return 'unchanged';
      this.change(tx, accountId, { status: 'active' }, entry);
      // A request that was let in right before the account was switched off can have added one after that.
      jobs = endWaitingJobs(tx, accountId, this.clock.now());
      return 'changed';
    });
    sayNotStarted(this.logger, jobs);
    return result;
  }

  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean> {
    return alone(this.db, (tx) => {
      const { changes } = tx
        .update(localLogin)
        .set({ passwordHash })
        .where(eq(localLogin.accountId, accountId))
        .run();
      if (changes === 0) return false;
      endSessions(tx, accountId);
      endLinks(tx, accountId, { hasNewPassword: true });
      record(tx, entry, this.clock.now());
      return true;
    });
  }

  changePassword({ proven, passwordHash, entry, session }: PasswordChange): Promise<boolean> {
    return alone(this.db, (tx) => {
      if (findProven(tx, proven) === undefined) return false;
      const { accountId } = proven;
      const now = this.clock.now();
      tx.update(localLogin).set({ passwordHash }).where(eq(localLogin.accountId, accountId)).run();
      endSessions(tx, accountId);
      endLinks(tx, accountId, { hasNewPassword: true });
      record(tx, entry, now);
      addSession(tx, session, now);
      return true;
    });
  }

  private insert(
    tx: Transaction,
    added: NewLocalAccount,
    entry: NewAuditEntry,
    evenIfSecond = false,
  ): AccountAdded {
    const taken = tx
      .select({ accountId: localLogin.accountId })
      .from(localLogin)
      .where(eq(localLogin.loginName, added.loginName))
      .all();
    if (taken.length > 0) return 'login-name-taken';
    if (!evenIfSecond) {
      const all = tx.select({ id: account.id, email: account.email }).from(account).all();
      if (isTaken(added.loginName, all, undefined)) return 'address-has-account';
    }
    tx.insert(account).values(addedAccount(added, this.clock.now())).run();
    tx.insert(localLogin).values(addedLogin(added)).run();
    record(tx, entry, this.clock.now());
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
    record(tx, entry, this.clock.now());
  }
}

/** Whether whoever asked is an admin now. The app itself needs no right. */
const mayChange = (tx: Transaction, { accountId }: NewAuditEntry): boolean =>
  accountId === undefined || isActiveAdminNow(tx, accountId);

const stateOf = (
  tx: Transaction,
  accountId: AccountId,
): { readonly role: AccountRole; readonly status: string } | undefined =>
  tx
    .select({ role: account.role, status: account.status })
    .from(account)
    .where(eq(account.id, accountId))
    .get();

const hasLocalAdmin = (db: Pick<Database, 'select'>): boolean =>
  adminsWhoCanSignIn(db, { password: true, service: undefined }).length > 0;
