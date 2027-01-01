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
        method: 'local',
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
    // Some type the password where the address goes. It is the one of the account, written out.
    const typedAsAddress = 'marker horse battery staple';
    expect(typedAsAddress).toBe(PASSWORD);
    await app.signIn(typedAsAddress, ANN);
    await app.signIn('disabled@example.org');
    for (let index = 0; index < 5; index += 1) await app.signIn('marker@example.org');
    await app.failed.stop();
    expect(app.data.entries).toMatchObject([
      { accountId: ann, personId: undefined, action: 'login-with-password', details: {} },
    ]);
    expect(app.audit.written.map(({ details }) => details)).toEqual([
      { why: 'wrong-password', account: ann, times: 1, minutes: 0 },
      { why: 'unknown-address', times: 6, minutes: 0 },
      { why: 'account-not-active', account: disabled, times: 1, minutes: 0 },
      { why: 'too-many-tries', times: 1, minutes: 0 },
    ]);
    const written = everything([app.data.entries, app.audit.written, app.logger.entries]);
    for (const typed of ['marker', PASSWORD, 'example', '192.0.2.1', 'token-', 'fake-hash']) {
      expect(written).not.toContain(typed);
    }
  });

  it('makes whoever tries on wait, and says the same for an address that nobody has', async () => {
    await app.addAccount(ANN);
    for (const [email, from] of [
      [ANN, '192.0.2.11'],
      ['nobody@example.org', '192.0.2.12'],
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
    expect((await app.signIn(ANN, PASSWORD, '192.0.2.13')).ok).toBe(true);
    await app.timers.advance(180_000);
    expect((await app.signIn(ANN, PASSWORD, '192.0.2.11')).ok).toBe(true);
  });

  it('counts the tries with one address together, however it is written', async () => {
    const spellings = [
      'ren\u00E9e@example.org',
      'rene\u0301e@example.org',
      'REN\u00C9E@Example.org',
      ' rene\u0301e@example.org\n',
    ];
    const spelling = (index: number): string => spellings[index % spellings.length] ?? '';
    for (let index = 0; index < 5; index += 1) {
      expect(await app.signIn(spelling(index), 'marker wrong password')).toEqual(REFUSED);
    }
    for (const each of spellings) {
      expect(await app.signIn(each, 'marker wrong password')).toMatchObject({ reason: 'wait' });
    }
    // 45 more, each by another visitor. With the 5 from before that is all for one address.
    for (let index = 0; index < 45; index += 1) {
      const from = `198.51.100.${String(index)}`;
      expect(await app.signIn(spelling(index), 'marker wrong password', from)).toEqual(REFUSED);
    }
    for (const [index, each] of spellings.entries()) {
      const from = `203.0.113.${String(index)}`;
      expect(await app.signIn(each, PASSWORD, from)).toMatchObject({ reason: 'wait' });
    }
  });

  it('counts the addresses of one connection together', async () => {
    const from = (index: number): string => `2001:db8:1:${index.toString(16)}::${String(index)}`;
    for (let index = 0; index < 5; index += 1) {
      expect(await app.signIn(ANN, 'marker wrong password', from(index))).toEqual(REFUSED);
    }
    expect(await app.signIn(ANN, PASSWORD, from(255))).toMatchObject({ reason: 'wait' });
    expect(await app.signIn(ANN, PASSWORD, from(256))).toEqual(REFUSED);
  });

  it('does nothing at all with a password that is longer than any can be', async () => {
    await app.addAccount(ANN);
    app.hasher.work = 0;
    const find = vi.spyOn(app.accountRepository, 'findLogin');
    for (const long of ['x'.repeat(257), '\u{1F600}'.repeat(257), 'x'.repeat(5_000_000)]) {
      for (const email of [ANN, 'nobody@example.org']) {
        for (let index = 0; index < 10; index += 1) {
          expect(await app.signIn(email, long)).toStrictEqual(REFUSED);
        }
      }
    }
    expect([app.hasher.work, find.mock.calls.length]).toEqual([0, 0]);
    await app.failed.stop();
    expect(app.audit.written).toEqual([]);
    expect((await app.signIn(ANN)).ok).toBe(true);
  });

  it('says once an hour in the log that too many wait at once, and calls nobody’s try a failed one', async () => {
    app.hasher.isBusy = true;
    for (let index = 0; index < 100; index += 1) await app.signIn(ANN);
    expect(app.logger.entries).toMatchObject([
      {
        level: 'warn',
        message:
          'Too many people sign in at the same moment, so somebody was asked to try again. This is ' +
          'logged once an hour at most',
      },
    ]);
    await app.timers.advance(60 * 60_000 - 1);
    await app.signIn(ANN);
    expect(app.logger.entries).toHaveLength(1);
    await app.timers.advance(1);
    await app.signIn(ANN);
    expect(app.logger.entries).toHaveLength(2);
    await app.failed.stop();
    expect(app.audit.written).toEqual([]);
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

  describe('in a browser that is known', () => {
    /** Signs in, and gives the mark for the browser. */
    async function known(email = ANN): Promise<Secret> {
      const result = await app.signIn(email);
      if (!result.ok) throw new Error('refused');
      return result.browser;
    }
    /** Strangers at many places use up all tries for this address. */
    async function guess(email = ANN): Promise<void> {
      for (let index = 0; index < 60; index += 1) {
        await app.signIn(email, 'marker wrong password', `198.51.100.${String(index)}`);
      }
    }
    const elsewhere = '203.0.113.5';
    const WAIT = { ok: false, reason: 'wait' };

    it('works from a new place while strangers have used up the tries, also after a restart', async () => {
      await app.addAccount(ANN);
      const mark = await known();
      await guess();
      expect(await app.signIn(ANN, PASSWORD, elsewhere)).toMatchObject(WAIT);
      expect((await app.signIn(ANN, PASSWORD, elsewhere, mark)).ok).toBe(true);

      const restarted = app.restarted();
      const from = (index: number) => `198.51.100.${String(index)}`;
      const guessed = {
        email: ANN,
        password: new Secret('marker wrong password'),
        session: undefined,
      };
      for (let index = 0; index < 60; index += 1) {
        await restarted.signIn({ ...guessed, from: from(index), browser: undefined });
      }
      const own = {
        email: ANN,
        password: new Secret(PASSWORD),
        from: elsewhere,
        session: undefined,
      };
      expect(await restarted.signIn({ ...own, browser: undefined })).toMatchObject(WAIT);
      expect((await restarted.signIn({ ...own, browser: mark })).ok).toBe(true);
    });

    it('needs the password all the same, and gives 5 tries', async () => {
      await app.addAccount(ANN);
      const mark = await known();
      await guess();
      for (let index = 0; index < 5; index += 1) {
        const from = `203.0.113.${String(index)}`;
        expect(await app.signIn(ANN, 'marker wrong password', from, mark)).toEqual(REFUSED);
      }
      expect(await app.signIn(ANN, PASSWORD, elsewhere, mark)).toMatchObject(WAIT);
      expect(await app.sessions.find(mark)).toBeUndefined();
    });

    it('is like any other one for another address, or with something that is no mark', async () => {
      await app.addAccount(ANN);
      await app.addAccount('ben@example.org');
      const marks = [await known('ben@example.org'), new Secret('made up')];
      await guess();
      for (const mark of marks) {
        const without = await app.signIn(ANN, PASSWORD, elsewhere);
        expect(await app.signIn(ANN, PASSWORD, elsewhere, mark)).toStrictEqual(without);
      }
    });

    it('stays known for 90 days, however the address is written', async () => {
      await app.addAccount(ANN);
      const mark = await known();
      app.clock.advanceMs(90 * 24 * 60 * 60_000 - 1);
      await guess();
      const typed = ` ${ANN.toUpperCase()}`;
      expect((await app.signIn(typed, PASSWORD, elsewhere, mark)).ok).toBe(true);
      app.clock.advanceMs(1);
      expect(await app.signIn(ANN, PASSWORD, '203.0.113.6', mark)).toMatchObject(WAIT);
    });

    it('gets a mark only when somebody has signed in', async () => {
      await app.addAccount(ANN);
      const failed = await app.signIn(ANN, 'marker wrong password');
      expect(failed).toStrictEqual(REFUSED);
    });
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
