import { randomUUID } from 'node:crypto';
import { asAccountId, asAuditEntryId } from '@unlisted/core';
import type {
  AccountId,
  AccountRepository,
  AuditEntry,
  NewAuditEntry,
  NewLocalAccount,
  NewSession,
  SessionRepository,
} from '@unlisted/core';
import {
  FakeAccountData,
  FakeAccountRepository,
  FakeClock,
  FakeSessionRepository,
} from '@unlisted/testing';
import { entry as auditEntry, idOf } from '../audit/audit-repository-contract.js';
import { testDatabases } from '../requests/test-support.js';
import { createSessionRepository } from '../sessions/index.js';
import { START, seedAccounts, type openTestSqlite } from '../test-support.js';
import { createAccountRepository } from './index.js';

/** Helpers for the tests of accounts and of sessions. All data is synthetic. */

/** What the contract suites need from one implementation. It has no accounts. */
export interface AccountHarness {
  readonly accounts: AccountRepository;
  readonly sessions: SessionRepository;
  /** The one that both use. It begins at `START`. */
  readonly clock: FakeClock;
  /** What stands in the audit trail, the oldest first. */
  entries(): Promise<readonly Pick<AuditEntry, 'id' | 'accountId' | 'action' | 'details'>[]>;
  /** An active admin without a password, who signs in with the service of this issuer. */
  addServiceAdmin(accountId: AccountId, issuer: string): Promise<void>;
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
  return {
    id,
    displayName: `${name} Example`,
    email: `${name}@example.org`,
    role: 'user',
    loginName: `${name}@example.org`,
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

async function databaseHarness(open: typeof openTestSqlite): Promise<AccountHarness> {
  const database = await open();
  const { db, schema } = database;
  const clock = new FakeClock(START);
  return {
    accounts: createAccountRepository(database, clock),
    sessions: createSessionRepository(database, clock),
    clock,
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
      const id = randomUUID();
      const [account] = seedAccounts([accountId]);
      if (account === undefined) throw new Error('No account was made');
      await db.insert(schema.account).values({ ...account, role: 'admin' });
      await db.insert(schema.authProvider).values({
        id,
        kind: 'oidc',
        config: {},
        enabled: true,
        allowedEmailDomains: [],
        groupRules: {},
      });
      await db.insert(schema.identity).values({
        id,
        accountId,
        providerId: id,
        issuer,
        subject: id,
        emailAtLogin: 'any@example.org',
        emailVerified: true,
      });
    },
    close: () => database.close(),
  };
}

function fakeHarness(): AccountHarness {
  const clock = new FakeClock(START);
  const data = new FakeAccountData(clock);
  return {
    accounts: new FakeAccountRepository(data),
    sessions: new FakeSessionRepository(data),
    clock,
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
      data.accounts.set(accountId, { ...account, role: 'admin', status: 'active' });
      data.identities.push({ accountId, issuer });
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
