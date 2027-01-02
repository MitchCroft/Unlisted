import { SERVICE, SignInSetup, type FakeServiceAuthProvider } from '@unlisted/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Secret } from '../../credentials/secret.js';
import {
  SERVICE_SIGN_IN_PROBLEMS,
  ServiceSignInError,
  type ServiceSignInProblem,
  type StartedLogin,
} from '../../ports/auth-provider.js';
import type { ServiceRules } from './service-rules.js';
import {
  LOGINS,
  TRIES_WITHOUT_ACCOUNT,
  problemCodeOfService,
  type Begun,
  type ServiceSignIn,
  type ServiceSignInResult,
} from './service-sign-in.js';
import type { ServiceSignOut } from './service-sign-out.js';
import { LOOK_EVERY_MS, type SignOutProofs } from './sign-out-proofs.js';

/** All data is synthetic. */
const HERE = '192.0.2.1';
const MINUTE = 60_000;

describe('signing in through the service', () => {
  let app: SignInSetup;
  let provider: FakeServiceAuthProvider;
  let signOut: ServiceSignOut;
  let proofs: SignOutProofs;
  let signIn: ServiceSignIn;

  const withRules = (rules: Partial<ServiceRules>): ServiceSignIn => {
    const all = app.serviceWith(provider, rules);
    ({ signOut, proofs } = all);
    return all.signIn;
  };
  beforeEach(() => {
    app = new SignInSetup();
    provider = app.service;
    signIn = withRules({});
  });

  const began = (begun: Begun): StartedLogin => {
    if (!begun.ok) throw new Error(`refused: ${begun.reason}`);
    return begun;
  };
  /** A whole login, with what the browser had before. */
  const comeIn = async (from = HERE, session?: Secret): Promise<ServiceSignInResult> => {
    const { redirectUrl, login } = began(await signIn.begin(from));
    return signIn.finish({ login, returned: provider.visit(redirectUrl), from, session });
  };
  const person = (more: Partial<FakeServiceAuthProvider['person']>): void => {
    provider.person = { ...provider.person, ...more };
  };

  describe('[oidc-login] somebody who may come in', () => {
    it('gets a new session, each time another one', async () => {
      const first = await comeIn();
      if (!first.ok) throw new Error(first.outcome);
      const who = await app.sessions.find(first.token);
      expect(who).toMatchObject({ role: 'user', method: 'service' });
      const second = await comeIn(HERE, first.token);
      if (!second.ok) throw new Error(second.outcome);
      expect(second.token.reveal()).not.toBe(first.token.reveal());
      expect(await app.sessions.find(second.token)).toEqual(who);
      // It took the place of the first one.
      expect(await app.sessions.find(first.token)).toBeUndefined();
      expect(app.data.accounts.size).toBe(1);
      expect(app.data.entries.map(({ action }) => action)).toEqual([
        'account-added',
        'login-with-service',
        'login-with-service',
      ]);
    });

    it('signs out at the service with the proof of their own login', async () => {
      const first = await comeIn();
      const other = await comeIn();
      if (!first.ok || !other.ok) throw new Error('They were not signed in');
      const again = await comeIn(HERE, other.token);
      if (!again.ok) throw new Error(again.outcome);
      const proofOf = async (session: Secret) => {
        const { redirectUrl = '' } = (await signOut.addressFor(session)) ?? {};
        return new URL(redirectUrl).searchParams.get('proof');
      };
      expect(await proofOf(first.token)).toBe('proof-1');
      expect(await proofOf(again.token)).toBe('proof-3');
      // That session ended when the browser signed in again.
      await app.timers.advance(LOOK_EVERY_MS);
      expect(await proofOf(other.token)).toBeNull();
    });

    it('has nothing kept for it when the login gives no proof', async () => {
      provider.givesProof = false;
      const result = await comeIn();
      if (!result.ok) throw new Error(result.outcome);
      expect(proofs.size).toBe(0);
      expect(await signOut.addressFor(result.token)).toEqual({
        redirectUrl: `${SERVICE}sign-out`,
        sentBackWith: undefined,
      });
    });

    it('is told apart when they become an admin with it', async () => {
      signIn = withRules({ adminGroup: 'admins' });
      const isNewAdmin = async (subject: string, groups: readonly string[]) => {
        person({ subject, email: `${subject}@example.org`, groups });
        const result = await comeIn();
        return result.ok && result.isNewAdmin;
      };
      expect(await isNewAdmin('ann', ['admins'])).toBe(true);
      expect(await isNewAdmin('ann', ['admins'])).toBe(false);
      expect(await isNewAdmin('ben', [])).toBe(false);
      expect(await isNewAdmin('ben', ['admins'])).toBe(true);
    });
  });

  describe('[oidc-login] what the page gets to know about a refusal', () => {
    const outcomeOf = async (rules: Partial<ServiceRules>): Promise<string> => {
      signIn = withRules(rules);
      const result = await comeIn();
      return result.ok ? 'in' : result.outcome;
    };

    it('is the same for everything that the person cannot change', async () => {
      const group = { userGroup: 'users' };
      person({ groups: ['staff'] });
      expect(await outcomeOf(group)).toBe('no-access');
      person({ groups: undefined });
      expect(await outcomeOf(group)).toBe('no-access');
      person({ groups: ['users'] });
      expect(await outcomeOf(group)).toBe('in');
      const [id] = app.data.accounts.keys();
      if (id === undefined) throw new Error('There is no account');
      await app.accounts.disable(app.admin, id);
      expect(await outcomeOf(group)).toBe('no-access');
      expect(app.data.sessions.size).toBe(0);
    });

    it('is the same for everybody who has no account and gets none', async () => {
      expect(await outcomeOf({ automaticAccounts: false })).toBe('no-account');
      expect(await outcomeOf({ allowedDomains: ['club.example'] })).toBe('no-account');
      person({ emailVerified: false });
      expect(await outcomeOf({ allowedDomains: ['example.org'] })).toBe('no-account');
      expect(app.data.accounts.size).toBe(0);
    });

    it('does not say whether the account with their address has a password', async () => {
      await app.addAccount('ada@example.org');
      expect(await outcomeOf({})).toBe('address-taken');
      person({ email: 'bea@example.org' });
      expect(await outcomeOf({})).toBe('in');
      person({ subject: 'person-8' });
      expect(await outcomeOf({})).toBe('address-taken');
    });

    it.each([{ email: 'no address' }, { subject: 'a\u0000b' }])(
      'is that the service is at fault for %j',
      async (wrong) => {
        person(wrong);
        expect(await outcomeOf({})).toBe('not-possible');
      },
    );
  });

  describe('[oidc-login] what goes wrong at the service', () => {
    const OUTCOMES: Partial<Record<ServiceSignInProblem, string>> = {
      'login-unknown': 'again',
      'another-login': 'again',
      denied: 'denied',
    };

    // The one that is left out is no failure: another login begins at once, see below.
    it.each(SERVICE_SIGN_IN_PROBLEMS.filter((problem) => problem !== 'refresh-not-given'))(
      'is in the log with a code, and the page gets to know little: %s',
      async (problem) => {
        provider.failsWith = problem;
        const outcome = OUTCOMES[problem] ?? 'not-possible';
        expect(await comeIn()).toEqual({ ok: false, outcome });
        expect(await comeIn()).toEqual({ ok: false, outcome });
        const { logger, timers } = app;
        // Once an hour, because strangers can bring some of them about.
        expect(logger.entries).toEqual([
          {
            level: 'warn',
            message: expect.stringMatching(/once an hour/) as string,
            fields: { problem, problemCode: expect.stringMatching(/^SIGNIN-\d\d$/) as string },
          },
        ]);
        await timers.advance(60 * MINUTE);
        await comeIn();
        expect(logger.entries).toHaveLength(2);
        expect(app.data.accounts.size + app.data.sessions.size).toBe(0);
      },
    );

    it.each([
      ['no-answer', 'SIGNIN-07'],
      ['not-encrypted', 'SIGNIN-08'],
      ['another-issuer', 'SIGNIN-09'],
      ['client-refused', 'SIGNIN-10'],
      ['proof-time', 'SIGNIN-11'],
      ['denied', 'SIGNIN-12'],
      ['another-login', 'SIGNIN-13'],
    ] as const)('has one code for all that is solved in the same way: %s', (problem, code) => {
      expect(problemCodeOfService(problem)).toBe(code);
    });

    it('is logged with its code, and with what the service calls itself', async () => {
      const named = 'https://other.example.org/';
      const fails = vi.spyOn(provider, 'startLogin');
      fails.mockRejectedValue(new ServiceSignInError('another-issuer', undefined, named));
      // Nothing of it for whoever tries to sign in.
      expect(await signIn.begin(HERE)).toEqual({ ok: false, reason: 'not-possible' });
      fails.mockRejectedValue(new ServiceSignInError('not-reached', 'ECONNREFUSED'));
      expect(await signIn.begin(HERE)).toEqual({ ok: false, reason: 'not-possible' });
      expect(app.logger.entries.map(({ fields }) => fields)).toEqual([
        { problem: 'another-issuer', problemCode: 'SIGNIN-09', namedIssuer: named },
        { problem: 'not-reached', problemCode: 'SIGNIN-07', code: 'ECONNREFUSED' },
      ]);
    });

    it('is passed on when the app itself is at fault', async () => {
      const { redirectUrl, login } = began(await signIn.begin(HERE));
      vi.spyOn(app.serviceAccountRepository, 'signIn').mockRejectedValue(new Error('made-up'));
      const returned = provider.visit(redirectUrl);
      await expect(
        signIn.finish({ login, returned, from: HERE, session: undefined }),
      ).rejects.toThrow('made-up');
    });
  });

  describe('[oidc-login] a service that refuses a login with a refresh token', () => {
    it('is asked without one at once, and the person comes in', async () => {
      provider.refusesRefresh = true;
      const refused = await comeIn();
      if (refused.ok || refused.outcome !== 'begin-again') throw new Error('It did not begin');
      const { login, redirectUrl } = refused.begun;
      const returned = provider.visit(redirectUrl);
      const result = await signIn.finish({ login, returned, from: HERE, session: undefined });
      expect(result).toMatchObject({ ok: true });
      expect([...app.data.sessions.values()]).toEqual([
        expect.not.objectContaining({ refreshToken: expect.anything() as unknown }),
      ]);
      // The first one says that it was refused, and the second one what follows from it.
      expect(app.logger.entries.map(({ fields }) => fields)).toEqual([
        { problemCode: 'SIGNIN-14', problem: 'refresh-not-given' },
        { problemCode: 'SIGNIN-14' },
      ]);
    });

    it('has every other word that it uses for it in the log, also within the hour', async () => {
      const completes = vi.spyOn(provider, 'completeLogin');
      for (const code of ['NOT_ALLOWED', 'INVALID_GRANT', 'NOT_ALLOWED', undefined]) {
        completes.mockRejectedValueOnce(new ServiceSignInError('refresh-not-given', code));
        expect(await comeIn()).toMatchObject({ ok: false, outcome: 'begin-again' });
      }
      expect(app.logger.entries.map(({ fields }) => fields['code'])).toEqual([
        'NOT_ALLOWED',
        'INVALID_GRANT',
        undefined,
      ]);
    });

    it('can be at fault for the second one too', async () => {
      provider.refusesRefresh = true;
      const { redirectUrl, login } = began(await signIn.begin(HERE));
      const returned = provider.visit(redirectUrl);
      vi.spyOn(provider, 'startLogin').mockRejectedValue(new ServiceSignInError('not-reached'));
      expect(await signIn.finish({ login, returned, from: HERE, session: undefined })).toEqual({
        ok: false,
        outcome: 'not-possible',
      });
      expect(app.logger.entries.map(({ fields }) => fields['problemCode'])).toEqual([
        'SIGNIN-14',
        'SIGNIN-07',
      ]);
    });
  });

  describe('[abuse-limits] how often somebody can begin', () => {
    const begins = async (times: number, from = HERE): Promise<readonly boolean[]> => {
      const answers: boolean[] = [];
      for (let index = 0; index < times; index += 1) answers.push((await signIn.begin(from)).ok);
      return answers;
    };

    it('is limited for each visitor, and one comes back after a while', async () => {
      expect(await begins(LOGINS.perVisitor)).not.toContain(false);
      const seconds = LOGINS.inMs / LOGINS.perVisitor / 1000;
      expect(await signIn.begin(HERE)).toEqual({ ok: false, reason: 'wait', seconds });
      // One home has very many of these.
      expect(await begins(1, `::ffff:${HERE}`)).toEqual([false]);
      expect(await begins(1, '192.0.2.2')).toEqual([true]);
      await app.timers.advance(seconds * 1000);
      expect(await begins(2)).toEqual([true, false]);
    });

    it('counts those that fail too, so that nobody can make the app ask again and again', async () => {
      const asks = vi.spyOn(provider, 'startLogin');
      asks.mockRejectedValue(new ServiceSignInError('not-reached'));
      await begins(LOGINS.perVisitor + 5);
      expect(asks).toHaveBeenCalledTimes(LOGINS.perVisitor);
    });

    it('does not count those who came in', async () => {
      for (let index = 0; index < LOGINS.perVisitor + 5; index += 1) {
        expect(await comeIn()).toMatchObject({ ok: true });
      }
    });

    it('limits how often one person can find out who has an account', async () => {
      await app.addAccount('ada@example.org');
      const outcomes: string[] = [];
      for (let index = 0; index < TRIES_WITHOUT_ACCOUNT.tries + 2; index += 1) {
        // From elsewhere each time.
        const result = await comeIn(`192.0.2.${String(index)}`);
        outcomes.push(result.ok ? 'in' : result.outcome);
      }
      const { tries } = TRIES_WITHOUT_ACCOUNT;
      expect(outcomes).toEqual([...Array<string>(tries).fill('address-taken'), 'wait', 'wait']);
      // Nothing is looked at then, so the answer says nothing about the address.
      person({ email: 'free@example.org' });
      expect(await comeIn()).toEqual({ ok: false, outcome: 'wait' });
      // Nobody else waits for that.
      person({ subject: 'person-8' });
      expect(await comeIn()).toMatchObject({ ok: true });
    });

    it('does not count what went wrong in the app itself', async () => {
      const fails = vi.spyOn(app.serviceAccountRepository, 'signIn');
      fails.mockRejectedValue(new Error('made-up'));
      for (let index = 0; index < TRIES_WITHOUT_ACCOUNT.tries + 2; index += 1) {
        await expect(comeIn(`192.0.2.${String(index)}`)).rejects.toThrow('made-up');
      }
      fails.mockRestore();
      expect(await comeIn()).toMatchObject({ ok: true });
    });

    it('never keeps somebody waiting who has an account', async () => {
      for (let index = 0; index < TRIES_WITHOUT_ACCOUNT.tries + 2; index += 1) {
        expect(await comeIn(`192.0.2.${String(index)}`)).toMatchObject({ ok: true });
      }
    });
  });

  it('[oidc-login] uses a login up, whether it works or not', async () => {
    const { redirectUrl, login } = began(await signIn.begin(HERE));
    const answer = { login, returned: provider.visit(redirectUrl), from: HERE, session: undefined };
    expect(await signIn.finish(answer)).toMatchObject({ ok: true });
    expect(await signIn.finish(answer)).toEqual({ ok: false, outcome: 'again' });
    const without = { ...answer, login: undefined };
    expect(await signIn.finish(without)).toEqual({ ok: false, outcome: 'again' });
    expect(app.data.sessions.size).toBe(1);
  });
});
