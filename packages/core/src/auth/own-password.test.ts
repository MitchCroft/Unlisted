import { SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';
import type { ChangePasswordAnswer } from './own-password.js';

/** All data is synthetic. */
const { password: OLD } = new SignInSetup();
const ANN = 'ann@example.org';
const NEW = 'marker of a new one';
const FROM = '192.0.2.1';
const ONLY_SERVICE = { password: false, service: 'https://sign-in.example.org' };

describe('[own-password] changing the own password', () => {
  let app: SignInSetup;
  let ann: AccountId;
  beforeEach(async () => {
    app = new SignInSetup();
    ann = await app.addAccount(ANN);
  });
  const change = (
    oldPassword = OLD,
    newPassword = NEW,
    of = app.ownPasswordWith(),
  ): Promise<ChangePasswordAnswer> =>
    of.change({
      accountId: ann,
      oldPassword: new Secret(oldPassword),
      newPassword: new Secret(newPassword),
      from: FROM,
      browser: undefined,
    });
  const isRight = async (password: string): Promise<boolean> =>
    (await app.signIn(ANN, password, '192.0.2.9')).ok;

  it('ends every session and gives a new one, which began with the password', async () => {
    const [first, second] = [await app.signIn(ANN), await app.signIn(ANN)];
    const changed = await change();
    if (!changed.ok || !first.ok || !second.ok) throw new Error('refused');
    expect(app.data.sessions.size).toBe(1);
    expect(await app.sessions.find(changed.token)).toMatchObject({
      accountId: ann,
      method: 'local',
    });
    for (const { token } of [first, second]) {
      expect(await app.sessions.find(token)).toBeUndefined();
    }
    expect([await isRight(OLD), await isRight(NEW)]).toEqual([false, true]);
  });

  it('takes the same one again, because there is no rule against it', async () => {
    expect(await change(OLD, OLD)).toMatchObject({ ok: true });
    expect(await isRight(OLD)).toBe(true);
  });

  it('changes nothing when the old one is wrong, and never makes a hash of the new one', async () => {
    const hash = vi.spyOn(app.hasher, 'hash');
    expect(await change('marker of a wrong one')).toEqual({ ok: false, reason: 'refused' });
    expect(hash).not.toHaveBeenCalled();
    expect(await isRight(OLD)).toBe(true);
  });

  it('looks at the new one first, which takes none of the tries', async () => {
    for (let tries = 0; tries < 20; tries += 1) {
      expect(await change('marker of a wrong one', 'eleven-char')).toMatchObject({
        reason: 'invalid',
        problems: [{ field: 'password' }],
      });
    }
    expect(await change(OLD, 'x'.repeat(257))).toMatchObject({ reason: 'invalid' });
    expect(await change()).toMatchObject({ ok: true });
  });

  it('[abuse-limits] has the limits for guessing, and the right one does not get past them', async () => {
    for (let tries = 0; tries < 5; tries += 1) {
      expect(await change('marker of a wrong one')).toEqual({ ok: false, reason: 'refused' });
    }
    expect(await change()).toMatchObject({ ok: false, reason: 'wait' });
    await app.timers.advance(60 * 60_000);
    expect(await change()).toMatchObject({ ok: true });
  });

  it('counts once when two do it at the same moment', async () => {
    const answers = await Promise.all([change(OLD, 'marker of one of two'), change()]);
    expect(answers.filter(({ ok }) => ok)).toHaveLength(1);
    expect(answers.filter(({ ok }) => !ok)).toEqual([{ ok: false, reason: 'refused' }]);
    expect(app.data.sessions.size).toBe(1);
    expect(app.data.entries.filter(({ action }) => action === 'password-changed')).toHaveLength(1);
  });

  it('changes nothing when somebody else replaced it after it was looked at', async () => {
    const real = app.accountRepository.changePassword.bind(app.accountRepository);
    vi.spyOn(app.accountRepository, 'changePassword').mockImplementationOnce(async (asked) => {
      await app.accounts.setPassword(ann, new Secret('marker set by somebody'), undefined);
      return real(asked);
    });
    expect(await change()).toEqual({ ok: false, reason: 'refused' });
    expect([await isRight(NEW), await isRight('marker set by somebody')]).toEqual([false, true]);
  });

  it('is not there while nobody signs in with a password', async () => {
    const own = app.ownPasswordWith(ONLY_SERVICE);
    const verify = vi.spyOn(app.hasher, 'verify');
    expect(await own.canChange(ann)).toBe(false);
    expect(await change(OLD, NEW, own)).toEqual({ ok: false, reason: 'passwords-off' });
    expect(verify).not.toHaveBeenCalled();
    expect(await app.ownPasswordWith().canChange(ann)).toBe(true);
  });

  it('gives no password to an account that has none', async () => {
    app.data.logins.clear();
    expect(await app.ownPasswordWith().canChange(ann)).toBe(false);
    expect(await change()).toEqual({ ok: false, reason: 'no-password' });
    expect(app.data.logins.size).toBe(0);
  });

  it('[audit-trail] counts a wrong old password by itself, and not as a sign-in', async () => {
    await change('wrong');
    await change('wrong');
    await app.signIn(ANN, 'wrong');
    await app.failed.stop();
    expect(app.audit.written).toMatchObject([
      {
        action: 'login-refused-to-account',
        details: { account: ann, why: 'wrong-old-password', times: 2 },
      },
      { action: 'login-refused-to-account', details: { why: 'wrong-password', times: 1 } },
    ]);
  });

  it('[audit-trail] writes down who did it, and nothing that was typed', async () => {
    await change();
    expect(app.data.entries.slice(-2)).toMatchObject([
      { action: 'password-changed', accountId: ann, details: { account: ann } },
      { action: 'login-with-password', accountId: ann },
    ]);
    const kept = JSON.stringify([app.data.entries, app.logger.entries]);
    expect(kept).not.toMatch(/marker|example\.org|fake-hash/);
  });
});
