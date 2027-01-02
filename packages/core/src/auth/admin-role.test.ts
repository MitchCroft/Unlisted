import { inspect } from 'node:util';
import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Actor } from '../access/authorise.js';
import { asAccountId, type AccountId } from '../ids.js';
import type { AccountRole } from '../ports/access-repository.js';
import type { WaysToSignIn } from '../ports/account-repository.js';
import type { Accounts, ListedAccount } from './accounts.js';

/** All data is synthetic. */
const NOT_ALLOWED = { ok: false, reason: 'not-allowed' };
const LAST = { ok: false, reason: 'last-admin' };
const SERVICE_DECIDES = { ok: false, reason: 'service-decides' };
const BOTH: WaysToSignIn = { password: true, service: SERVICE };
const SERVICE_ONLY: WaysToSignIn = { password: false, service: SERVICE };

let app: SignInSetup;
beforeEach(() => {
  app = new SignInSetup();
});
const add = async (name: string, role: AccountRole = 'user'): Promise<Actor> => ({
  accountId: await app.addAccount(`${name}@example.org`, role),
  role,
});
/** An account without a password, from the service with this issuer. */
const addFromService = (name: string, role: AccountRole, issuer = SERVICE): Actor => {
  const id = asAccountId(app.ids.newId());
  const email = `${name}@example.org`;
  app.data.accounts.set(id, {
    ...{ id, displayName: name, email, addressKnownBy: 'service' },
    ...{ role, status: 'active' },
  });
  app.data.connect(id, { issuer, subject: name });
  return { accountId: id, role };
};
/** What is stored, as one text. */
const all = (): string => inspect(app.data, { depth: Infinity });

describe('[admin-role] who changes accounts', () => {
  it('is nobody who was an admin when they asked, and is none any more', async () => {
    const [ann, ben, cem] = [
      await add('ann', 'admin'),
      await add('ben', 'admin'),
      await add('cem'),
    ];
    const tryAll = async (by: Actor, whom: Actor): Promise<readonly unknown[]> => [
      await app.accounts.setRole(by, whom.accountId, 'admin'),
      await app.accounts.setRole(by, whom.accountId, 'user'),
      await app.accounts.disable(by, whom.accountId),
      await app.accounts.enable(by, whom.accountId),
    ];
    expect(await app.accounts.setRole(ann, ben.accountId, 'user')).toEqual({ ok: true });
    const before = all();
    // As their requests say it that were on their way: `ben` still has the role of an admin.
    for (const whom of [ann, ben, cem]) {
      expect(await tryAll(ben, whom)).toEqual([NOT_ALLOWED, NOT_ALLOWED, NOT_ALLOWED, NOT_ALLOWED]);
    }
    expect(all()).toBe(before);

    expect(await app.accounts.setRole(ann, cem.accountId, 'admin')).toEqual({ ok: true });
    expect(await app.accounts.disable(ann, cem.accountId)).toEqual({ ok: true });
    const disabled = all();
    expect(await tryAll({ ...cem, role: 'admin' }, ben)).toEqual(Array(4).fill(NOT_ALLOWED));
    expect(await tryAll({ accountId: asAccountId('gone'), role: 'admin' }, ben)).toEqual(
      Array(4).fill(NOT_ALLOWED),
    );
    expect(all()).toBe(disabled);
  });

  it('can be somebody who was made an admin, and it counts at once in their session', async () => {
    const [ann, ben] = [await add('ann', 'admin'), await add('ben')];
    const signedIn = await app.signIn('ben@example.org');
    if (!signedIn.ok) throw new Error('refused');
    const role = async () => (await app.sessions.find(signedIn.token))?.role;
    await app.accounts.setRole(ann, ben.accountId, 'admin');
    expect(await role()).toBe('admin');
    expect(await app.accounts.setRole({ ...ben, role: 'admin' }, ann.accountId, 'user')).toEqual({
      ok: true,
    });
    await app.accounts.setRole({ ...ben, role: 'admin' }, ann.accountId, 'admin');
    await app.accounts.setRole(ann, ben.accountId, 'user');
    expect(await role()).toBe('user');
  });
});

describe('[admin-role] the group of the sign-in service', () => {
  const groups = (ways = BOTH): Accounts => app.accountsWith(ways, SERVICE);

  it('decides about whoever is connected with the service, and nobody here does', async () => {
    const ann = await add('ann', 'admin');
    const [ben, cem] = [addFromService('ben', 'user'), addFromService('cem', 'admin')];
    app.data.connect(ann.accountId, { issuer: SERVICE, subject: 'ann' });
    const before = all();
    for (const { accountId } of [ann, ben, cem]) {
      for (const role of ['admin', 'user'] as const) {
        expect(await groups().setRole(ann, accountId, role)).toEqual(SERVICE_DECIDES);
      }
    }
    expect(all()).toBe(before);
  });

  it('decides about nobody else: not about a password, nor about another service', async () => {
    const [ann, ben] = [await add('ann', 'admin'), await add('ben')];
    const former = addFromService('former', 'user', 'https://former.example.org');
    for (const { accountId } of [ben, former]) {
      expect(await groups().setRole(ann, accountId, 'admin')).toEqual({ ok: true });
    }
  });

  it('decides about nobody when none is set', async () => {
    const [ann, ben] = [await add('ann', 'admin'), addFromService('ben', 'user')];
    expect(await app.accountsWith(BOTH, undefined).setRole(ann, ben.accountId, 'admin')).toEqual({
      ok: true,
    });
  });

  it('keeps nobody from disabling such an account and enabling it again', async () => {
    const [ann, ben] = [await add('ann', 'admin'), addFromService('ben', 'user')];
    expect(await groups().disable(ann, ben.accountId)).toEqual({ ok: true });
    expect(await groups().enable(ann, ben.accountId)).toEqual({ ok: true });
  });
});

describe('[admin-role] the list of all accounts', () => {
  const list = async (
    accounts = app.accounts,
    by: Actor = { ...app.admin },
  ): Promise<readonly ListedAccount[]> => {
    const listed = await accounts.list(by);
    if (!listed.ok) throw new Error(listed.reason);
    return listed.accounts;
  };
  const of = (listed: readonly ListedAccount[], id: AccountId): ListedAccount | undefined =>
    listed.find((each) => each.id === id);

  it('is for admins only', async () => {
    expect(await app.accounts.list(await add('ann'))).toEqual(NOT_ALLOWED);
  });

  it('says of each who it is, how they sign in, and who decides, and nothing else', async () => {
    const ann = await add('ann', 'admin');
    const ben = addFromService('ben', 'user');
    const former = addFromService('former', 'admin', 'https://former.example.org');
    app.data.connect(ann.accountId, { issuer: SERVICE, subject: 'ann' });
    await app.accounts.disable(ann, ben.accountId);
    const listed = await list(app.accountsWith(BOTH, SERVICE));
    expect(listed).toHaveLength(3);
    expect(of(listed, ann.accountId)).toEqual({
      ...{ id: ann.accountId, displayName: 'Ann Example', email: 'ann@example.org' },
      ...{ role: 'admin', status: 'active' },
      signsInWith: ['password', 'service'],
      ...{ canSignIn: true, isLastAdmin: true, serviceDecides: true },
    });
    expect(of(listed, ben.accountId)).toEqual({
      ...{ id: ben.accountId, displayName: 'ben', email: 'ben@example.org' },
      ...{ role: 'user', status: 'disabled' },
      signsInWith: ['service'],
      ...{ canSignIn: false, isLastAdmin: false, serviceDecides: true },
    });
    expect(of(listed, former.accountId)).toMatchObject({
      signsInWith: ['another-service'],
      ...{ canSignIn: false, isLastAdmin: false, serviceDecides: false },
    });
  });

  it('counts no password while passwords are off', async () => {
    const ann = await add('ann', 'admin');
    const ben = addFromService('ben', 'admin');
    const now = async (ways: WaysToSignIn, { accountId }: Actor) =>
      of(await list(app.accountsWith(ways, undefined)), accountId);
    expect(await now(BOTH, ann)).toMatchObject({ canSignIn: true, isLastAdmin: false });
    expect(await now(BOTH, ben)).toMatchObject({ canSignIn: true, isLastAdmin: false });
    expect(await now(SERVICE_ONLY, ann)).toMatchObject({
      ...{ signsInWith: ['password'], canSignIn: false, isLastAdmin: false },
    });
    expect(await now(SERVICE_ONLY, ben)).toMatchObject({ canSignIn: true, isLastAdmin: true });
  });

  it.each([
    ['passwords', { password: true, service: undefined }],
    ['both', BOTH],
    ['the service alone', SERVICE_ONLY],
  ] as const)('names as the last admin whom the server refuses too, with %s', async (_, ways) => {
    const accounts = app.accountsWith(ways, undefined);
    await add('ann', 'admin');
    await add('ben');
    addFromService('cem', 'admin');
    for (;;) {
      const admins = (await list(accounts)).filter(({ role }) => role === 'admin');
      for (const { id, isLastAdmin } of admins.filter((each) => each.isLastAdmin)) {
        expect(isLastAdmin).toBe(true);
        expect(await accounts.setRole(app.admin, id, 'user')).toEqual(LAST);
        expect(await accounts.disable(app.admin, id)).toEqual(LAST);
      }
      const next = admins.find(({ isLastAdmin }) => !isLastAdmin);
      if (next === undefined) {
        expect(admins).toHaveLength(1);
        return;
      }
      expect(await accounts.setRole(app.admin, next.id, 'user')).toEqual({ ok: true });
    }
  });
});
