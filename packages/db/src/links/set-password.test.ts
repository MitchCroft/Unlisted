import type { AccountId, NewAuditEntry } from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PASSWORD_ONLY,
  accountHarnesses,
  ann,
  ben,
  cas,
  entry,
  local,
  refusedEntry,
  session,
  type AccountHarness,
} from '../accounts/test-support.js';
import { admin, hashIn, newLink, passwordLinksOn } from './test-support.js';

const NEW = 'a long new password';

describe.each(accountHarnesses())('[reset-link] a password that a link sets: %s', (_, create) => {
  let harness: AccountHarness;
  let its: ReturnType<typeof passwordLinksOn>;
  beforeEach(async () => {
    harness = await create();
    const { accounts } = harness;
    await accounts.addLocal(local(ann, { role: 'admin' }), entry());
    await accounts.addLocal(local(ben), entry());
    await accounts.addLocal(local(cas, { role: 'admin' }), entry());
    for (const [hash, id] of [
      ['ben-1', ben],
      ['ben-2', ben],
      ['cas-1', cas],
    ] as const) {
      await harness.sessions.add(session(hash, id), entry());
    }
    await harness.ownLinks.add(ofBen('address'), entry(), () => undefined);
    await harness.ownLinks.add(ofBen('other', { accountId: cas }), entry(), () => undefined);
    its = passwordLinksOn(harness.ownLinks, harness.clock);
  });
  afterEach(() => harness.close());

  const ofBen = (hash: string, more: Parameters<typeof newLink>[1] = {}) =>
    newLink(hash, { purpose: 'changed-address', email: 'new@example.org', ...more });
  const hashOf = async (name: string) =>
    (await harness.accounts.findLogin(`${name}@example.org`))?.passwordHash;
  const sessions = async () => {
    const found = ['ben-1', 'ben-2', 'cas-1'].map((hash) => harness.sessions.find(hash));
    return (await Promise.all(found)).map((each) => each !== undefined);
  };
  const linksOf = async (accountId: AccountId) =>
    (await harness.ownLinks.list()).links.filter(({ link }) => link.accountId === accountId).length;
  /** Everything that a link could change. */
  const everything = async () => ({
    accounts: (await harness.accounts.all()).toSorted((a, b) =>
      a.account.id < b.account.id ? -1 : 1,
    ),
    hashes: [await hashOf('ann'), await hashOf('ben'), await hashOf('cas')],
    sessions: await sessions(),
    links: [await linksOf(ben), await linksOf(cas)],
    entries: (await harness.entries()).length,
  });

  it('replaces the old one, ends the sessions and the links of this account, and changes nothing else', async () => {
    await harness.connect(ben, 'ben');
    const token = await its.make();
    const before = await everything();
    expect(before).toMatchObject({ sessions: [true, true, true], links: [2, 1] });
    expect(await its.use(token, NEW)).toBe('used');
    expect(await everything()).toEqual({
      ...before,
      hashes: ['hash-of-ann', hashIn(NEW), 'hash-of-cas'],
      ...{ sessions: [false, false, true], links: [0, 1], entries: before.entries + 1 },
    });
    expect((await harness.entries()).at(-1)).toMatchObject({
      ...{ accountId: undefined, action: 'link-used', details: { account: ben } },
    });
    expect(await its.use(token, 'another long password')).toBe('link-over');
    expect(await hashOf('ben')).toBe(hashIn(NEW));
  });

  it('is one, when the link is used many times at the same moment', async () => {
    const token = await its.make();
    const words = Array.from({ length: 6 }, (_, index) => `${NEW} ${String(index)}`);
    const answers = await Promise.all(words.map((word) => its.use(token, word)));
    expect(answers.toSorted()).toEqual([...(Array(5).fill('link-over') as string[]), 'used']);
    expect(await hashOf('ben')).toBe(hashIn(words[answers.indexOf('used')] ?? ''));
  });

  const useIt = (tokenHash: string, written: NewAuditEntry = entry()) =>
    harness.ownLinks.use(tokenHash, () => ({
      change: { kind: 'set-password', accountId: ben, passwordHash: 'made' },
      entry: written,
    }));

  it('is not there when the audit trail does not take the entry', async () => {
    await harness.ownLinks.add(newLink('link'), entry(), () => undefined);
    const before = await everything();
    await expect(useIt('link', refusedEntry())).rejects.toThrow();
    expect(await everything()).toEqual(before);
    expect(await useIt('link')).toBe('used');
  });

  it('is never the first one of an account that signs in only with the service', async () => {
    const dee = '4b8c2a6d-9e1f-4d53-a7c0-1f2e3d4c5b6a' as AccountId;
    await harness.addServiceAccount(dee, 'dee', 'dee@example.org');
    await expect(its.make(dee)).rejects.toThrow('no-password');
    const before = await everything();
    // The database refuses it too, whatever was asked before.
    await harness.ownLinks.add(newLink('link', { accountId: dee }), entry(), () => undefined);
    const refused = await harness.ownLinks.use('link', ({ hasPassword }) => ({
      change: { kind: 'set-password', accountId: dee, passwordHash: String(hasPassword) },
      entry: entry(),
    }));
    expect(refused).toEqual({ refused: 'no-password' });
    expect(await harness.accounts.hasPassword(dee)).toBe(false);
    expect({ ...(await everything()), entries: 0 }).toEqual({
      ...{ ...before, entries: 0 },
    });
  });

  const between: readonly (readonly [string, () => Promise<unknown>])[] = [
    [
      'the password was changed with the old one',
      () =>
        harness.accounts.changePassword({
          proven: { accountId: ben, passwordHash: 'hash-of-ben' },
          ...{ passwordHash: 'own', entry: entry() },
          session: { session: session('ben-3', ben), entry: entry(), over: undefined },
        }),
    ],
    ['somebody set it on the server', () => harness.accounts.setPassword(ben, 'own', entry())],
    ['the account was switched off', () => harness.accounts.disable(ben, PASSWORD_ONLY, entry())],
    [
      'the account was switched off and on again',
      async () => {
        await harness.accounts.disable(ben, PASSWORD_ONLY, entry());
        await harness.accounts.enable(ben, entry());
      },
    ],
    [
      'it got the admin right',
      () => harness.accounts.setRole(ben, 'admin', PASSWORD_ONLY, entry()),
    ],
    [
      'whoever made the link was switched off',
      () => harness.accounts.disable(ann, PASSWORD_ONLY, entry()),
    ],
    [
      'whoever made the link lost the admin right',
      () => harness.accounts.setRole(ann, 'user', PASSWORD_ONLY, entry()),
    ],
    ['a newer link was made', () => its.make()],
  ];

  it.each(between)('is none after %s', async (_what, happens) => {
    const token = await its.make();
    await happens();
    const before = await everything();
    expect(await its.use(token, NEW)).toBe('link-over');
    expect(await everything()).toEqual(before);
  });

  it('is there for an admin too, who keeps the right and can lose it in between', async () => {
    const first = await its.make(cas);
    await harness.accounts.setRole(cas, 'user', PASSWORD_ONLY, entry());
    // Nobody gets more by it than when the link was made.
    expect(await its.use(first, NEW)).toBe('used');
    expect(await harness.accounts.find(cas)).toMatchObject({ role: 'user', status: 'active' });
    await harness.accounts.setRole(cas, 'admin', PASSWORD_ONLY, entry());
    expect(await its.use(await its.make(cas, admin), `${NEW} 2`)).toBe('used');
    expect(await harness.accounts.find(cas)).toMatchObject({ role: 'admin', status: 'active' });
  });
});
