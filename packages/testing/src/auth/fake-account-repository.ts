import { MOST_SESSIONS, checkAuditEntry } from '@unlisted/core';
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
  NewSession,
  SessionRepository,
  SessionsOver,
  StoredSession,
  WaysToSignIn,
} from '@unlisted/core';

type Session = Omit<StoredSession, 'role'>;

/**
 * What the two fakes below share, as the real ones share a database. They pass the same contract suites as
 * those (`packages/db/src/accounts` and `packages/db/src/sessions`).
 */
export class FakeAccountData {
  readonly accounts = new Map<AccountId, Account>();
  readonly logins = new Map<string, LocalLogin>();
  readonly sessions = new Map<string, Session>();
  /** Which service, by its issuer, each account signs in with. */
  readonly identities: { readonly accountId: AccountId; readonly issuer: string }[] = [];
  /** What was written into the audit trail. */
  readonly entries: NewAuditEntry[] = [];

  constructor(readonly clock: Clock) {}

  /** Refuses what the real audit trail refuses. Call it before anything is changed. */
  record(entry: NewAuditEntry): void {
    checkAuditEntry(entry);
    if (this.entries.some(({ id }) => id === entry.id)) throw new Error('This id is taken');
    this.entries.push(structuredClone(entry));
  }

  endSessions(accountId: AccountId): void {
    for (const [tokenHash, session] of this.sessions) {
      if (session.accountId === accountId) this.sessions.delete(tokenHash);
    }
  }
}

/** Runs the work later, and turns what it throws into a rejection, as a database does. */
const later = async <Result>(work: () => Result): Promise<Result> => {
  await Promise.resolve();
  return work();
};

export class FakeAccountRepository implements AccountRepository {
  constructor(private readonly data: FakeAccountData) {}

  find(accountId: AccountId): Promise<Account | undefined> {
    return later(() => this.data.accounts.get(accountId));
  }

  findLogin(loginName: string): Promise<LocalLogin | undefined> {
    return later(() => this.data.logins.get(loginName));
  }

  addLocal(account: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return later(() => this.insert(account, entry));
  }

  hasLocalAdmin(): Promise<boolean> {
    return later(() => this.adminsWho({ password: true, service: undefined }).length > 0);
  }

  addFirstAdmin(account: NewLocalAccount, entry: NewAuditEntry): Promise<AccountAdded> {
    return later(() =>
      this.adminsWho({ password: true, service: undefined }).length > 0
        ? 'has-admin'
        : this.insert(account, entry),
    );
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
  ): Promise<AccountChanged> {
    return later(() => {
      const account = this.data.accounts.get(accountId);
      if (account === undefined) return 'no-such-account';
      if (account.role === role) return 'unchanged';
      if (role !== 'admin' && this.isLast(accountId, ways)) return 'last-admin';
      this.data.record(entry);
      this.data.accounts.set(accountId, { ...account, role });
      return 'changed';
    });
  }

  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged> {
    return later(() => {
      const account = this.data.accounts.get(accountId);
      if (account === undefined) return 'no-such-account';
      if (account.status === 'disabled') return 'unchanged';
      if (this.isLast(accountId, ways)) return 'last-admin';
      this.data.record(entry);
      this.data.accounts.set(accountId, { ...account, status: 'disabled' });
      this.data.endSessions(accountId);
      return 'changed';
    });
  }

  enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    return later(() => {
      const account = this.data.accounts.get(accountId);
      if (account === undefined) return 'no-such-account';
      if (account.status === 'active') return 'unchanged';
      this.data.record(entry);
      this.data.accounts.set(accountId, { ...account, status: 'active' });
      return 'changed';
    });
  }

  setPassword(accountId: AccountId, passwordHash: string, entry: NewAuditEntry): Promise<boolean> {
    return later(() => {
      const { logins } = this.data;
      const [loginName] = [...logins].find(([, login]) => login.accountId === accountId) ?? [];
      if (loginName === undefined) return false;
      this.data.record(entry);
      logins.set(loginName, { accountId, passwordHash });
      this.data.endSessions(accountId);
      return true;
    });
  }

  private insert(added: NewLocalAccount, entry: NewAuditEntry): AccountAdded {
    const { loginName, passwordHash, ...account } = added;
    if (this.data.logins.has(loginName)) return 'login-name-taken';
    this.data.record(entry);
    this.data.accounts.set(account.id, { ...account, status: 'active' });
    this.data.logins.set(loginName, { accountId: account.id, passwordHash });
    return 'added';
  }

  private adminsWho({ password, service }: WaysToSignIn): readonly AccountId[] {
    const { accounts, identities, logins } = this.data;
    const canSignIn = (id: AccountId): boolean =>
      (password && [...logins.values()].some(({ accountId }) => accountId === id)) ||
      identities.some(({ accountId, issuer }) => accountId === id && issuer === service);
    return [...accounts.values()]
      .filter(({ id, role, status }) => role === 'admin' && status === 'active' && canSignIn(id))
      .map(({ id }) => id);
  }

  private isLast(accountId: AccountId, ways: WaysToSignIn): boolean {
    const admins = this.adminsWho(ways);
    return admins.length === 1 && admins[0] === accountId;
  }
}

const isOver = ({ startedAt, lastSeenAt }: Session, over: SessionsOver | undefined): boolean =>
  over !== undefined && (startedAt <= over.startedBefore || lastSeenAt <= over.seenBefore);

const lastUsedFirst = (a: Session, b: Session): number =>
  b.lastSeenAt.getTime() - a.lastSeenAt.getTime() ||
  b.startedAt.getTime() - a.startedAt.getTime() ||
  (a.tokenHash < b.tokenHash ? 1 : -1);

export class FakeSessionRepository implements SessionRepository {
  constructor(private readonly data: FakeAccountData) {}

  add(
    session: NewSession,
    entry: NewAuditEntry,
    passwordHash?: string,
    over?: SessionsOver,
  ): Promise<boolean> {
    return later(() => {
      const { accounts, clock, logins, sessions } = this.data;
      const { accountId, method, tokenHash, replaces } = session;
      if (accounts.get(accountId)?.status !== 'active') return false;
      const isCurrent = [...logins.values()].some(
        (login) => login.accountId === accountId && login.passwordHash === passwordHash,
      );
      if (passwordHash !== undefined && !isCurrent) return false;
      if (sessions.has(tokenHash)) throw new Error('This hash is taken');
      this.data.record(entry);
      if (sessions.get(replaces ?? '')?.accountId === accountId) sessions.delete(replaces ?? '');
      const surplus = [...sessions.values()]
        .filter((each) => each.accountId === accountId && !isOver(each, over))
        .sort(lastUsedFirst)
        .slice(MOST_SESSIONS - 1);
      for (const each of surplus) sessions.delete(each.tokenHash);
      const now = clock.now();
      sessions.set(tokenHash, { tokenHash, accountId, method, startedAt: now, lastSeenAt: now });
      return true;
    });
  }

  find(tokenHash: string): Promise<StoredSession | undefined> {
    return later(() => {
      const session = this.data.sessions.get(tokenHash);
      const account = session && this.data.accounts.get(session.accountId);
      if (session === undefined || account?.status !== 'active') return undefined;
      return { ...session, role: account.role };
    });
  }

  touch(tokenHash: string): Promise<void> {
    return later(() => {
      const session = this.data.sessions.get(tokenHash);
      const now = this.data.clock.now();
      if (session === undefined || session.lastSeenAt >= now) return;
      this.data.sessions.set(tokenHash, { ...session, lastSeenAt: now });
    });
  }

  remove(tokenHash: string): Promise<void> {
    return later(() => {
      this.data.sessions.delete(tokenHash);
    });
  }

  removeAll(accountId: AccountId): Promise<void> {
    return later(() => {
      this.data.endSessions(accountId);
    });
  }

  removeOlder(over: SessionsOver): Promise<number> {
    return later(() => {
      const { sessions } = this.data;
      const old = [...sessions.values()].filter((each) => isOver(each, over));
      for (const { tokenHash } of old) sessions.delete(tokenHash);
      return old.length;
    });
  }
}
