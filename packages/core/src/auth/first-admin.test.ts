import { inspect } from 'node:util';
import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../credentials/secret.js';
import type { SetUp } from './first-admin.js';

const HOUR = 60 * 60_000;
const HOME = '192.0.2.1';
const typed = {
  displayName: 'Ann Example',
  email: 'ann@example.org',
  password: new Secret('marker horse battery staple'),
};
const CLOSED = { ok: false, reason: 'closed' };
const WRONG = { ok: false, reason: 'wrong-code' };

describe('[first-run] the code for the first admin', () => {
  let app: SignInSetup;
  beforeEach(() => {
    app = new SignInSetup();
  });

  const setUp = (code: string, changes: Partial<SetUp> = {}) =>
    app.firstAdmin.setUp({ ...typed, code: new Secret(code), from: HOME, ...changes });
  /** Starts the app, and gives the code that it shows. */
  async function shown(): Promise<string> {
    const code = await app.firstAdmin.open(undefined);
    if (code === undefined) throw new Error('No code was made');
    return code.reveal();
  }
  const admins = () => [...app.data.accounts.values()].filter(({ role }) => role === 'admin');

  it('is made when there is no admin, and makes one, once', async () => {
    const code = await shown();
    expect(await app.firstAdmin.isOpen()).toBe(true);
    const done = await setUp(code);
    expect(done).toEqual({ ok: true, accountId: admins()[0]?.id });
    expect(admins()).toMatchObject([
      { displayName: 'Ann Example', email: 'ann@example.org', status: 'active' },
    ]);
    expect((await app.signIn('ann@example.org')).ok).toBe(true);

    expect(await app.firstAdmin.isOpen()).toBe(false);
    expect(await setUp(code, { email: 'ben@example.org' })).toEqual(CLOSED);
    expect(admins()).toHaveLength(1);
  });

  it.each(['the code itself', 'another copy of the app'] as const)(
    'stays used up when the admin that %s has made is gone again, until the next start',
    async (madeBy) => {
      const code = await shown();
      if (madeBy === 'the code itself') await setUp(code);
      else {
        await app.addAccount('ann@example.org', 'admin');
        expect(await app.firstAdmin.isOpen()).toBe(false);
      }
      app.data.accounts.clear();
      app.data.logins.clear();
      expect(await app.accounts.needsFirstAdmin()).toBe(true);
      expect(await app.firstAdmin.isOpen()).toBe(false);
      expect(await setUp(code, { email: 'ben@example.org' })).toEqual(CLOSED);
      expect(admins()).toEqual([]);

      const next = await shown();
      expect(next).not.toBe(code);
      expect((await setUp(next)).ok).toBe(true);
    },
  );

  it('works with a space or a line break around it, as it is copied from a log', async () => {
    const code = await shown();
    expect((await setUp(`  ${code}\n`)).ok).toBe(true);
  });

  it('makes one admin when it comes twice at the same moment', async () => {
    const code = await shown();
    const both = await Promise.all([setUp(code), setUp(code, { email: 'ben@example.org' })]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(both).toContainEqual(CLOSED);
    expect(admins()).toHaveLength(1);
  });

  it('is not made when an admin has a password', async () => {
    await app.addAccount('ann@example.org', 'admin');
    expect(await app.firstAdmin.open(undefined)).toBeUndefined();
    expect(await app.firstAdmin.open(new Secret('chosen-by-operator'))).toBeUndefined();
    expect(await app.firstAdmin.isOpen()).toBe(false);
    expect(await setUp('chosen-by-operator', { email: 'ben@example.org' })).toEqual(CLOSED);
    expect(admins()).toHaveLength(1);
  });

  it('is made when the only admins come from a sign-in service, to get back in', async () => {
    const accountId = await app.addAccount('ben@example.org', 'admin');
    app.data.logins.clear();
    app.data.connect(accountId, { issuer: 'https://id.example.org' });
    const code = await shown();
    expect((await setUp(code)).ok).toBe(true);
    expect(admins()).toHaveLength(2);
    expect(await setUp(code, { email: 'cem@example.org' })).toEqual(CLOSED);
  });

  it('is needed only when there is no admin at all, though the code works longer than that', async () => {
    const service = 'https://id.example.org';
    const { firstAdmin } = app;
    expect(await firstAdmin.isNeeded()).toBe(false);
    await firstAdmin.open(undefined);
    expect(await firstAdmin.isNeeded()).toBe(true);

    const both = app.firstAdminWith({ password: true, service });
    await both.open(undefined);
    expect([await both.isNeeded(), await both.isOpen()]).toEqual([true, true]);
    const accountId = await app.addAccount('ben@example.org', 'admin');
    app.data.logins.clear();
    // With another service nobody can sign in, so that one is no admin here.
    app.data.connect(accountId, { issuer: 'https://before.example.org' });
    expect([await both.isNeeded(), await both.isOpen()]).toEqual([true, true]);
    app.data.connect(accountId, { issuer: service });
    expect([await both.isNeeded(), await both.isOpen()]).toEqual([false, false]);
    await both.open(undefined);
    expect([await both.isNeeded(), await both.isOpen()]).toEqual([false, true]);
  });

  it('is not made while nobody can sign in with a password, and nothing opens the setup', async () => {
    const off = app.firstAdminWith({ password: false, service: 'https://id.example.org' });
    expect(await off.open(undefined)).toBeUndefined();
    const given = new Secret('chosen-by-operator');
    expect(await off.open(given)).toBeUndefined();
    expect(await off.isOpen()).toBe(false);
    expect(await off.setUp({ ...typed, code: given, from: HOME })).toEqual(CLOSED);
    expect(app.data.accounts.size).toBe(0);
  });

  it('is the one of the operator if there is one, and that one is not given back to be shown', async () => {
    expect(await app.firstAdmin.open(new Secret(' chosen-by-operator\n'))).toBeUndefined();
    expect(await app.firstAdmin.isOpen()).toBe(true);
    expect(await setUp('chosen-by-operato')).toEqual(WRONG);
    expect((await setUp('chosen-by-operator')).ok).toBe(true);
  });

  it('is another one after a restart, and the one from before does not work any more', async () => {
    const before = await shown();
    const after = await app.firstAdmin.open(undefined);
    expect(after?.reveal()).not.toBe(before);
    expect(await setUp(before)).toEqual(WRONG);
    expect((await setUp(after?.reveal() ?? '')).ok).toBe(true);
  });

  it('opens nothing before the start has asked for it', async () => {
    expect(await app.firstAdmin.isOpen()).toBe(false);
    expect(await setUp('anything at all')).toEqual(CLOSED);
  });

  it('works again after a mistake in the form, which does not count as a wrong code', async () => {
    const code = await shown();
    for (let index = 0; index < 20; index += 1) {
      expect(await setUp(code, { password: new Secret('short') })).toMatchObject({
        reason: 'invalid',
        problems: [{ field: 'password' }],
      });
    }
    expect((await setUp(code)).ok).toBe(true);
  });

  it('tells whoever does not have it nothing about the form', async () => {
    await shown();
    app.hasher.work = 0;
    expect(await setUp('wrong', { email: 'no address', password: new Secret('short') })).toEqual(
      WRONG,
    );
    expect(app.hasher.work).toBe(0);
  });

  it('can be tried 5 times by one visitor, and then once every 3 minutes', async () => {
    const code = await shown();
    for (let index = 0; index < 5; index += 1) expect(await setUp('wrong')).toEqual(WRONG);
    const wait = { ok: false, reason: 'wait', seconds: 180 };
    expect(await setUp('wrong')).toEqual(wait);
    // Also the right one, so that waiting tells nobody that they have found it.
    expect(await setUp(code)).toEqual(wait);
    await app.timers.advance(180_000);
    expect((await setUp(code)).ok).toBe(true);
  });

  it('is not kept from the operator by strangers at any number of places', async () => {
    const code = await shown();
    for (let place = 0; place < 100; place += 1) {
      const from = `198.51.100.${String(place)}`;
      for (let index = 0; index < 6; index += 1) await setUp('wrong', { from });
    }
    expect((await setUp(code)).ok).toBe(true);
  });

  it('counts apart from signing in', async () => {
    const code = await shown();
    for (let index = 0; index < 30; index += 1) {
      await app.signIn(`${String(index)}@example.org`, 'marker wrong password', HOME);
    }
    expect((await setUp(code)).ok).toBe(true);
  });

  it('asks somebody to wait when too many passwords wait already, which counts as no try', async () => {
    const code = await shown();
    app.hasher.isBusy = true;
    for (let index = 0; index < 10; index += 1) {
      expect(await setUp(code)).toEqual({ ok: false, reason: 'wait', seconds: 5 });
    }
    app.hasher.isBusy = false;
    expect((await setUp(code)).ok).toBe(true);
  });

  it('is there no more once another copy of the app has made an admin', async () => {
    const code = await shown();
    await app.addAccount('ben@example.org', 'admin');
    expect(await app.firstAdmin.isOpen()).toBe(false);
    expect(await setUp(code)).toEqual(CLOSED);
    expect(admins()).toHaveLength(1);
  });

  it('stays when the database fails, and the try does not count', async () => {
    const code = await shown();
    const add = vi
      .spyOn(app.accountRepository, 'addFirstAdmin')
      .mockRejectedValue(new Error('no database'));
    for (let index = 0; index < 10; index += 1) {
      await expect(setUp(code)).rejects.toThrow('no database');
    }
    add.mockRestore();
    expect((await setUp(code)).ok).toBe(true);
  });

  it('is in no log, audit entry or stored value, and a wrong one is logged once an hour', async () => {
    const code = await shown();
    await setUp('marker wrong code');
    await setUp('marker wrong code', { from: '198.51.100.7' });
    expect(app.logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('wrong code') as unknown,
        fields: {},
      },
    ]);
    await app.timers.advance(HOUR - 1);
    await setUp('marker wrong code');
    expect(app.logger.entries).toHaveLength(1);
    await app.timers.advance(1);
    await setUp('marker wrong code');
    expect(app.logger.entries).toHaveLength(2);
    await setUp(code);
    const written = inspect([app.data, app.logger.entries, app.audit.written], { depth: Infinity });
    expect(written).toContain('account-added');
    for (const secret of [code, 'marker', '198.51.100']) expect(written).not.toContain(secret);
  });
});

describe('[first-start] the code when every admin comes from the sign-in service', () => {
  const SECOND = { ok: false, reason: 'will-be-second-account' };
  let app: SignInSetup;
  let code: string;
  let firstAdmin: SignInSetup['firstAdmin'];
  beforeEach(async () => {
    app = new SignInSetup();
    const { person } = app.service;
    const came = await app
      .serviceAccountsWith({ adminGroup: 'admins' })
      .accountFor({ ...person, email: 'Ann@Example.org', groups: ['admins'] });
    expect(came.ok).toBe(true);
    firstAdmin = app.firstAdminWith({ password: true, service: SERVICE });
    code = (await firstAdmin.open(undefined))?.reveal() ?? '';
  });
  const setUp = (changes: Partial<SetUp> = {}) =>
    firstAdmin.setUp({ ...typed, code: new Secret(code), from: HOME, ...changes });

  it('asks before it makes a second account, as often as it takes, and then goes through', async () => {
    for (let index = 0; index < 20; index += 1) {
      expect(await setUp()).toEqual(SECOND);
      expect(await firstAdmin.isOpen()).toBe(true);
    }
    expect(app.data.accounts.size).toBe(1);
    expect((await setUp({ evenIfSecond: true })).ok).toBe(true);
    expect((await app.signIn('ann@example.org')).ok).toBe(true);
    const all = [...app.data.accounts.values()].map(({ role, status }) => [role, status]);
    expect(all).toEqual([
      ['admin', 'active'],
      ['admin', 'active'],
    ]);
    // Now it is used up.
    expect(await firstAdmin.isOpen()).toBe(false);
    expect(await setUp({ evenIfSecond: true })).toEqual(CLOSED);
  });

  it('goes through with another address at once, also after the question', async () => {
    expect(await setUp()).toEqual(SECOND);
    expect((await setUp({ email: 'dia@example.org' })).ok).toBe(true);
  });

  it('asks nobody who does not have it, and tells them nothing', async () => {
    for (const evenIfSecond of [false, true]) {
      for (const email of ['ann@example.org', 'nobody@example.org']) {
        expect(await setUp({ code: new Secret('made-up'), email, evenIfSecond })).toEqual(WRONG);
      }
    }
    expect(app.data.accounts.size).toBe(1);
    expect(app.hasher.work).toBe(0);
  });

  it('makes one second account when it comes twice at the same moment', async () => {
    const both = await Promise.all([
      setUp({ evenIfSecond: true }),
      setUp({ evenIfSecond: true, email: 'dia@example.org' }),
    ]);
    expect(both.filter(({ ok }) => ok)).toHaveLength(1);
    expect(both).toContainEqual(CLOSED);
    expect(app.data.accounts.size).toBe(2);
  });
});
