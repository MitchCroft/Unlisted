import { randomUUID } from 'node:crypto';
import { asAccountId, loginNameOf } from '@unlisted/core';
import type {
  AccountId,
  AccountRepository,
  LinkChange,
  LinkRefusal,
  LinkRepository,
  NewAuditEntry,
  ServiceAccountRepository,
} from '@unlisted/core';
import {
  FakeAccountData,
  FakeAccountRepository,
  FakeClock,
  FakeLinkRepository,
  FakeServiceAccountRepository,
  SERVICE,
  changeAccounts,
} from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAccountRepository, createServiceAccountRepository } from '../accounts/index.js';
import {
  PASSWORD_ONLY,
  ann,
  ben,
  entry,
  local,
  refusedEntry,
  serviceAccountsOn,
} from '../accounts/test-support.js';
import { testDatabases } from '../requests/test-support.js';
import { START } from '../test-support.js';
import { createLinkRepository } from './index.js';
import { BOTH, newLink } from './test-support.js';

/** What the app itself does with a link, in the fakes and in both databases. */
interface Harness {
  readonly accounts: AccountRepository;
  readonly serviceAccounts: ServiceAccountRepository;
  readonly links: LinkRepository<LinkChange, LinkRefusal>;
  readonly close: () => Promise<void>;
}

const harnesses: readonly (readonly [string, () => Promise<Harness>])[] = [
  [
    'fakes',
    () => {
      const data = new FakeAccountData(new FakeClock(START));
      return Promise.resolve({
        accounts: new FakeAccountRepository(data),
        serviceAccounts: new FakeServiceAccountRepository(data),
        links: new FakeLinkRepository<LinkChange, LinkRefusal>(data, changeAccounts),
        close: () => Promise.resolve(),
      });
    },
  ],
  ...testDatabases().map(
    ([name, open]) =>
      [
        name,
        async () => {
          const [database, clock] = [await open(), new FakeClock(START)];
          return {
            accounts: createAccountRepository(database, clock),
            serviceAccounts: createServiceAccountRepository(database, clock),
            links: createLinkRepository(database, clock),
            close: () => database.close(),
          };
        },
      ] as const,
  ),
];

const ADDRESS = 'Jörg@Example.org';
const nele = asAccountId('3c9e1f70-52ab-4c1d-8e66-7b0a9d8c5e21');

describe.each(harnesses)('[invitation] an account that a link adds: %s', (_name, create) => {
  let harness: Harness;
  beforeEach(async () => {
    harness = await create();
    await harness.accounts.addLocal(local(ann, { role: 'admin' }), entry());
    await harness.links.add(invitation('invited'), entry(), () => undefined);
  });
  afterEach(() => harness.close());

  const invitation = (tokenHash: string, email = ADDRESS) =>
    newLink(tokenHash, { purpose: 'invitation', accountId: undefined, email });
  const use = (accountId: AccountId = nele, written: NewAuditEntry = entry()) =>
    harness.links.use('invited', () => ({
      change: {
        kind: 'add-account',
        ...{ accountId, displayName: 'Nele Example', email: ADDRESS, addressKnownBy: 'admin' },
        ...{ loginName: loginNameOf(ADDRESS) ?? '', passwordHash: 'hash-of-nele' },
      },
      entry: written,
    }));
  const all = async () => {
    const accounts = await harness.accounts.all();
    return accounts.toSorted((a, b) => (a.account.id < b.account.id ? -1 : 1));
  };

  it('is there with its password, without any right, and the link is gone', async () => {
    expect(await use()).toBe('used');
    expect(await harness.accounts.find(nele)).toEqual({
      ...{ id: nele, displayName: 'Nele Example', email: ADDRESS, addressKnownBy: 'admin' },
      ...{ role: 'user', status: 'active' },
    });
    expect(await harness.accounts.findLogin('jörg@example.org')).toEqual({
      ...{ accountId: nele, passwordHash: 'hash-of-nele' },
    });
    expect(await harness.links.list()).toEqual({ links: [], damaged: [] });
    expect(await use()).toBe('over');
  });

  it('is one, when the link is used many times at the same moment', async () => {
    const ids = Array.from({ length: 6 }, () => asAccountId(randomUUID()));
    const answers = await Promise.all(ids.map((id) => use(id)));
    expect(answers.toSorted()).toEqual([...(Array(5).fill('over') as string[]), 'used']);
    expect((await all()).map(({ account }) => account.id)).toEqual(
      [ann, ids[answers.indexOf('used')]].toSorted(),
    );
  });

  it('is not there when the audit trail does not take the entry', async () => {
    const before = await all();
    await expect(use(nele, refusedEntry())).rejects.toThrow();
    expect(await all()).toEqual(before);
    expect((await harness.links.list()).links).toHaveLength(1);
    expect(await use()).toBe('used');
  });

  /** Each way in which somebody else can have the address by then, however it is written. */
  const taken: readonly (readonly [string, () => Promise<unknown>])[] = [
    [
      'an account with a password',
      () => harness.accounts.addLocal(local(ben, { loginName: 'jörg@example.org' }), entry()),
    ],
    [
      'an account that is disabled',
      async () => {
        await harness.accounts.addLocal(local(ben, { loginName: 'jörg@example.org' }), entry());
        return harness.accounts.disable(ben, PASSWORD_ONLY, entry());
      },
    ],
    [
      'an account from the sign-in service',
      () =>
        serviceAccountsOn(harness.serviceAccounts, {}, BOTH).accountFor({
          ...{ issuer: SERVICE, subject: 'joerg', displayName: 'Jörg', groups: undefined },
          ...{ email: 'JÖRG@example.org', emailVerified: true },
        }),
    ],
    [
      'an account that signs in with it, and has another address by now',
      () =>
        harness.accounts.addLocal(
          local(ben, { loginName: 'jörg@example.org', email: 'moved@example.org' }),
          entry(),
        ),
    ],
  ];

  it.each(taken)('is refused when its address belongs to %s', async (_who, happens) => {
    await happens();
    const before = await all();
    expect(before).toHaveLength(2);
    expect(await use()).toEqual({ refused: 'address-has-account' });
    expect(await all()).toEqual(before);
    expect((await harness.links.list()).links).toHaveLength(1);
  });

  it.each(taken)('gets no link when its address belongs to %s', async (_who, happens) => {
    const asked = async () => {
      let isTaken: boolean | undefined;
      await harness.links.add(invitation(randomUUID()), entry(), (found) => {
        isTaken = found.isAddressTaken;
        return 'only asked';
      });
      return isTaken;
    };
    expect(await asked()).toBe(false);
    await happens();
    expect(await asked()).toBe(true);
  });
});
