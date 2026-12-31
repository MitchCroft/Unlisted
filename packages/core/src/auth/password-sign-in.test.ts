import { inspect } from 'node:util';
import { SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../credentials/secret.js';

const { password: PASSWORD } = new SignInSetup();
const ANN = 'ann@example.org';
const REFUSED = { ok: false, reason: 'refused' };
const everything = (value: unknown): string =>
  inspect(value, { depth: Infinity, showHidden: true, maxArrayLength: Infinity });

describe('[local-accounts] signing in with a password', () => {
  let app: SignInSetup;
  beforeEach(() => {
    app = new SignInSetup();
  });

  it('gives a new token each time, which says who somebody is', async () => {
    const accountId = await app.addAccount(ANN, 'admin');
    const tokens = new Set<string>();
    for (const typed of [ANN, ` ${ANN.toUpperCase()} `]) {
      const result = await app.signIn(typed);
      if (!result.ok) throw new Error('refused');
      expect(result.accountId).toBe(accountId);
      tokens.add(result.token.reveal());
      expect(await app.sessions.find(result.token)).toEqual({
        accountId,
        role: 'admin',
        method: 'password',
      });
    }
    expect(tokens.size).toBe(2);
  });

  /** What somebody without the password can type. Each has to look the same as the others. */
  const failures = [
    ['a wrong password', ANN, 'marker wrong password'],
    ['an address that nobody has', 'nobody@example.org', PASSWORD],
    ['something that is no address', 'marker', PASSWORD],
    ['no address', '', PASSWORD],
    ['the password of a disabled account', 'disabled@example.org', PASSWORD],
    ['a wrong password of a disabled account', 'disabled@example.org', 'marker wrong password'],
    ['a login that is damaged', 'damaged@example.org', PASSWORD],
  ] as const;

  it.each(failures)(
    'gives the same answer after the same work for %s',
    async (_, email, password) => {
      await app.addAccount(ANN);
      await app.accounts.disable(app.admin, await app.addAccount('disabled@example.org'));
      const accountId = await app.addAccount('damaged@example.org');
      app.data.logins.set('damaged@example.org', { accountId, passwordHash: 'marker' });
      const find = vi.spyOn(app.accountRepository, 'findLogin');
      app.hasher.work = 0;
      expect(await app.signIn(email, password)).toStrictEqual(REFUSED);
      expect(app.hasher.work).toBe(1);
      expect(find).toHaveBeenCalledTimes(1);
      expect(app.data.sessions.size).toBe(0);
    },
  );

  it('writes down who signed in and why it failed, and nothing that was typed', async () => {
    const ann = await app.addAccount(ANN);
    const disabled = await app.addAccount('disabled@example.org');
    await app.accounts.disable(app.admin, disabled);
    app.data.entries.length = 0;
    await app.signIn(ANN);
    await app.signIn(ANN, 'marker wrong password');
    await app.signIn('marker@example.org', 'marker wrong password');
    // Some type the password where the address goes.
    await app.signIn(PASSWORD, ANN);
    await app.signIn('disabled@example.org');
    for (let index = 0; index < 5; index += 1) await app.signIn('marker@example.org');
    await app.failed.stop();
    expect(app.data.entries).toMatchObject([
      { accountId: ann, personId: undefined, action: 'signed-in', details: { method: 'password' } },
    ]);
    expect(app.audit.written.map(({ details }) => details)).toEqual([
      { why: 'wrong-password', account: ann, count: 1, minutes: 0 },
      { why: 'unknown-address', count: 6, minutes: 0 },
      { why: 'account-not-active', account: disabled, count: 1, minutes: 0 },
      { why: 'too-many-tries', count: 1, minutes: 0 },
    ]);
    const written = everything([app.data.entries, app.audit.written, app.logger.entries]);
    for (const typed of ['marker', PASSWORD, 'example', '192.0.2.1', 'token-', 'fake-hash']) {
      expect(written).not.toContain(typed);
    }
  });

  it('makes whoever tries on wait, and says the same for an address that nobody has', async () => {
    await app.addAccount(ANN);
    for (const [email, from] of [
      [ANN, 'one'],
      ['nobody@example.org', 'two'],
    ] as const) {
      for (let index = 0; index < 5; index += 1) {
        expect(await app.signIn(email, 'marker wrong password', from)).toEqual(REFUSED);
      }
      app.hasher.work = 0;
      const wait = { ok: false, reason: 'wait', seconds: 180 };
      expect(await app.signIn(email, 'marker wrong password', from)).toStrictEqual(wait);
      // Also with the right one, so that waiting tells nobody that they have found it.
      expect(await app.signIn(email, PASSWORD, from)).toStrictEqual(wait);
      expect(app.hasher.work).toBe(0);
    }
    expect((await app.signIn(ANN, PASSWORD, 'home')).ok).toBe(true);
    await app.timers.advance(180_000);
    expect((await app.signIn(ANN, PASSWORD, 'one')).ok).toBe(true);
  });

  it('counts a try only when the password was looked at', async () => {
    await app.addAccount(ANN);
    app.hasher.isBusy = true;
    for (let index = 0; index < 10; index += 1) {
      expect(await app.signIn(ANN)).toStrictEqual({ ok: false, reason: 'wait', seconds: 5 });
    }
    app.hasher.isBusy = false;
    const start = vi.spyOn(app.sessions, 'start').mockRejectedValue(new Error('no database'));
    for (let index = 0; index < 10; index += 1) {
      await expect(app.signIn(ANN)).rejects.toThrow('no database');
    }
    start.mockRestore();
    const find = vi
      .spyOn(app.accountRepository, 'findLogin')
      .mockRejectedValue(new Error('no database'));
    for (let index = 0; index < 10; index += 1) {
      await expect(app.signIn(ANN)).rejects.toThrow('no database');
    }
    find.mockRestore();
    expect((await app.signIn(ANN)).ok).toBe(true);
  });

  it('gives no session when the password was replaced or the account disabled meanwhile', async () => {
    const accountId = await app.addAccount(ANN);
    const verify = vi.spyOn(app.hasher, 'verify');
    verify.mockImplementationOnce(async () => {
      await app.accounts.setPassword(accountId, new Secret('another long password'), accountId);
      return true;
    });
    expect(await app.signIn(ANN)).toEqual(REFUSED);
    expect((await app.signIn(ANN, 'another long password')).ok).toBe(true);
    verify.mockImplementationOnce(async () => {
      await app.accounts.disable(app.admin, accountId);
      return true;
    });
    expect(await app.signIn(ANN, 'another long password')).toEqual(REFUSED);
    expect(app.data.sessions.size).toBe(0);
  });

  it('says in the log which login is damaged, without what is stored there', async () => {
    const accountId = await app.addAccount(ANN);
    app.data.logins.set(ANN, { accountId, passwordHash: 'marker' });
    await app.signIn(ANN);
    expect(app.logger.entries).toEqual([
      {
        level: 'error',
        message: 'The stored login of an account cannot be read. It has to get a new password',
        fields: {
          problemCode: expect.any(String) as string,
          error: 'UnreadableHashError',
          code: 'UNREADABLE_VALUE',
          column: 'local_login.password_hash',
        },
      },
    ]);
  });
});
