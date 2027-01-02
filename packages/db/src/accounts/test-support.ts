import { randomUUID } from 'node:crypto';
import { ServiceAccounts, asAccountId, asAuditEntryId } from '@unlisted/core';
import type {
  AccountId,
  AccountRepository,
  AuditEntry,
  FirstPasswordToAdd,
  LinkChange,
  LinkRefusal,
  LinkRepository,
  NewAuditEntry,
  NewLocalAccount,
  NewSession,
  PasswordChange,
  ServiceAccountRepository,
  ServiceRules,
  SessionRepository,
  WaysToSignIn,
} from '@unlisted/core';
import {
  FakeAccountData,
  FakeAccountRepository,
  FakeClock,
  FakeLinkRepository,
  FakeServiceAccountRepository,
  FakeSessionRepository,
  FakeTimers,
  RecordingLogger,
  SERVICE,
  changeAccounts,
} from '@unlisted/testing';
import { entry as auditEntry, idOf } from '../audit/audit-repository-contract.js';
import { createLinkRepository, linkRepositoryWith } from '../links/index.js';
import {
  TEST_CHANGES,
  outcomeOf,
  type TestChange,
  type TestRefusal,
} from '../links/test-change.js';
import { testDatabases } from '../requests/test-support.js';
import { createSessionRepository } from '../sessions/index.js';
import { START, seedAccounts, type openTestSqlite } from '../test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';

/** Helpers for the tests of accounts and of sessions. All data is synthetic. */

/** What the contract suites need from one implementation. It has no accounts. */
export interface AccountHarness {
  readonly accounts: AccountRepository;
  readonly sessions: SessionRepository;
  readonly serviceAccounts: ServiceAccountRepository;
  /** With a change that only tests have. */
  readonly links: LinkRepository<TestChange, TestRefusal>;
  /** The same links, with what the app itself does with one. */
  readonly ownLinks: LinkRepository<LinkChange, LinkRefusal>;
  /** The one that all use. It begins at `START`. */
  readonly clock: FakeClock;
  /** What stands in the audit trail, the oldest first. */
  entries(): Promise<readonly Pick<AuditEntry, 'id' | 'accountId' | 'action' | 'details'>[]>;
  /** The app's own rules for those who come through `SERVICE`, on these accounts. */
  withRules(rules: Partial<ServiceRules>, ways: WaysToSignIn): ServiceAccounts;
  /** Lets an account that is there sign in through `SERVICE` too, as the person with this name there. */
  connect(accountId: AccountId, subject: string): Promise<void>;
  /** An active admin without a password, who signs in with the service of this issuer. */
  addServiceAdmin(accountId: AccountId, issuer: string): Promise<void>;
  /** An active account without a password and with this address, of the person with this name at `SERVICE`. */
  addServiceAccount(accountId: AccountId, subject: string, email: string): Promise<void>;
  close(): Promise<void>;
}

export const ann = asAccountId('9f3f0c5e-7a51-4a0f-8a37-0d6b1c2e3f40');
export const ben = asAccountId('0c6d3b1e-5f0a-4b7e-9d53-2f6a8f0e1c11');
export const cas = asAccountId('7a1f9c42-3e8d-4c06-8b9a-d5e4c3b2a190');
export const nobody = asAccountId('b1e0a4d2-6c5f-4e1b-9a37-c2d3e4f5a6b7');

export const PASSWORD_ONLY = { password: true, service: undefined } as const;

const NAMES = new Map([
  [ann, 'ann'],
  [ben, 'ben'],
  [cas, 'cas'],
]);

export function local(id: AccountId, more: Partial<NewLocalAccount> = {}): NewLocalAccount {
  const name = NAMES.get(id) ?? 'other';
  const { loginName = `${name}@example.org` } = more;
  return {
    id,
    displayName: `${name} Example`,
    // As the app stores it: whoever has a password signs in with the address of the account.
    email: loginName,
    addressKnownBy: 'admin',
    role: 'user',
    loginName,
    passwordHash: `hash-of-${name}`,
    ...more,
  };
}

/** One that the audit trail takes. Its id is `idOf` the name. Without a name, each has another id. */
export const entry = (
  name: string = randomUUID(),
  more: Parameters<typeof auditEntry>[1] = {},
): NewAuditEntry =>
  auditEntry(name, {
    personId: undefined,
    accountId: undefined,
    action: 'login',
    details: {},
    ...more,
  });
/** One that no audit trail takes. */
export const refusedEntry = (): NewAuditEntry => entry('refused', { action: 'Not a fixed word' });
export { idOf };

export const session = (tokenHash: string, accountId: AccountId): NewSession => ({
  tokenHash,
  accountId,
  method: 'local',
});

/** Ann replaces the password with this hash. The name is the new hash, and that of the new session. */
export const passwordChange = (oldHash: string, name: string): PasswordChange => ({
  proven: { accountId: ann, passwordHash: oldHash },
  passwordHash: name,
  entry: entry(undefined, { action: 'password-changed', details: { account: ann } }),
  session: { session: session(name, ann), entry: entry(), over: undefined },
});

/** Whoever has this name at `SERVICE` chooses it. `name` is the hash, and that of the new session. */
export const firstPassword = (
  accountId: AccountId,
  subject: string,
  name: string,
): FirstPasswordToAdd => ({
  accountId,
  person: { issuer: SERVICE, subject },
  passwordHash: name,
  entry: entry(undefined, { action: 'first-password-chosen', details: { account: accountId } }),
  session: { session: session(name, accountId), entry: entry(), over: undefined },
});

/** The app's own rules on any accounts, with ids as the app makes them. */
export const serviceAccountsOn = (
  repository: ServiceAccountRepository,
  rules: Partial<ServiceRules>,
  ways: WaysToSignIn,
): ServiceAccounts =>
  new ServiceAccounts({
    repository,
    ids: { newId: () => randomUUID() },
    failed: { add: () => undefined },
    logger: new RecordingLogger(),
    timers: new FakeTimers(),
    ways: { ...ways, service: SERVICE },
    rules: { automaticAccounts: true, ...rules },
  });

async function databaseHarness(open: typeof openTestSqlite): Promise<AccountHarness> {
  const database = await open();
  const { db, schema } = database;
  const clock = new FakeClock(START);
  const serviceAccounts = createServiceAccountRepository(database, clock);
  const connect = async (accountId: AccountId, subject: string, issuer: string): Promise<void> => {
    await db.insert(schema.identity).values({
      id: randomUUID(),
      accountId,
      issuer,
      subject,
      emailAtLogin: 'any@example.org',
      emailVerified: true,
    });
  };
  return {
    accounts: createAccountRepository(database, clock),
    sessions: createSessionRepository(database, clock),
    serviceAccounts,
    links: linkRepositoryWith(database, clock, TEST_CHANGES),
    ownLinks: createLinkRepository(database, clock),
    clock,
    withRules: (rules, ways) => serviceAccountsOn(serviceAccounts, rules, ways),
    connect: (accountId, subject) => connect(accountId, subject, SERVICE),
    async entries() {
      const { id, accountId, action, details } = schema.auditEvent;
      const rows = await db
        .select({ id, accountId, action, details })
        .from(schema.auditEvent)
        .orderBy(schema.auditEvent.occurredAt);
      return rows.map((row) => ({
        id: asAuditEntryId(row.id),
        accountId: row.accountId === null ? undefined : asAccountId(row.accountId),
        action: row.action,
        details: row.details,
      }));
    },
    async addServiceAdmin(accountId, issuer) {
      const [account] = seedAccounts([accountId]);
      if (account === undefined) throw new Error('No account was made');
      await db.insert(schema.account).values({ ...account, role: 'admin' });
      await connect(accountId, randomUUID(), issuer);
    },
    async addServiceAccount(accountId, subject, email) {
      const [account] = seedAccounts([accountId]);
      if (account === undefined) throw new Error('No account was made');
      await db.insert(schema.account).values({ ...account, email });
      await connect(accountId, subject, SERVICE);
    },
    close: () => database.close(),
  };
}

function fakeHarness(): AccountHarness {
  const clock = new FakeClock(START);
  const data = new FakeAccountData(clock);
  const serviceAccounts = new FakeServiceAccountRepository(data);
  return {
    accounts: new FakeAccountRepository(data),
    sessions: new FakeSessionRepository(data),
    serviceAccounts,
    links: new FakeLinkRepository<TestChange, TestRefusal>(data, (_, change) => {
      const refused = outcomeOf(change);
      const account = data.accounts.get(change.accountId);
      if (refused === undefined && account !== undefined) {
        data.accounts.set(account.id, { ...account, displayName: change.displayName });
      }
      return refused;
    }),
    ownLinks: new FakeLinkRepository<LinkChange, LinkRefusal>(data, changeAccounts),
    clock,
    withRules: (rules, ways) => serviceAccountsOn(serviceAccounts, rules, ways),
    connect: (accountId, subject) => {
      data.connect(accountId, { issuer: SERVICE, subject });
      return Promise.resolve();
    },
    entries: () =>
      Promise.resolve(
        data.entries.map(({ id, accountId, action, details }) => ({
          id,
          accountId,
          action,
          details,
        })),
      ),
    addServiceAdmin: (accountId, issuer) => {
      const [account] = seedAccounts([accountId]);
      if (account === undefined) throw new Error('No account was made');
      data.accounts.set(accountId, {
        ...{ ...account, role: 'admin', status: 'active' },
        addressKnownBy: 'nobody',
      });
      data.connect(accountId, { issuer });
      return Promise.resolve();
    },
    addServiceAccount: (accountId, subject, email) => {
      const [account] = seedAccounts([accountId]);
      if (account === undefined) throw new Error('No account was made');
      data.accounts.set(accountId, {
        ...{ ...account, email, role: 'user', status: 'active' },
        addressKnownBy: 'nobody',
      });
      data.connect(accountId, { issuer: SERVICE, subject });
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
  };
}

/** Every implementation. Call it at the top level of a file. */
export const accountHarnesses = (): readonly (readonly [
  string,
  () => Promise<AccountHarness>,
])[] => [
  ['fakes', () => Promise.resolve(fakeHarness())],
  ...testDatabases().map(([name, open]) => [name, () => databaseHarness(open)] as const),
];
