import { inspect } from 'node:util';
import { SERVICE, SignInSetup, mailboxWorld } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Secret } from '../../credentials/secret.js';
import type { AccountId } from '../../ids.js';
import type { ServiceSignInProblem } from '../../ports/auth-provider.js';
import { DEFAULT_SESSION_LIMITS, type Sessions, type SignedIn } from '../sessions.js';
import { ForAWhile } from './for-a-while.js';
import { RefreshTokens } from './refresh-tokens.js';
import {
  LOST_AFTER_MS,
  WITHOUT_REFRESH_TOKEN_MS,
  type ServiceSessionsParts,
} from './service-sessions.js';
import { ServiceSignIn } from './service-sign-in.js';

/** All data is synthetic. */
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const BOTH_WAYS = { password: true, service: SERVICE } as const;
const RULES = { adminGroup: 'admins', userGroup: 'users' } as const;

describe('[service-sessions] a session from the sign-in service', () => {
  let app: SignInSetup;
  let sessions: Sessions;
  let way: ServiceSignIn;
  beforeEach(() => {
    app = new SignInSetup();
    sessions = process().sessions;
    const { service: provider, refreshTokens, tokens, logger, timers } = app;
    way = new ServiceSignIn({
      ...{ provider, refreshTokens, tokens, logger, timers, sessions },
      accounts: app.serviceAccountsWith(RULES),
      waiting: new ForAWhile(timers),
      signedInAnew: new ForAWhile(timers),
      signOut: app.serviceWith(provider).signOut,
    });
  });

  /** The app once more on the same data, as after a start, or beside the first one. */
  const process = (parts: Partial<ServiceSessionsParts> = {}) => {
    const asks = app.serviceSessionsWith(RULES, parts);
    return { asks, sessions: app.sessionsWith(DEFAULT_SESSION_LIMITS, BOTH_WAYS, asks) };
  };
  const isIn = (name: string, groups: readonly string[] | undefined): void => {
    app.service.person = {
      ...app.service.person,
      ...{ subject: name, email: `${name}@example.org`, groups },
    };
  };
  /** A whole login at the service, in a browser of its own. */
  const signIn = async (name = 'ada', groups = ['users', 'admins']): Promise<Secret> => {
    isIn(name, groups);
    const begun = await way.begin('192.0.2.1');
    if (!begun.ok) throw new Error(begun.reason);
    const returned = app.service.visit(begun.redirectUrl);
    const result = await way.finish({
      ...{ login: begun.login, returned, from: undefined, session: undefined },
    });
    if (!result.ok) throw new Error(result.outcome);
    return result.token;
  };
  const pass = async (milliseconds: number): Promise<void> => {
    app.clock.advanceMs(milliseconds);
    await app.timers.advance(milliseconds);
  };
  const role = async (token: Secret, from = sessions): Promise<string | undefined> =>
    (await from.find(token))?.role;
  const questions = (): number => app.service.askedWith.length;
  const rowOf = (token: Secret) => app.data.sessions.get(app.tokens.hashOf(token));
  /** The service does not answer from now on. Gives back what ends that. */
  const hang = (): (() => void) => {
    let answer: () => void = () => undefined;
    app.service.waitsFor = new Promise((resolve) => {
      answer = resolve;
    });
    return answer;
  };
  const codes = (): readonly unknown[] =>
    app.logger.entries.map(({ fields }) => [
      fields['problemCode'],
      fields['problem'] ?? fields['why'],
    ]);
  /** Somebody else is an admin, so that whoever is none any more is not the last one. */
  const anotherAdmin = (): Promise<AccountId> => app.addAccount('ann@example.org', 'admin');

  describe('whose groups change at the service', () => {
    it('has the new right after 15 minutes, in every browser, and not before', async () => {
      await anotherAdmin();
      const [here, there] = [await signIn(), await signIn()];
      isIn('ada', ['users']);
      await pass(15 * MINUTE - 1);
      expect(await role(here)).toBe('admin');
      expect(questions()).toBe(0);
      await pass(1);
      expect(await role(here)).toBe('user');
      // The right belongs to the account, so the other one has it at once.
      expect([...app.data.accounts.values()].map((each) => each.role)).toEqual(['admin', 'user']);
      expect(await role(there)).toBe('user');
      isIn('ada', ['admins']);
      await pass(15 * MINUTE);
      expect(await role(there)).toBe('admin');
      expect(
        app.data.entries.map(({ action, accountId }) => [action, accountId]).slice(-2),
      ).toEqual([
        ['admin-right-taken', undefined],
        ['admin-right-given', undefined],
      ]);
    });

    it('is over in every browser when none of them lets them in any more', async () => {
      const [here, there] = [await signIn('ada', ['users']), await signIn('ada', ['users'])];
      const local = await app.addAccount('ben@example.org');
      const other = await sessions.start(local, 'local');
      const entries = app.data.entries.length;
      isIn('ada', ['staff']);
      await pass(15 * MINUTE);
      expect(await role(here)).toBeUndefined();
      expect(rowOf(there)).toBeUndefined();
      expect([...app.data.sessions.values()]).toMatchObject([{ accountId: local }]);
      expect(other && (await role(other))).toBe('user');
      expect(codes()).toEqual([['SIGNIN-02', 'no-access']]);
      // Nothing of it counts as a sign-in that failed, and they have their account as before.
      expect(app.data.entries.slice(entries)).toEqual([]);
      isIn('ada', ['users']);
      expect(await role(await signIn('ada', ['users']))).toBe('user');
    });

    it('keeps the only admin, as a sign-in does, and the log says so', async () => {
      const token = await signIn();
      isIn('ada', ['users']);
      await pass(15 * MINUTE);
      expect(await role(token)).toBe('admin');
      expect(codes()).toEqual([['SIGNIN-04', 'last-admin-stays']]);
    });

    it('goes on for an hour when the answer does not say which groups', async () => {
      const token = await signIn();
      isIn('ada', undefined);
      await pass(HOUR - 1);
      expect(await role(token)).toBe('admin');
      // The new refresh token is kept all the same.
      expect(app.service.askedWith).toEqual(['refresh-1']);
      await pass(LOST_AFTER_MS);
      expect(await role(token)).toBeUndefined();
      expect(app.service.askedWith).toEqual(['refresh-1', 'refresh-2']);
      expect(codes()).toEqual([['SIGNIN-01', 'groups-missing']]);
      isIn('ada', ['users', 'admins']);
      await pass(LOST_AFTER_MS);
      expect(await role(token)).toBe('admin');
    });

    it('does not take over another address', async () => {
      const token = await signIn();
      app.service.person = { ...app.service.person, email: 'new@example.org' };
      await pass(15 * MINUTE);
      expect(await role(token)).toBe('admin');
      expect(app.data.identities).toMatchObject([{ email: 'ada@example.org' }]);
      expect(codes()).toEqual([]);
    });

    it('does not get a right back by an answer that is older than another one', async () => {
      await anotherAdmin();
      const [here, there] = [await signIn(), await signIn()];
      await pass(15 * MINUTE);
      const answers = hang();
      // The service looks at the groups, and its answer takes a while.
      const slow = sessions.find(here);
      await pass(SECOND);
      app.service.waitsFor = Promise.resolve();
      const before = app.service.person;
      isIn('ada', ['users']);
      expect(await role(there)).toBe('user');
      app.service.person = before;
      answers();
      expect((await slow)?.role).toBe('user');
      isIn('ada', ['users', 'admins']);
      await pass(15 * MINUTE);
      expect(await role(here)).toBe('admin');
    });
  });

  describe('that the service does not vouch for any more', () => {
    it.each<[string, () => void, ServiceSignInProblem]>([
      [
        'took the refresh token back',
        () => {
          app.service.takeBackRefreshTokens();
        },
        'refresh-refused',
      ],
      ['says no', () => (app.service.asksFailWith = 'denied'), 'denied'],
      [
        'answers about somebody else',
        () => {
          isIn('ben', ['users']);
        },
        'another-person',
      ],
    ])('is over when it %s, and only this one', async (_what, change, problem) => {
      const [here, there] = [await signIn(), await signIn()];
      change();
      await pass(15 * MINUTE);
      expect(await sessions.find(here)).toBeUndefined();
      expect([...app.data.sessions.keys()]).toEqual([app.tokens.hashOf(there)]);
      expect(codes()).toEqual([['SIGNIN-15', problem]]);
    });

    it.each<ServiceSignInProblem>(['refresh-refused', 'denied', 'another-person'])(
      'is over at the first no, also when an answer before it was lost: %s',
      async (problem) => {
        for (const lost of ['not-reached', 'no-answer', 'answer-unusable'] as const) {
          const token = await signIn();
          app.service.asksFailWith = lost;
          await pass(15 * MINUTE);
          expect(await role(token)).toBe('admin');
          app.service.asksFailWith = problem;
          await pass(MINUTE);
          // Nobody waits for this one.
          await role(token);
          await pass(0);
          expect(await sessions.find(token)).toBeUndefined();
          expect(app.data.sessions.size).toBe(0);
          expect(codes().at(-1)).toEqual(['SIGNIN-15', problem]);
          app.service.asksFailWith = undefined;
          await pass(HOUR);
        }
      },
    );

    it('is over when the person has another account now, or none', async () => {
      const token = await signIn();
      const id = rowOf(token)?.accountId;
      const other = await app.addAccount('ben@example.org');
      const [identity] = app.data.identities;
      if (id === undefined || identity === undefined) throw new Error('There is no account');
      app.data.identities.splice(0, 1, { ...identity, accountId: other });
      // So that it is not over because of the service in the settings.
      app.data.connect(id, { issuer: SERVICE });
      await pass(15 * MINUTE);
      expect(await sessions.find(token)).toBeUndefined();
      expect(app.data.sessions.size).toBe(0);
      expect(app.data.accounts.get(other)?.role).toBe('user');
    });
  });

  describe('when the service does not answer', () => {
    it.each<ServiceSignInProblem>([
      'not-reached',
      'no-answer',
      'client-refused',
      'refresh-not-allowed',
      'answer-unusable',
    ])(
      'goes on for an hour after the last answer, and then until there is one: %s',
      async (problem) => {
        const token = await signIn();
        await pass(15 * MINUTE);
        expect(await role(token)).toBe('admin');
        app.service.asksFailWith = problem;
        await pass(HOUR - 1);
        expect(await role(token)).toBe('admin');
        await pass(1);
        expect(await role(token)).toBeUndefined();
        // Nobody has to sign in again for that.
        app.service.asksFailWith = undefined;
        await pass(LOST_AFTER_MS);
        expect(await role(token)).toBe('admin');
        expect(codes()).toEqual([[expect.stringMatching(/^SIGNIN-(07|10|11|15)$/), problem]]);
      },
    );

    it('asks it once in 20 seconds, however often the session is used', async () => {
      const token = await signIn();
      app.service.asksFailWith = 'not-reached';
      await pass(50 * MINUTE);
      for (let second = 0; second < 60; second += 1) {
        await role(token);
        await pass(SECOND);
      }
      expect(questions()).toBe(3);
      await pass(HOUR);
      for (let second = 0; second < 60; second += 1) {
        expect(await role(token)).toBeUndefined();
        await pass(SECOND);
      }
      expect(questions()).toBe(6);
    });

    it('lets a request wait for 3 seconds at most, and only the first one', async () => {
      const token = await signIn();
      await pass(15 * MINUTE);
      const answer = hang();
      const isDone = async (work: Promise<unknown>, after: number): Promise<boolean> => {
        let done = false;
        void work.then(() => (done = true));
        await pass(after);
        return done;
      };
      const first = sessions.find(token);
      expect(await isDone(first, 3 * SECOND - 1)).toBe(false);
      expect(await isDone(first, 1)).toBe(true);
      expect((await first)?.role).toBe('admin');
      expect(await isDone(sessions.find(token), 0)).toBe(true);
      // What it says later counts too.
      await anotherAdmin();
      isIn('ada', ['users']);
      answer();
      await pass(0);
      expect(await role(token)).toBe('user');
      expect(questions()).toBe(1);
    });

    it('lets a request wait for the answer that it needs, and no longer than that takes', async () => {
      const token = await signIn();
      await pass(2 * HOUR);
      let answer = hang();
      const late = sessions.find(token);
      await pass(9 * SECOND);
      answer();
      expect((await late)?.role).toBe('admin');
      await pass(2 * HOUR);
      answer = hang();
      const never = sessions.find(token);
      await pass(12 * SECOND);
      expect(await never).toBeUndefined();
      answer();
    });

    it('goes on when the app itself is at fault, and the log has the kind of fault', async () => {
      const token = await signIn();
      await pass(15 * MINUTE);
      const fails = vi.spyOn(app.serviceAccountRepository, 'takeAnswer');
      fails.mockRejectedValue(new Error('made-up refresh-2'));
      expect(await role(token)).toBe('admin');
      expect(app.logger.entries).toMatchObject([{ level: 'error', fields: { error: 'Error' } }]);
      expect(inspect(app.logger.entries)).not.toContain('refresh-2');
    });
  });

  describe('and the clock', () => {
    it('is not older or younger for it when somebody sets it back', async () => {
      const token = await signIn();
      expect(await role(token)).toBe('admin');
      app.service.asksFailWith = 'not-reached';
      await pass(30 * MINUTE);
      app.clock.advanceMs(-29 * MINUTE);
      expect(await role(token)).toBe('admin');
      expect(questions()).toBe(1);
      await pass(30 * MINUTE);
      expect(await role(token)).toBeUndefined();
    });

    it('knows the age from when the answer was stored, also when nobody has used the session since', async () => {
      const token = await signIn();
      await pass(15 * MINUTE);
      const answer = hang();
      const used = sessions.find(token);
      await pass(3 * SECOND);
      expect((await used)?.role).toBe('admin');
      answer();
      await pass(0);
      app.service.asksFailWith = 'not-reached';
      await pass(50 * MINUTE);
      app.clock.advanceMs(-50 * MINUTE);
      expect(await role(token)).toBe('admin');
      await pass(10 * MINUTE);
      expect(await role(token)).toBeUndefined();
    });

    it('needs an answer after a start when the last one is from a time that has not come', async () => {
      const token = await signIn();
      await pass(10 * MINUTE);
      await role(token);
      await pass(9 * MINUTE);
      expect(await role(token)).toBe('admin');
      expect(questions()).toBe(1);
      app.service.asksFailWith = 'not-reached';
      app.clock.advanceMs(-6 * MINUTE);
      const after = process().sessions;
      expect(await role(token, after)).toBeUndefined();
      app.service.asksFailWith = undefined;
      await pass(LOST_AFTER_MS);
      expect(await role(token, after)).toBe('admin');
    });

    it('asks early when it is set forward, and nobody is signed out for it', async () => {
      const token = await signIn();
      app.clock.advanceMs(5 * 24 * HOUR);
      expect(await role(token)).toBe('admin');
      expect(questions()).toBe(1);
    });
  });

  describe('that the service gives no refresh token for', () => {
    beforeEach(() => {
      app.service.givesRefreshTokens = false;
    });

    it('lasts for 8 hours, also when somebody sets the clock back, and nobody asks', async () => {
      const token = await signIn();
      expect(WITHOUT_REFRESH_TOKEN_MS).toBe(8 * HOUR);
      expect(await role(token)).toBe('admin');
      await pass(5 * HOUR);
      app.clock.advanceMs(-4 * HOUR);
      await pass(3 * HOUR - 1);
      expect(await role(token)).toBe('admin');
      await pass(1);
      expect(await role(token)).toBeUndefined();
      expect(app.data.sessions.size).toBe(0);
      expect(questions()).toBe(0);
    });

    it('is in the log with what to do, once an hour', async () => {
      await signIn();
      await signIn();
      expect(codes()).toEqual([['SIGNIN-14', undefined]]);
      await pass(HOUR);
      await signIn();
      expect(codes()).toHaveLength(2);
      app.service.givesRefreshTokens = true;
      await pass(HOUR);
      await signIn();
      expect(codes()).toHaveLength(2);
    });
  });

  describe('that is asked about from several sides', () => {
    it('is asked about once, and each of them has the answer', async () => {
      await anotherAdmin();
      const token = await signIn();
      isIn('ada', ['users']);
      await pass(15 * MINUTE);
      const all = await Promise.all(Array.from({ length: 20 }, () => role(token)));
      expect(new Set(all)).toEqual(new Set(['user']));
      expect(questions()).toBe(1);
    });

    it.each([15 * MINUTE, 2 * HOUR])(
      'is asked about by one of two processes, after %i ms',
      async (after) => {
        const token = await signIn();
        const other = process().sessions;
        await pass(after);
        const answer = hang();
        const both = [sessions.find(token), other.find(token)];
        await pass(2 * SECOND);
        answer();
        await pass(SECOND);
        const answers: readonly (SignedIn | undefined)[] = await Promise.all(both);
        expect(answers.map((each) => each?.role)).toEqual(['admin', 'admin']);
        expect(questions()).toBe(1);
      },
    );

    it('is asked about by the other one when the first one does not come back', async () => {
      const token = await signIn();
      await pass(2 * HOUR);
      const row = rowOf(token);
      if (row === undefined) throw new Error('There is no session');
      await pass(0);
      // The process ends here.
      await app.sessionRepository.beginQuestion({ ...row, role: 'admin' });
      await pass(LOST_AFTER_MS - 5 * SECOND);
      const asked = sessions.find(token);
      await pass(6 * SECOND);
      expect((await asked)?.role).toBe('admin');
      expect(questions()).toBe(1);
    });
  });

  describe('when the app ends in the middle of a question', () => {
    /** Ends before or after the service has taken the token, and replaced it. */
    const endIn = async (token: Secret, isAsked: boolean): Promise<Sessions> => {
      const row = rowOf(token);
      if (row?.refreshToken === undefined) throw new Error('There is no refresh token');
      await app.sessionRepository.beginQuestion({ ...row, role: 'admin' });
      const opened = app.refreshTokens.open(row.refreshToken, row);
      if (isAsked && opened !== undefined) await app.service.askAgain(opened.token, opened.subject);
      return process().sessions;
    };

    it('goes on as before when the service had not been asked yet', async () => {
      const token = await signIn();
      await pass(20 * MINUTE);
      const after = await endIn(token, false);
      expect(await role(token, after)).toBe('admin');
      expect(questions()).toBe(0);
      await pass(LOST_AFTER_MS);
      await role(token, after);
      await pass(HOUR - MINUTE);
      expect(await role(token, after)).toBe('admin');
      expect(codes()).toEqual([]);
    });

    it('is over when the service takes the old token no more, because the new one is lost', async () => {
      const token = await signIn();
      const other = await signIn();
      await pass(20 * MINUTE);
      const after = await endIn(token, true);
      await pass(LOST_AFTER_MS);
      await role(token, after);
      await pass(0);
      expect(await role(token, after)).toBeUndefined();
      expect([...app.data.sessions.keys()]).toEqual([app.tokens.hashOf(other)]);
      expect(codes()).toEqual([['SIGNIN-15', 'refresh-refused']]);
      // The service can be there again at once, and they sign in once more.
      expect(await role(await signIn(), after)).toBe('admin');
    });
  });

  describe('and its refresh token', () => {
    it('is stored sealed, and is nowhere else', async () => {
      const token = await signIn();
      await pass(15 * MINUTE);
      await role(token);
      app.service.takeBackRefreshTokens();
      await pass(15 * MINUTE);
      await role(token);
      const all = inspect([app.data, app.logger.entries, app.audit.written], { depth: Infinity });
      expect(app.service.askedWith).toEqual(['refresh-1', 'refresh-2']);
      expect(all).not.toMatch(/refresh-\d/);
    });

    it('is replaced in the same step as the answer', async () => {
      const token = await signIn();
      for (const times of [1, 2, 3]) {
        await pass(15 * MINUTE);
        expect(await role(token)).toBe('admin');
        expect(app.service.askedWith).toHaveLength(times);
      }
      expect(app.service.askedWith).toEqual(['refresh-1', 'refresh-2', 'refresh-3']);
    });

    it('is kept when only the rest of the answer cannot be used', async () => {
      const token = await signIn();
      app.service.answersFailWith = 'no-answer';
      await pass(15 * MINUTE);
      expect(await role(token)).toBe('admin');
      app.service.answersFailWith = undefined;
      await pass(LOST_AFTER_MS);
      await role(token);
      await pass(0);
      await pass(50 * MINUTE);
      expect(await role(token)).toBe('admin');
      expect(app.service.askedWith).toEqual(['refresh-1', 'refresh-2', 'refresh-3']);
    });

    it.each(['another person', 'the same person'])(
      'does not open in another session of %s, and that one is over',
      async (whose) => {
        const [hers, other] = [
          await signIn(),
          await signIn(whose === 'another person' ? 'ben' : 'ada', ['users', 'admins']),
        ];
        const [from, to] = [rowOf(hers), rowOf(other)];
        if (from === undefined || to === undefined) throw new Error('There is no session');
        app.data.sessions.set(to.tokenHash, { ...to, refreshToken: from.refreshToken });
        await pass(15 * MINUTE);
        expect(await sessions.find(other)).toBeUndefined();
        expect(questions()).toBe(0);
        expect([...app.data.sessions.keys()]).toEqual([from.tokenHash]);
        expect(codes()).toEqual([['KEY-01', undefined]]);
      },
    );

    it('does not open with another SECRET_KEY, so the person has to sign in again', async () => {
      const token = await signIn();
      const after = process({
        refreshTokens: new RefreshTokens(new mailboxWorld.TestBox(), SERVICE),
      }).sessions;
      // Until it is needed, nothing is missing.
      expect(await role(token, after)).toBe('admin');
      await pass(15 * MINUTE);
      expect(await role(token, after)).toBeUndefined();
      expect(app.data.sessions.size).toBe(0);
      expect(codes()).toEqual([['KEY-01', undefined]]);
    });

    it('never goes to another service than the one that gave it', () => {
      const box = new mailboxWorld.TestBox();
      const session = { accountId: app.admin.accountId, tokenHash: 'hash' };
      const sealed = new RefreshTokens(box, SERVICE).seal(
        { token: app.tokens.newToken(), subject: 'ada' },
        session,
      );
      const other = new RefreshTokens(box, 'https://other.example.org/');
      expect(other.open(sealed, session)).toBeUndefined();
      expect(new RefreshTokens(box, SERVICE).open(sealed, session)).toMatchObject({
        subject: 'ada',
      });
    });

    it.each<[string, (token: Secret, id: AccountId) => Promise<unknown>]>([
      ['signs out', (token) => sessions.end(token)],
      ['signs out everywhere', (_token, id) => sessions.endAll(id)],
      ['has their account disabled', (_token, id) => app.accounts.disable(app.admin, id)],
      [
        'stays away for a week',
        async () => {
          await pass(7 * 24 * HOUR);
          await sessions.removeEnded();
        },
      ],
      [
        'came through a service that is not in the settings any more',
        () =>
          app
            .sessionsWith(DEFAULT_SESSION_LIMITS, { password: true, service: undefined })
            .removeEnded(),
      ],
    ])('is gone when the person %s', async (_what, end) => {
      await anotherAdmin();
      const token = await signIn();
      const id = rowOf(token)?.accountId;
      expect(inspect(app.data.sessions)).toContain('sealed-');
      if (id !== undefined) await end(token, id);
      expect(inspect(app.data, { depth: Infinity })).not.toContain('sealed-');
    });
  });

  it('is not what one with a password is, which nobody asks about', async () => {
    const id = await app.addAccount('ben@example.org');
    const token = await sessions.start(id, 'local');
    app.service.asksFailWith = 'denied';
    for (let day = 0; day < 29; day += 1) {
      await pass(24 * HOUR);
      expect(token && (await role(token))).toBe('user');
    }
    expect(questions()).toBe(0);
  });

  it('lets nobody in when the app has nothing to ask the service with', async () => {
    const token = await signIn();
    const { sessionRepository: repository, tokens, ids, clock, logger } = app;
    const SessionsOf = sessions.constructor as typeof Sessions;
    const without = new SessionsOf({
      ...{ repository, tokens, ids, clock, logger, ways: BOTH_WAYS },
      ...{ limits: DEFAULT_SESSION_LIMITS, service: undefined },
    });
    expect(await without.find(token)).toBeUndefined();
  });

  it('does not keep a stop of the app waiting, and nothing is written after it', async () => {
    const { asks, sessions: mine } = process();
    const token = await signIn();
    await pass(15 * MINUTE);
    const answer = hang();
    const used = mine.find(token);
    await pass(0);
    const { askedAt, answeredAt, refreshToken } = rowOf(token) ?? {};
    expect(askedAt).toBeDefined();
    const stopped = asks.stop();
    await pass(SECOND);
    await stopped;
    answer();
    await pass(2 * SECOND);
    expect((await used)?.role).toBe('admin');
    expect(rowOf(token)).toMatchObject({ askedAt, answeredAt, refreshToken });
    // With nothing going on, it is over at once.
    await process().asks.stop();
  });

  it.each([0, -1, 1.5, NaN, Infinity, HOUR])(
    'cannot be asked about every %s ms',
    (askAgainAfterMs) => {
      expect(() => app.serviceSessionsWith(RULES, { askAgainAfterMs })).toThrow(RangeError);
    },
  );
});
