import { inspect } from 'node:util';
import { SERVICE, SignInSetup } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Secret } from '../credentials/secret.js';
import type { AccountId } from '../ids.js';
import { UnreadableSessionError } from '../ports/session-repository.js';
import { DEFAULT_SESSION_LIMITS } from './sessions.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('[sessions] a session', () => {
  let app: SignInSetup;
  let accountId: AccountId;
  let token: Secret;
  const start = async (id = accountId): Promise<Secret> => {
    const started = await app.sessions.start(id, 'local');
    if (started === undefined) throw new Error('No session was started');
    return started;
  };
  const isOpen = async (of = token): Promise<boolean> =>
    (await app.sessions.find(of)) !== undefined;

  beforeEach(async () => {
    app = new SignInSetup();
    accountId = await app.addAccount('ann@example.org');
    token = await start();
  });

  it('is stored without its token', () => {
    const stored = inspect([app.data.sessions, app.data.entries], { depth: Infinity });
    expect(stored).toContain(app.tokens.hashOf(token));
    expect(stored).not.toContain(token.reveal());
  });

  it('is nobody’s for any other token', async () => {
    const [hash = ''] = app.data.sessions.keys();
    for (const other of [hash, `${token.reveal()} `, 'token-99']) {
      expect(await isOpen(new Secret(other))).toBe(false);
    }
  });

  it('ends after 7 days without use', async () => {
    app.clock.advanceMs(7 * DAY - 1);
    expect(await isOpen()).toBe(true);
    app.clock.advanceMs(7 * DAY - 1);
    expect(await isOpen()).toBe(true);
    app.clock.advanceMs(7 * DAY);
    expect(await isOpen()).toBe(false);
    expect(app.data.sessions.size).toBe(0);
  });

  it('ends after 30 days, however much it is used', async () => {
    for (let day = 0; day < 29; day += 1) {
      app.clock.advanceMs(DAY);
      expect(await isOpen()).toBe(true);
    }
    app.clock.advanceMs(DAY - 1);
    expect(await isOpen()).toBe(true);
    app.clock.advanceMs(1);
    expect(await isOpen()).toBe(false);
    expect(app.data.sessions.size).toBe(0);
  });

  it('has the limits that the app is set up with', async () => {
    const { clock } = app;
    const limits = { idleMs: 10 * MINUTE, absoluteMs: 15 * MINUTE };
    const short = app.sessionsWith(limits);
    for (const minutes of [5, 5, 4]) {
      clock.advanceMs(minutes * MINUTE);
      expect(await short.find(token)).toBeDefined();
    }
    clock.advanceMs(MINUTE);
    expect(await short.find(token)).toBeUndefined();
    token = await start();
    clock.advanceMs(10 * MINUTE);
    expect(await short.find(token)).toBeUndefined();
  });

  it.each([0, -1, 0.5, Number.NaN, Infinity])('cannot have a limit of %d', (limit) => {
    for (const name of ['idleMs', 'absoluteMs']) {
      const limits = { ...DEFAULT_SESSION_LIMITS, [name]: limit };
      expect(() => app.sessionsWith(limits)).toThrow(RangeError);
    }
  });

  it('ends when somebody signs out, and only that one', async () => {
    const other = await start();
    await app.sessions.end(token);
    expect(await isOpen()).toBe(false);
    expect(await isOpen(other)).toBe(true);
  });

  it('can be looked at and ended when nobody gets in with it at this moment', async () => {
    const { clock, data, service } = app;
    data.connect(accountId, { issuer: SERVICE });
    const fromService = await app.sessions.start(accountId, 'service');
    if (fromService === undefined) throw new Error('No session was started');
    service.asksFailWith = 'not-reached';
    const closed = app.sessionsWith(DEFAULT_SESSION_LIMITS, {
      password: false,
      service: undefined,
    });
    for (const [each, method] of [
      [token, 'local'],
      [fromService, 'service'],
    ] as const) {
      expect(await closed.find(each)).toBeUndefined();
      expect(await closed.look(each)).toEqual({ accountId, role: 'user', method });
    }
    // The clock was wrong when it began, or is now.
    clock.advanceMs(-2 * DAY);
    expect(await isOpen()).toBe(false);
    const before = [...data.sessions.values()];
    expect(await app.sessions.look(token)).toMatchObject({ method: 'local' });
    // Looking is no use of it, and asks nobody.
    expect([...data.sessions.values()]).toEqual(before);
    expect(service.askedWith).toEqual([]);
    for (const each of [token, fromService]) {
      await closed.end(each);
      expect(await closed.look(each)).toBeUndefined();
    }
    expect(data.sessions.size).toBe(0);
  });

  it('counts only while the way in which it began is on', async () => {
    app.data.connect(accountId, { issuer: SERVICE });
    const fromService = await app.sessions.start(accountId, 'service');
    if (fromService === undefined) throw new Error('No session was started');
    const openWith = async (password: boolean, service?: string): Promise<readonly boolean[]> => {
      const sessions = app.sessionsWith(DEFAULT_SESSION_LIMITS, { password, service });
      const found = [await sessions.find(token), await sessions.find(fromService)];
      return found.map((each) => each !== undefined);
    };
    expect(await openWith(true, SERVICE)).toEqual([true, true]);
    expect(await openWith(false, SERVICE)).toEqual([false, true]);
    expect(await openWith(true)).toEqual([true, false]);
    // Another service can have another person under the same name.
    expect(await openWith(true, 'https://other.example.org/')).toEqual([true, false]);
  });

  it('is gone for good after a start without the way in which it began', async () => {
    const serviceOnly = { password: false, service: SERVICE };
    expect(await app.sessionsWith(DEFAULT_SESSION_LIMITS, serviceOnly).removeEnded()).toBe(1);
    expect(await isOpen()).toBe(false);
    expect(app.data.accounts.size).toBe(1);
  });

  it('ends with all others of the account, and with none of another one', async () => {
    const [second, ben] = [await start(), await start(await app.addAccount('ben@example.org'))];
    await app.sessions.endAll(accountId);
    expect([await isOpen(), await isOpen(second), await isOpen(ben)]).toEqual([false, false, true]);
  });

  it('ends as soon as the account is disabled, and is not back when it is enabled', async () => {
    await app.accounts.disable(app.admin, accountId);
    expect(await isOpen()).toBe(false);
    expect(await app.sessions.start(accountId, 'service')).toBeUndefined();
    await app.accounts.enable(app.admin, accountId);
    expect(await isOpen()).toBe(false);
  });

  it('ends when the password changes', async () => {
    await app.accounts.setPassword(accountId, new Secret('another long password'), accountId);
    expect(await isOpen()).toBe(false);
  });

  it('has the right that the account has now', async () => {
    await app.accounts.setRole(app.admin, accountId, 'admin');
    expect(await app.sessions.find(token)).toMatchObject({ role: 'admin' });
  });

  it('does not write to the disk with each request', async () => {
    const touch = vi.spyOn(app.sessionRepository, 'touch');
    for (let minute = 0; minute < 60; minute += 1) {
      app.clock.advanceMs(MINUTE);
      expect(await isOpen()).toBe(true);
    }
    expect(touch).toHaveBeenCalledTimes(6);
  });

  it('from a time that has not come yet does not count until then', async () => {
    app.clock.advanceMs(-5 * MINUTE);
    expect(await isOpen()).toBe(true);
    app.clock.advanceMs(-1);
    expect(await isOpen()).toBe(false);
    app.clock.advanceMs(5 * MINUTE);
    expect(await isOpen()).toBe(true);
  });

  it('that cannot be read is nobody’s, and is gone after one entry in the log', async () => {
    const find = vi
      .spyOn(app.sessionRepository, 'find')
      .mockRejectedValueOnce(new UnreadableSessionError('session.started_at'));
    expect(await isOpen()).toBe(false);
    find.mockRestore();
    expect(await isOpen()).toBe(false);
    expect(app.logger.entries).toMatchObject([
      { level: 'error', fields: { code: 'UNREADABLE_VALUE', column: 'session.started_at' } },
    ]);
  });

  it('is not ended by a database that cannot be reached', async () => {
    const find = vi
      .spyOn(app.sessionRepository, 'find')
      .mockRejectedValueOnce(new Error('no database'));
    await expect(app.sessions.find(token)).rejects.toThrow('no database');
    find.mockRestore();
    expect(await isOpen()).toBe(true);
  });

  it('ends when its account has 20 others that were used after it', async () => {
    const others = [await start(), await start(await app.addAccount('ben@example.org'))];
    // Asking whether one is open would count as using it.
    const areThere = (): readonly boolean[] =>
      [token, ...others].map((each) => app.data.sessions.has(app.tokens.hashOf(each)));
    app.clock.advanceMs(HOUR);
    expect(await isOpen()).toBe(true);
    for (let count = 0; count < 18; count += 1) await start();
    expect(areThere()).toEqual([true, true, true]);
    await start();
    expect(areThere()).toEqual([true, false, true]);
  });

  it('that is over takes no place of another one, however short ago it was used', async () => {
    for (let day = 0; day < 29; day += 1) {
      app.clock.advanceMs(DAY);
      expect(await isOpen()).toBe(true);
    }
    const others: Secret[] = [];
    for (let count = 0; count < 19; count += 1) others.push(await start());
    app.clock.advanceMs(DAY / 2);
    expect(await isOpen()).toBe(true);
    // 30 days after it began.
    app.clock.advanceMs(DAY / 2);
    others.push(await start());
    for (const other of others) expect(await isOpen(other)).toBe(true);
    expect(await isOpen()).toBe(false);
  });

  it('that has ended is deleted, also when nobody asks for it again', async () => {
    app.clock.advanceMs(6 * DAY);
    const used = await start();
    app.clock.advanceMs(DAY);
    expect(await app.sessions.removeEnded()).toBe(1);
    expect(await isOpen(used)).toBe(true);
    for (let day = 0; day < 28; day += 1) {
      app.clock.advanceMs(DAY);
      expect(await isOpen(used)).toBe(true);
      expect(await app.sessions.removeEnded()).toBe(0);
    }
    app.clock.advanceMs(DAY);
    expect(await app.sessions.removeEnded()).toBe(1);
  });

  it('[oidc-sign-out] goes on until it is over, also when nobody has removed it yet', async () => {
    const hash = app.tokens.hashOf(token);
    const goesOn = async (sessions = app.sessions): Promise<boolean> =>
      (await sessions.whichGoOn([hash, 'made-up'])).has(hash);
    expect(await goesOn()).toBe(true);
    const serviceOnly = { password: false, service: SERVICE };
    expect(await goesOn(app.sessionsWith(DEFAULT_SESSION_LIMITS, serviceOnly))).toBe(false);
    app.clock.advanceMs(7 * DAY - 1);
    expect(await goesOn()).toBe(true);
    app.clock.advanceMs(1);
    expect(await goesOn()).toBe(false);
    expect(app.data.sessions.size).toBe(1);
    // It is no use of the session either.
    expect(await isOpen()).toBe(false);
  });
});
