import { inspect } from 'node:util';
import { beforeEach, describe, expect, it } from 'vitest';
import { AccessService, type Actor } from '../access/authorise.js';
import { Secret } from '../credentials/secret.js';
import { asAccountId, asPersonId, type AccountId } from '../ids.js';
import { FakeAccessRepository, SignInSetup } from '@unlisted/testing';
import type { NewLogin } from './new-login.js';

const { password: PASSWORD, admin: root } = new SignInSetup();

const typed = (more: Partial<NewLogin> = {}): NewLogin => ({
  displayName: 'Ann Example',
  email: 'Ann@Example.org',
  password: new Secret(PASSWORD),
  ...more,
});
const NOT_ALLOWED = { ok: false, reason: 'not-allowed' };

describe('[local-accounts] accounts', () => {
  let app: SignInSetup;
  beforeEach(() => {
    app = new SignInSetup();
  });
  const add = async (email: string, role: 'admin' | 'user' = 'user'): Promise<Actor> => ({
    accountId: await app.addAccount(email, role),
    role,
  });
  const lastEntry = () => app.data.entries.at(-1);

  it('are added by an admin, with a password that is stored only as a hash', async () => {
    const added = await app.accounts.add(root, typed(), 'user');
    if (!added.ok) throw new Error('refused');
    expect(await app.accountRepository.find(added.accountId)).toEqual({
      id: added.accountId,
      displayName: 'Ann Example',
      email: 'Ann@Example.org',
      role: 'user',
      status: 'active',
      addressKnownBy: 'admin',
    });
    expect(lastEntry()).toMatchObject({
      accountId: root.accountId,
      action: 'account-added',
      details: { account: added.accountId, role: 'user' },
    });
    expect((await app.signIn('ann@example.org')).ok).toBe(true);
    const kept = inspect([app.data, app.logger.entries], { depth: Infinity, showHidden: true });
    expect(kept).not.toContain('marker');
  });

  it('are changed only by an admin', async () => {
    const [ann, ben] = [await add('ann@example.org'), await add('ben@example.org')];
    const before = inspect(app.data, { depth: Infinity });
    app.hasher.work = 0;
    expect(await app.accounts.add(ann, typed({ email: 'c@example.org' }), 'admin')).toEqual(
      NOT_ALLOWED,
    );
    for (const target of [ann.accountId, ben.accountId]) {
      expect(await app.accounts.setRole(ann, target, 'admin')).toEqual(NOT_ALLOWED);
      expect(await app.accounts.disable(ann, target)).toEqual(NOT_ALLOWED);
      expect(await app.accounts.enable(ann, target)).toEqual(NOT_ALLOWED);
    }
    expect(inspect(app.data, { depth: Infinity })).toBe(before);
    expect(app.hasher.work).toBe(0);
  });

  it.each([
    [{ displayName: ' ' }, 'displayName', 'Name: Enter a name.'],
    [{ displayName: 'marker'.repeat(40) }, 'displayName', 'Name: This is too long. Shorten it.'],
    [
      { displayName: 'marker\u0000' },
      'displayName',
      'Name: Remove the line break, tab or other hidden character.',
    ],
    [
      { email: 'marker' },
      'email',
      'Email address: Enter one address and nothing else, such as name@example.org.',
    ],
    [
      { password: new Secret('marker 9012') },
      'password',
      'Password: Use at least 12 characters. A few words in a row are easy to remember.',
    ],
    [
      { password: new Secret('marker'.repeat(43)) },
      'password',
      'Password: Use no more than 256 characters.',
    ],
    [
      { password: new Secret('marker'.repeat(5_000_000)) },
      'password',
      'Password: Use no more than 256 characters.',
    ],
  ])(
    'are refused with a sentence for each field, without its value (%#)',
    async (wrong, field, message) => {
      const answer = { ok: false, reason: 'invalid', problems: [{ field, message }] };
      expect(await app.accounts.add(root, typed(wrong), 'user')).toEqual(answer);
      expect(app.data.accounts.size).toBe(0);
      expect(app.hasher.work).toBe(0);
    },
  );

  it('are told all that is wrong at once', async () => {
    const wrong = { displayName: '', email: '', password: new Secret('short') };
    expect(await app.accounts.add(root, wrong, 'user')).toMatchObject({
      problems: [{ field: 'displayName' }, { field: 'email' }, { field: 'password' }],
    });
  });

  it('can have a password of 12 or of 256 characters, also with letters that take more room', async () => {
    const passwords = [
      'twelve chars',
      'x'.repeat(256),
      '\u{1F600}'.repeat(12),
      '\u{1F600}'.repeat(256),
    ];
    for (const [index, password] of passwords.entries()) {
      const email = `${String(index)}@example.org`;
      const added = await app.accounts.add(
        root,
        typed({ email, password: new Secret(password) }),
        'user',
      );
      expect(added.ok).toBe(true);
      expect((await app.signIn(email, password)).ok).toBe(true);
    }
    const eleven = typed({ password: new Secret('\u{1F600}'.repeat(11)) });
    expect((await app.accounts.add(root, eleven, 'user')).ok).toBe(false);
  });

  it('cannot have the address of another one, however it is written', async () => {
    await add('ann@example.org');
    expect(await app.accounts.add(root, typed({ email: ' ANN@example.org' }), 'user')).toEqual({
      ok: false,
      reason: 'invalid',
      problems: [
        { field: 'email', message: 'Email address: Somebody signs in with this address already.' },
      ],
    });
    expect(app.data.accounts.size).toBe(1);
  });

  it('cannot have the address of an account from the sign-in service, however it is written', async () => {
    const { person } = app.service;
    await app.serviceAccountsWith().accountFor({ ...person, email: 'Ann@Example.org' });
    const email = ' ANN@example.org';
    const message =
      'Email address: An account from the sign-in service has this address already. Whoever it belongs to signs in there.';
    expect(await app.accounts.add(root, typed({ email }), 'user')).toEqual({
      ok: false,
      reason: 'invalid',
      problems: [{ field: 'email', message }],
    });
    expect(app.data.accounts.size).toBe(1);
  });

  describe('the first admin', () => {
    it('[first-start] is told that it will be a second account, and can be one', async () => {
      const { person } = app.service;
      await app.serviceAccountsWith().accountFor({ ...person, email: 'ann@example.org' });
      expect(await app.accounts.addFirstAdmin(typed())).toEqual({
        ok: false,
        reason: 'will-be-second-account',
      });
      expect(app.data.accounts.size).toBe(1);
      expect((await app.accounts.addFirstAdmin(typed(), undefined, true)).ok).toBe(true);
      expect((await app.signIn('ann@example.org')).ok).toBe(true);
      expect(app.data.accounts.size).toBe(2);
    });

    it('can be added once, and nobody did it', async () => {
      expect(await app.accounts.needsFirstAdmin()).toBe(true);
      const added = await app.accounts.addFirstAdmin(typed());
      expect(added.ok).toBe(true);
      expect(lastEntry()).toMatchObject({
        accountId: undefined,
        action: 'account-added',
        details: { role: 'admin' },
      });
      expect(await app.accounts.needsFirstAdmin()).toBe(false);
      expect(await app.accounts.addFirstAdmin(typed({ email: 'ben@example.org' }))).toEqual({
        ok: false,
        reason: 'has-admin',
      });
      expect(app.data.accounts.size).toBe(1);
    });

    it('is still missing when there are only others, or an admin who cannot sign in here', async () => {
      await add('ann@example.org');
      const service = asAccountId('service');
      app.data.accounts.set(service, {
        id: service,
        displayName: 'Ben Example',
        email: 'ben@example.org',
        addressKnownBy: 'service',
        role: 'admin',
        status: 'active',
      });
      expect(await app.accounts.needsFirstAdmin()).toBe(true);
      expect((await app.accounts.addFirstAdmin(typed({ email: 'c@example.org' }))).ok).toBe(true);
    });
  });

  describe('the last admin', () => {
    const LAST = { ok: false, reason: 'last-admin' };

    it('cannot be disabled or lose the right, not even by themselves', async () => {
      const ann = await add('ann@example.org', 'admin');
      await add('ben@example.org');
      const gone = await add('gone@example.org', 'admin');
      expect(await app.accounts.disable(ann, gone.accountId)).toEqual({ ok: true });
      for (const by of [ann, root]) {
        expect(await app.accounts.disable(by, ann.accountId)).toEqual(LAST);
        expect(await app.accounts.setRole(by, ann.accountId, 'user')).toEqual(LAST);
      }
      expect((await app.signIn('ann@example.org')).ok).toBe(true);
    });

    it('is not the last one while another one can sign in', async () => {
      const [ann, ben] = [
        await add('ann@example.org', 'admin'),
        await add('ben@example.org', 'admin'),
      ];
      expect(await app.accounts.setRole(ann, ann.accountId, 'user')).toEqual({ ok: true });
      expect(lastEntry()).toMatchObject({
        accountId: ann.accountId,
        action: 'admin-right-taken',
        details: { account: ann.accountId },
      });
      expect(await app.accounts.setRole(ben, ben.accountId, 'user')).toEqual(LAST);
      expect(await app.accounts.setRole(ben, ann.accountId, 'admin')).toEqual({ ok: true });
      expect(lastEntry()).toMatchObject({
        accountId: ben.accountId,
        action: 'admin-right-given',
        details: { account: ann.accountId },
      });
    });
  });

  it('are disabled and enabled again, which is written down once', async () => {
    const { accountId } = await add('ann@example.org');
    app.data.entries.length = 0;
    for (const change of ['disable', 'disable', 'enable', 'enable'] as const) {
      expect(await app.accounts[change](root, accountId)).toEqual({ ok: true });
      expect((await app.signIn('ann@example.org')).ok).toBe(change === 'enable');
    }
    const actions = app.data.entries.map(({ action }) => action);
    expect(actions.filter((action) => action !== 'login-with-password')).toEqual([
      'account-disabled',
      'account-enabled',
    ]);
  });

  it('that are not there cannot be changed', async () => {
    const nobody = asAccountId('nobody');
    const answer = { ok: false, reason: 'no-such-account' };
    expect(await app.accounts.setRole(root, nobody, 'admin')).toEqual(answer);
    expect(await app.accounts.disable(root, nobody)).toEqual(answer);
    expect(await app.accounts.enable(root, nobody)).toEqual(answer);
    expect(await app.accounts.setPassword(nobody, new Secret(PASSWORD), undefined)).toEqual({
      ok: false,
      reason: 'no-password',
    });
    expect(app.data.entries).toEqual([]);
  });

  it('get a new password, and the old one does not work any more', async () => {
    const { accountId } = await add('ann@example.org');
    const next = 'another long password';
    expect(await app.accounts.setPassword(accountId, new Secret(next), accountId)).toEqual({
      ok: true,
    });
    expect(lastEntry()).toMatchObject({
      accountId,
      action: 'password-changed',
      details: { account: accountId },
    });
    expect((await app.signIn('ann@example.org')).ok).toBe(false);
    expect((await app.signIn('ann@example.org', next)).ok).toBe(true);
    expect(await app.accounts.setPassword(accountId, new Secret('short'), accountId)).toMatchObject(
      { ok: false, reason: 'invalid', problems: [{ field: 'password' }] },
    );
  });
});

it('[isolation-rule-3] an admin has no right to a person, and no change of an account gives one', async () => {
  const app = new SignInSetup();
  const ann = asPersonId('ann');
  const owner = await app.addAccount('owner@example.org');
  const admin = await app.addAccount('admin@example.org', 'admin');
  const access = new AccessService(new FakeAccessRepository().addPerson(ann, owner));
  const rights = async (accountId: AccountId, role: 'admin' | 'user'): Promise<unknown> =>
    access.authorise({ accountId, role }, ann, 'view');
  const before = [await rights(owner, 'user'), await rights(admin, 'admin')];
  await app.accounts.setRole(root, owner, 'admin');
  await app.accounts.disable(root, owner);
  await app.accounts.setPassword(owner, new Secret('another long password'), admin);
  await app.accounts.enable(root, owner);
  expect([await rights(owner, 'user'), await rights(admin, 'admin')]).toEqual(before);
  expect(before[0]).not.toEqual(before[1]);
});
