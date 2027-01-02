import { MOST_SESSIONS, checkAuditEntry, hasNewAdmin, loginNameOf } from '@unlisted/core';
import type {
  Account,
  AccountAdded,
  AccountChanged,
  AccountId,
  AccountRepository,
  AccountRole,
  AccountWithLogins,
  AdminsBefore,
  AnswerForSession,
  Clock,
  Connection,
  ConnectStep,
  Disconnect,
  Disconnected,
  FirstPasswordAdded,
  FirstPasswordToAdd,
  FoundForAnswer,
  FoundForConnection,
  FoundForService,
  LocalLogin,
  NewAuditEntry,
  NewLink,
  NewLocalAccount,
  NewSession,
  PasswordChange,
  ProvenAccount,
  ServiceAccountRepository,
  ServiceAddress,
  ServiceAnswerStep,
  ServicePerson,
  ServiceSignInStep,
  SessionQuestion,
  SessionRepository,
  SessionsOver,
  SessionToAdd,
  StoredSession,
  WaysToSignIn,
} from '@unlisted/core';

type Session = Omit<StoredSession, 'role'>;

/** With which person of a sign-in service somebody signs in. */
export interface FakeIdentity extends ServiceAddress {
  readonly accountId: AccountId;
  readonly issuer: string;
  readonly subject: string;
}

/** What a change of an account does to the links, as `ChangeOfAccount` in `packages/db` says. */
interface FakeChange {
  readonly role?: AccountRole | undefined;
  readonly email?: string | undefined;
  readonly isDisabled?: boolean;
  readonly hasNewPassword?: boolean;
  readonly isConnected?: boolean;
}

type NewFakeIdentity = Pick<FakeIdentity, 'issuer'> & Partial<Omit<FakeIdentity, 'accountId'>>;

/**
 * What the fakes below share, as the real ones share a database. They pass the same contract suites as
 * those (`packages/db/src/accounts` and `packages/db/src/sessions`).
 */
export class FakeAccountData {
  readonly accounts = new Map<AccountId, Account>();
  readonly logins = new Map<string, LocalLogin>();
  readonly sessions = new Map<string, Session>();
  readonly identities: FakeIdentity[] = [];
  /** Whom somebody has disconnected, and from which account. */
  readonly disconnected: Pick<FakeIdentity, 'accountId' | 'issuer' | 'subject'>[] = [];
  /** By the hash of their token. */
  readonly links = new Map<string, NewLink>();
  /** What was written into the audit trail. */
  readonly entries: NewAuditEntry[] = [];

  /** Somebody who may change accounts without having one here, so that nobody counts them as an admin. */
  adminFromOutside: AccountId | undefined;

  constructor(readonly clock: Clock) {}

  /** Refuses what the real audit trail refuses. Call it before anything is changed. */
  record(entry: NewAuditEntry): void {
    checkAuditEntry(entry);
    if (this.entries.some(({ id }) => id === entry.id)) throw new Error('This id is taken');
    this.entries.push(structuredClone(entry));
  }

  /** As if this account had been connected with somebody of the service. */
  connect(
    accountId: AccountId,
    { issuer, subject = 'any', email = 'any@example.org', isVerified = true }: NewFakeIdentity,
  ): void {
    this.identities.push({ accountId, issuer, subject, email, isVerified });
  }

  isFrom(id: AccountId, service: string | undefined): boolean {
    return this.identities.some(({ accountId, issuer }) => accountId === id && issuer === service);
  }

  hasPassword(id: AccountId): boolean {
    return [...this.logins.values()].some(({ accountId }) => accountId === id);
  }

  canSignIn(id: AccountId, { password, service }: WaysToSignIn): boolean {
    return (password && this.hasPassword(id)) || this.isFrom(id, service);
  }

  /** Why nobody can add this account with a password. */
  whyNotAdded(
    { loginName }: Pick<NewLocalAccount, 'loginName'>,
    evenIfSecond = false,
  ): 'login-name-taken' | 'address-has-account' | undefined {
    if (this.logins.has(loginName)) return 'login-name-taken';
    const isTaken = [...this.accounts.values()].some(
      ({ email }) => loginNameOf(email) === loginName,
    );
    return isTaken && !evenIfSecond ? 'address-has-account' : undefined;
  }

  /** Call it after `whyNotAdded`. */
  addAccount({ loginName, passwordHash, ...account }: NewLocalAccount): void {
    this.accounts.set(account.id, { ...account, status: 'active' });
    this.logins.set(loginName, { accountId: account.id, passwordHash });
  }

  /** The account, if it is active and this is its password. */
  proven({ accountId, passwordHash }: ProvenAccount): Account | undefined {
    const isProven = [...this.logins.values()].some(
      (login) => login.accountId === accountId && login.passwordHash === passwordHash,
    );
    const account = this.accounts.get(accountId);
    return isProven && account?.status === 'active' ? account : undefined;
  }

  /** Forgets whose this person was. */
  forget(issuer: string, subject: string): void {
    const index = this.disconnected.findIndex(
      (each) => each.issuer === issuer && each.subject === subject,
    );
    if (index >= 0) this.disconnected.splice(index, 1);
  }

  hasAdmin(): boolean {
    return [...this.accounts.values()].some(
      ({ role, status }) => role === 'admin' && status === 'active',
    );
  }

  /** Whether whoever asked is an admin now. The app itself needs no right. */
  mayChange({ accountId }: NewAuditEntry): boolean {
    if (accountId === undefined || accountId === this.adminFromOutside) return true;
    const account = this.accounts.get(accountId);
    return account?.role === 'admin' && account.status === 'active';
  }

  /** The active admins who can sign in in one of these ways. */
  adminsWho(ways: WaysToSignIn): readonly AccountId[] {
    return [...this.accounts.values()]
      .filter((each) => each.role === 'admin' && each.status === 'active')
      .map(({ id }) => id)
      .filter((id) => this.canSignIn(id, ways));
  }

  isOver(session: Session, over: SessionsOver | undefined): boolean {
    if (over === undefined) return false;
    const { startedAt, lastSeenAt } = session;
    return (
      startedAt <= over.startedBefore ||
      lastSeenAt <= over.seenBefore ||
      this.beganInAnotherWay(session, over.ways)
    );
  }

  beganInAnotherWay({ accountId, method }: Session, ways: WaysToSignIn | undefined): boolean {
    if (ways === undefined) return false;
    return method === 'local' ? !ways.password : !this.isFrom(accountId, ways.service);
  }

  isLastAdmin(accountId: AccountId, ways: WaysToSignIn): boolean {
    const admins = this.adminsWho(ways);
    return admins.length === 1 && admins[0] === accountId;
  }

  /** The account has to be active. Throws before anything is changed. */
  addSession({ session, entry, over }: SessionToAdd): void {
    const { clock, sessions } = this;
    const { accountId, method, tokenHash, replaces, refreshToken, answerAgeMs = 0 } = session;
    if (sessions.has(tokenHash)) throw new Error('This hash is taken');
    this.record(entry);
    if (sessions.get(replaces ?? '')?.accountId === accountId) sessions.delete(replaces ?? '');
    const surplus = [...sessions.values()]
      .filter((each) => each.accountId === accountId && !this.isOver(each, over))
      .sort(lastUsedFirst)
      .slice(MOST_SESSIONS - 1);
    for (const each of surplus) sessions.delete(each.tokenHash);
    const now = clock.now();
    sessions.set(tokenHash, {
      ...{ tokenHash, accountId, method, startedAt: now, lastSeenAt: now },
      ...(refreshToken === undefined ? {} : { refreshToken }),
      ...(method === 'service' ? { answeredAt: new Date(now.getTime() - answerAgeMs) } : {}),
    });
  }

  /** The session if this is its last question. */
  askedWith({ tokenHash, askedAt }: SessionQuestion): Session | undefined {
    const session = this.sessions.get(tokenHash);
    return session?.askedAt?.getTime() === askedAt.getTime() ? session : undefined;
  }

  /** Ends the links that do not count after this change. */
  endLinks(id: AccountId, { role, email, ...is }: FakeChange): void {
    const endsOwn =
      is.isDisabled === true ||
      is.hasNewPassword === true ||
      role === 'admin' ||
      email !== undefined;
    const endsMade = is.isDisabled === true || role === 'user';
    for (const [tokenHash, { accountId, madeBy, purpose }] of this.links) {
      const isOver =
        (accountId === id &&
          (endsOwn || (is.isConnected === true && purpose === 'other-service'))) ||
        (madeBy === id && endsMade);
      if (isOver) this.links.delete(tokenHash);
    }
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

  all(): Promise<readonly AccountWithLogins[]> {
    return later(() =>
      [...this.data.accounts.values()].map((account) => ({
        account,
        hasPassword: this.data.hasPassword(account.id),
        services: this.data.identities
          .filter(({ accountId }) => accountId === account.id)
          .map(({ issuer }) => issuer),
      })),
    );
  }

  hasAdmin(): Promise<boolean> {
    return later(() => this.data.hasAdmin());
  }

  hasLocalAdmin(): Promise<boolean> {
    return later(() => this.data.adminsWho({ password: true, service: undefined }).length > 0);
  }

  adminsFrom(service: string): Promise<readonly AccountId[]> {
    return later(() => this.data.adminsWho({ password: false, service }));
  }

  countWithoutWay(ways: WaysToSignIn): Promise<number> {
    return later(
      () =>
        [...this.data.accounts.values()].filter(
          ({ id, status }) => status === 'active' && !this.data.canSignIn(id, ways),
        ).length,
    );
  }

  countOfOtherServices(service: string): Promise<number> {
    return later(
      () =>
        [...this.data.accounts.values()].filter(
          ({ id, status }) =>
            status === 'active' &&
            !this.data.isFrom(id, service) &&
            this.data.identities.some(({ accountId }) => accountId === id),
        ).length,
    );
  }

  addFirstAdmin(
    account: NewLocalAccount,
    entry: NewAuditEntry,
    before?: AdminsBefore,
    evenIfSecond = false,
  ): Promise<AccountAdded> {
    return later(() => {
      const isThereOne =
        this.data.adminsWho({ password: true, service: undefined }).length > 0 ||
        (before !== undefined &&
          hasNewAdmin(before, this.data.adminsWho({ password: false, service: before.service })));
      return isThereOne ? 'has-admin' : this.insert(account, entry, evenIfSecond);
    });
  }

  setRole(
    accountId: AccountId,
    role: AccountRole,
    ways: WaysToSignIn,
    entry: NewAuditEntry,
    deciding?: string,
  ): Promise<AccountChanged> {
    return later(() => {
      if (!this.data.mayChange(entry)) return 'not-allowed';
      const account = this.data.accounts.get(accountId);
      if (account === undefined) return 'no-such-account';
      if (deciding !== undefined && this.data.isFrom(accountId, deciding)) return 'service-decides';
      if (account.role === role) return 'unchanged';
      if (role !== 'admin' && this.data.isLastAdmin(accountId, ways)) return 'last-admin';
      this.data.record(entry);
      this.data.accounts.set(accountId, { ...account, role });
      this.data.endLinks(accountId, { role });
      return 'changed';
    });
  }

  disable(accountId: AccountId, ways: WaysToSignIn, entry: NewAuditEntry): Promise<AccountChanged> {
    return later(() => {
      if (!this.data.mayChange(entry)) return 'not-allowed';
      const account = this.data.accounts.get(accountId);
      if (account === undefined) return 'no-such-account';
      if (account.status === 'disabled') return 'unchanged';
      if (this.data.isLastAdmin(accountId, ways)) return 'last-admin';
      this.data.record(entry);
      this.data.accounts.set(accountId, { ...account, status: 'disabled' });
      this.data.endLinks(accountId, { isDisabled: true });
      this.data.endSessions(accountId);
      return 'changed';
    });
  }

  enable(accountId: AccountId, entry: NewAuditEntry): Promise<AccountChanged> {
    return later(() => {
      if (!this.data.mayChange(entry)) return 'not-allowed';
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
      this.data.endLinks(accountId, { hasNewPassword: true });
      this.data.endSessions(accountId);
      return true;
    });
  }

  hasPassword(accountId: AccountId): Promise<boolean> {
    return later(() => this.data.hasPassword(accountId));
  }

  changePassword({ proven, passwordHash, entry, session }: PasswordChange): Promise<boolean> {
    return later(() => {
      const { logins } = this.data;
      const { accountId } = proven;
      const [loginName] = [...logins].find(([, login]) => login.accountId === accountId) ?? [];
      if (this.data.proven(proven) === undefined || loginName === undefined) return false;
      // Both are looked at before the first one is kept.
      checkAuditEntry(entry);
      checkAuditEntry(session.entry);
      this.data.record(entry);
      logins.set(loginName, { accountId, passwordHash });
      this.data.endLinks(accountId, { hasNewPassword: true });
      this.data.endSessions(accountId);
      this.data.addSession(session);
      return true;
    });
  }

  private insert(added: NewLocalAccount, entry: NewAuditEntry, evenIfSecond = false): AccountAdded {
    const taken = this.data.whyNotAdded(added, evenIfSecond);
    if (taken !== undefined) return taken;
    this.data.record(entry);
    this.data.addAccount(added);
    return 'added';
  }
}

export class FakeServiceAccountRepository implements ServiceAccountRepository {
  constructor(private readonly data: FakeAccountData) {}

  signIn<Answer>(
    { issuer, subject, loginName }: ServicePerson,
    ways: WaysToSignIn,
    decide: (found: FoundForService) => ServiceSignInStep<Answer>,
  ): Promise<Answer> {
    return later(() => {
      const { accounts, identities, disconnected } = this.data;
      const index = identities.findIndex(
        (each) => each.issuer === issuer && each.subject === subject,
      );
      const identity = identities[index];
      const account = identity && accounts.get(identity.accountId);
      const step = decide({
        known: account && {
          account,
          address: { email: identity.email, isVerified: identity.isVerified },
          hasPassword: this.data.hasPassword(account.id),
          isLastAdmin: this.data.isLastAdmin(account.id, ways),
        },
        hasAdmin: this.data.hasAdmin(),
        isAddressTaken: [...accounts.values()].some(
          (each) => each.id !== account?.id && loginNameOf(each.email) === loginName,
        ),
        disconnectedFrom: disconnected.find(
          (each) => each.issuer === issuer && each.subject === subject,
        )?.accountId,
      });
      const { answer, add, role, email, address, endsSessions, entries, session } = step;
      // All of them are looked at before the first one is kept.
      for (const entry of entries ?? []) checkAuditEntry(entry);
      if (session !== undefined) checkAuditEntry(session.entry);
      for (const entry of entries ?? []) this.data.record(entry);
      if (session !== undefined) this.data.addSession(session);
      if (add !== undefined) {
        const { id, displayName } = add;
        accounts.set(id, {
          ...{ id, displayName, role: add.role },
          ...{ email: add.address.email, status: 'active' },
          addressKnownBy: add.address.isVerified ? 'service' : 'nobody',
        });
        this.data.connect(id, { issuer, subject, ...add.address });
      }
      if (account === undefined) return answer;
      accounts.set(account.id, {
        ...account,
        role: role ?? account.role,
        email: email ?? account.email,
        addressKnownBy: step.addressKnownBy ?? account.addressKnownBy,
      });
      this.data.endLinks(account.id, { role, email });
      if (address !== undefined) {
        const { email: given, isVerified } = address;
        identities[index] = { accountId: account.id, issuer, subject, email: given, isVerified };
      }
      if (endsSessions === true) this.data.endSessions(account.id);
      return answer;
    });
  }

  takeAnswer<Answer>(
    answer: AnswerForSession,
    { issuer, subject }: Omit<ServicePerson, 'loginName'>,
    ways: WaysToSignIn,
    decide: (found: FoundForAnswer) => ServiceAnswerStep<Answer>,
  ): Promise<Answer | undefined> {
    return later(() => {
      const { accounts, clock, identities, logins, sessions } = this.data;
      const { accountId, askedAt, refreshToken, tokenHash } = answer;
      const session = this.data.askedWith(answer);
      if (session?.accountId !== accountId) return undefined;
      const identity = identities.find(
        (each) =>
          each.issuer === issuer && each.subject === subject && each.accountId === accountId,
      );
      const account = identity && accounts.get(accountId);
      const step = decide({
        known: account && {
          account,
          address: { email: identity.email, isVerified: identity.isVerified },
          hasPassword: [...logins.values()].some((each) => each.accountId === accountId),
          isLastAdmin: this.data.isLastAdmin(accountId, ways),
        },
        hasNewerAnswer: [...sessions.values()].some(
          (each) =>
            each.accountId === accountId &&
            each.method === 'service' &&
            each.tokenHash !== tokenHash &&
            (each.answeredAt ?? each.startedAt) >= askedAt,
        ),
      });
      for (const entry of step.entries ?? []) checkAuditEntry(entry);
      for (const entry of step.entries ?? []) this.data.record(entry);
      if (account !== undefined && step.role !== undefined) {
        accounts.set(accountId, { ...account, role: step.role });
        this.data.endLinks(accountId, { role: step.role });
      }
      sessions.set(tokenHash, {
        ...session,
        ...(refreshToken === undefined ? {} : { refreshToken }),
        ...(step.vouches ? { answeredAt: clock.now(), askedAt: undefined } : {}),
      });
      if (step.endsSessions === true) this.data.endSessions(accountId);
      return step.answer;
    });
  }

  connectionOf(accountId: AccountId, issuer: string): Promise<Connection> {
    return later(() => {
      const identity = this.data.identities.find(
        (each) => each.accountId === accountId && each.issuer === issuer,
      );
      return {
        connectedWith: identity && { email: identity.email, isVerified: identity.isVerified },
        hasPassword: this.data.hasPassword(accountId),
      };
    });
  }

  connect<Answer>(
    { issuer, subject }: Pick<ServicePerson, 'issuer' | 'subject'>,
    proven: ProvenAccount,
    ways: WaysToSignIn,
    decide: (found: FoundForConnection) => ConnectStep<Answer>,
  ): Promise<Answer | undefined> {
    return later(() => {
      const { accounts, identities } = this.data;
      const account = this.data.proven(proven);
      if (account === undefined) return undefined;
      const { id } = account;
      const ofService = identities.filter((each) => each.issuer === issuer);
      const holder = ofService.find((each) => each.subject === subject);
      const own = ofService.find(({ accountId }) => accountId === id);
      const { answer, connect, role, entries, session } = decide({
        account,
        connectedWith: own?.subject,
        isPersonTaken: holder !== undefined && holder.accountId !== id,
        isOnlyAdmin: this.data.adminsWho(ways).every((admin) => admin === id),
      });
      if (connect !== undefined && (own ?? holder) !== undefined) {
        throw new Error('One of the two is connected already');
      }
      for (const entry of entries ?? []) checkAuditEntry(entry);
      if (session !== undefined) checkAuditEntry(session.entry);
      for (const entry of entries ?? []) this.data.record(entry);
      if (session !== undefined) this.data.addSession(session);
      if (connect !== undefined) {
        this.data.connect(id, { issuer, subject, ...connect.address });
        this.data.forget(issuer, subject);
      }
      if (role !== undefined) accounts.set(id, { ...account, role });
      this.data.endLinks(id, { role, isConnected: connect !== undefined });
      return answer;
    });
  }

  disconnect({ issuer, proven, entry, session }: Disconnect): Promise<Disconnected> {
    return later(() => {
      const { identities, disconnected, sessions } = this.data;
      const account = this.data.proven(proven);
      if (account === undefined) return 'not-proven';
      const { id } = account;
      const index = identities.findIndex((each) => each.accountId === id && each.issuer === issuer);
      const identity = identities[index];
      if (identity === undefined) return 'not-connected';
      checkAuditEntry(entry);
      if (session !== undefined) checkAuditEntry(session.entry);
      this.data.record(entry);
      identities.splice(index, 1);
      disconnected.push({ accountId: id, issuer, subject: identity.subject });
      for (const [tokenHash, { accountId, method }] of sessions) {
        if (accountId === id && method === 'service') sessions.delete(tokenHash);
      }
      if (session !== undefined) this.data.addSession(session);
      return 'disconnected';
    });
  }

  accountOf({ issuer, subject }: FirstPasswordToAdd['person']): Promise<AccountId | undefined> {
    return later(
      () =>
        this.data.identities.find((each) => each.issuer === issuer && each.subject === subject)
          ?.accountId,
    );
  }

  addFirstPassword(first: FirstPasswordToAdd): Promise<FirstPasswordAdded> {
    return later(() => {
      const { accountId, person, passwordHash, entry, session } = first;
      const { accounts, identities, logins } = this.data;
      const account = accounts.get(accountId);
      const isTheirs = identities.some(
        (each) =>
          each.accountId === accountId &&
          each.issuer === person.issuer &&
          each.subject === person.subject,
      );
      if (!isTheirs || account?.status !== 'active') return 'not-theirs';
      if (this.data.hasPassword(accountId)) return 'has-password';
      const loginName = loginNameOf(account.email);
      if (loginName === undefined) throw new Error('Nobody can sign in with this address');
      if (logins.has(loginName)) return 'login-name-taken';
      // Both are looked at before the first one is kept.
      checkAuditEntry(entry);
      checkAuditEntry(session.entry);
      this.data.record(entry);
      logins.set(loginName, { accountId, passwordHash });
      this.data.endLinks(accountId, { hasNewPassword: true });
      this.data.endSessions(accountId);
      this.data.addSession(session);
      return 'added';
    });
  }
}

const sameTime = (a: Date | undefined, b: Date | undefined): boolean =>
  a?.getTime() === b?.getTime();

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
      const { accounts, logins } = this.data;
      const { accountId } = session;
      if (accounts.get(accountId)?.status !== 'active') return false;
      const isCurrent = [...logins.values()].some(
        (login) => login.accountId === accountId && login.passwordHash === passwordHash,
      );
      if (passwordHash !== undefined && !isCurrent) return false;
      this.data.addSession({ session, entry, over });
      return true;
    });
  }

  find(tokenHash: string, ways?: WaysToSignIn): Promise<StoredSession | undefined> {
    return later(() => {
      const session = this.data.sessions.get(tokenHash);
      const account = session && this.data.accounts.get(session.accountId);
      if (session === undefined || account?.status !== 'active') return undefined;
      if (this.data.beganInAnotherWay(session, ways)) return undefined;
      return { ...session, role: account.role };
    });
  }

  beginQuestion(session: StoredSession): Promise<SessionQuestion | undefined> {
    return later(() => {
      const { tokenHash } = session;
      const now = this.data.sessions.get(tokenHash);
      const isSame =
        now?.refreshToken !== undefined &&
        now.refreshToken === session.refreshToken &&
        sameTime(now.answeredAt, session.answeredAt) &&
        sameTime(now.askedAt, session.askedAt);
      if (!isSame) return undefined;
      const askedAt = this.data.clock.now();
      this.data.sessions.set(tokenHash, { ...now, askedAt });
      return { tokenHash, askedAt };
    });
  }

  keepRefreshToken(question: SessionQuestion, refreshToken: string): Promise<void> {
    return later(() => {
      const session = this.data.askedWith(question);
      if (session === undefined) return;
      this.data.sessions.set(question.tokenHash, { ...session, refreshToken });
    });
  }

  whichGoOn(tokenHashes: readonly string[], over: SessionsOver): Promise<ReadonlySet<string>> {
    return later(() => {
      const goesOn = (tokenHash: string): boolean => {
        const session = this.data.sessions.get(tokenHash);
        return session !== undefined && !this.data.isOver(session, over);
      };
      return new Set(tokenHashes.filter(goesOn));
    });
  }

  cameWithoutRefreshToken(): Promise<boolean> {
    return later(() => {
      const [last] = [...this.data.sessions.values()]
        .filter(({ method }) => method === 'service')
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
      return last !== undefined && last.refreshToken === undefined && last.answeredAt !== undefined;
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
      const old = [...sessions.values()].filter((each) => this.data.isOver(each, over));
      for (const { tokenHash } of old) sessions.delete(tokenHash);
      return old.length;
    });
  }
}
