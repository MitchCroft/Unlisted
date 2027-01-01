import { inspect } from 'node:util';
import {
  describeError,
  Secret,
  SERVICE_SIGN_IN_PROBLEMS,
  ServiceSignInError,
  type ExternalIdentity,
  type ServiceAnswer,
  type ServiceAuthProvider,
  type StartedLogin,
} from '@unlisted/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

/** What the suite needs from one way to sign in, with something that stands in for the service. */
export interface ServiceSignInHarness {
  readonly provider: ServiceAuthProvider;
  /** From now on this is who signs in at the service, and what it says about them. */
  signsIn(person: ExternalIdentity): void;
  /** The address of the service, as it stands in the settings. */
  readonly issuer: string;
  /** What the browser does: it goes there, and comes back with these fields. */
  visit(redirectUrl: string): Promise<Readonly<Record<string, string>>>;
  /**
   * From now on, what the service signs for the login has nothing in it about the person. Until then, it has all that
   * `signsIn` was given.
   */
  keepDetailsOutOfProof(): void;
  /** From now on the service says no to everybody, and repeats what it knows about them. */
  refuse(): void;
  /** From now on no refresh token works that the service has given out. */
  takeBackRefreshTokens(): void;
  /** From now on the service refuses a login that asks for a refresh token. */
  refuseRefresh(): void;
  /** The service is not there any more. */
  disappear(): Promise<void>;
  /** All that nobody else may know, as far as it was used: secrets of the app, codes, tokens. */
  secrets(): readonly string[];
  close(): Promise<void>;
}

/** What `work` throws, which has to be something that the log may have. */
export async function refusalOf(work: Promise<unknown>): Promise<ServiceSignInError> {
  const thrown = await work.then(
    () => undefined,
    (error: unknown) => error,
  );
  if (!(thrown instanceof ServiceSignInError)) {
    throw new Error(`Expected a ServiceSignInError, got ${inspect(thrown)}`);
  }
  return thrown;
}

/** Everything that somebody can find out about an error, in the log or by looking into it. */
export const allOf = (error: ServiceSignInError): string =>
  [
    inspect(error, { depth: Infinity, showHidden: true }),
    JSON.stringify(describeError(error)),
    JSON.stringify(error),
    String(error.stack),
  ].join('\n');

/** The behaviour that every `ServiceAuthProvider` must have, whether a fake or a real one. */
export function describeServiceSignInContract(
  name: string,
  create: () => Promise<ServiceSignInHarness>,
): void {
  describe(`[oidc-login] ServiceAuthProvider: ${name}`, () => {
    let its: ServiceSignInHarness;
    const ada = (): ExternalIdentity => ({
      issuer: its.issuer,
      subject: 'person-7',
      email: 'ada@example.org',
      emailVerified: true,
      displayName: 'Ada Example',
      groups: ['household', 'admins'],
    });

    beforeEach(async () => {
      its = await create();
      its.signsIn(ada());
    });
    afterEach(() => its.close());

    const visit = async ({ login, redirectUrl }: StartedLogin): Promise<ServiceAnswer> => ({
      login,
      returned: await its.visit(redirectUrl),
    });

    it('says who signed in at the service', async () => {
      expect(its.provider.kind).toBe('service');
      const answer = await visit(await its.provider.startLogin());
      expect((await its.provider.completeLogin(answer)).who).toEqual(ada());
    });

    it.each<[string, Partial<ExternalIdentity>]>([
      ['an address that is not verified', { emailVerified: false }],
      ['no groups', { groups: [] }],
      ['an answer that does not say which groups', { groups: undefined }],
    ])('passes on %s', async (_what, difference) => {
      const person = { ...ada(), ...difference };
      its.signsIn(person);
      const answer = await visit(await its.provider.startLogin());
      expect((await its.provider.completeLogin(answer)).who).toStrictEqual(person);
    });

    it('[own-password] says how long ago they signed in there', async () => {
      const answer = await visit(await its.provider.startLogin({ fresh: true }));
      expect((await its.provider.completeLogin(answer)).signedInAgoMs).toBe(0);
    });

    it('finishes each login once', async () => {
      const answer = await visit(await its.provider.startLogin());
      await its.provider.completeLogin(answer);
      const again = await refusalOf(its.provider.completeLogin(answer));
      expect(again.problem).toBe('login-unknown');
    });

    it('finishes a login once also when the answer comes twice at the same moment', async () => {
      const answer = await visit(await its.provider.startLogin());
      const both = await Promise.allSettled([
        its.provider.completeLogin(answer),
        its.provider.completeLogin(answer),
      ]);
      expect(both.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    });

    it('keeps two logins at the same time apart', async () => {
      const first = await its.provider.startLogin();
      const second = await its.provider.startLogin();
      expect(second.login.reveal()).not.toBe(first.login.reveal());
      expect(second.redirectUrl).not.toBe(first.redirectUrl);
      const hers = await visit(first);
      const ben = { ...ada(), subject: 'person-8', email: 'ben@example.org' };
      its.signsIn(ben);
      const his = await visit(second);
      const swapped = { login: hers.login, returned: his.returned };
      expect((await refusalOf(its.provider.completeLogin(swapped))).problem).toBe('another-login');
      expect((await its.provider.completeLogin(his)).who).toEqual(ben);
    });

    it('refuses an answer without the login that this browser began', async () => {
      const { returned, login } = await visit(await its.provider.startLogin());
      for (const other of [undefined, new Secret('made-up')]) {
        const refused = await refusalOf(its.provider.completeLogin({ login: other, returned }));
        expect(refused.problem).toBe('login-unknown');
      }
      // Nobody else can take the login away from the browser that began it.
      expect((await its.provider.completeLogin({ login, returned })).who).toEqual(ada());
    });

    describe('asked again about somebody who is signed in', () => {
      const signIn = async (): Promise<Secret> => {
        const answer = await visit(await its.provider.startLogin());
        const { refreshToken } = await its.provider.completeLogin(answer);
        if (refreshToken === undefined) throw new Error('It gave no refresh token');
        return refreshToken;
      };

      it('says what is so now, and gives what to ask with the next time', async () => {
        let token = await signIn();
        for (const groups of [['household'], [], undefined, ['admins']]) {
          const person = { ...ada(), groups, emailVerified: groups === undefined };
          its.signsIn(person);
          const { who, refreshToken } = await its.provider.askAgain(token, 'person-7');
          expect(who).toStrictEqual(person);
          if (refreshToken === undefined) throw new Error('It gave no other refresh token');
          expect(refreshToken.reveal()).not.toBe(token.reveal());
          token = refreshToken;
        }
      });

      it('refuses what was used, was taken back or is made up', async () => {
        const token = await signIn();
        await its.provider.askAgain(token, 'person-7');
        const other = await signIn();
        its.takeBackRefreshTokens();
        for (const one of [token, other, new Secret('made-up')]) {
          const refused = await refusalOf(its.provider.askAgain(one, 'person-7'));
          expect(refused.problem).toBe('refresh-refused');
        }
      });

      it('never says something about somebody else', async () => {
        const token = await signIn();
        its.signsIn({ ...ada(), subject: 'person-8' });
        const { who } = await its.provider.askAgain(token, 'person-7');
        expect(who).toBeInstanceOf(ServiceSignInError);
        expect(who).toMatchObject({ problem: 'another-person' });
      });

      it('has no secret in an error', async () => {
        const token = await signIn();
        its.takeBackRefreshTokens();
        const errors = [await refusalOf(its.provider.askAgain(token, 'person-7'))];
        await its.disappear();
        errors.push(await refusalOf(its.provider.askAgain(token, 'person-7')));
        const secrets = [...its.secrets(), token.reveal()].filter((text) => text.length > 3);
        for (const error of errors) {
          const all = allOf(error);
          expect(secrets.filter((secret) => all.includes(secret))).toEqual([]);
        }
      });
    });

    it('can do without a refresh token when the service refuses a login for it', async () => {
      its.refuseRefresh();
      const answer = await visit(await its.provider.startLogin());
      const refused = await refusalOf(its.provider.completeLogin(answer));
      expect(refused.problem).toBe('refresh-not-given');
      const without = await visit(await its.provider.startLogin({ withoutRefresh: true }));
      expect(await its.provider.completeLogin(without)).toEqual({
        who: ada(),
        proof: undefined,
        refreshToken: undefined,
        signedInAgoMs: 0,
      });
    });

    it('does not have in the address what the cookie is for', async () => {
      const { redirectUrl, login } = await its.provider.startLogin();
      expect(redirectUrl).not.toContain(login.reveal());
    });

    it('refuses an answer in which something was changed or is missing', async () => {
      const names = Object.keys((await visit(await its.provider.startLogin())).returned);
      expect(names).not.toEqual([]);
      for (const name of names) {
        for (const value of ['made-up', undefined]) {
          const { login, returned } = await visit(await its.provider.startLogin());
          const changed = Object.fromEntries(
            Object.entries({ ...returned, [name]: value }).filter(
              (field): field is [string, string] => field[1] !== undefined,
            ),
          );
          await refusalOf(its.provider.completeLogin({ login, returned: changed }));
        }
      }
    });

    it('says that the service said no, and nothing else', async () => {
      its.refuse();
      const answer = await visit(await its.provider.startLogin());
      const refused = await refusalOf(its.provider.completeLogin(answer));
      expect(refused.problem).toBe('denied');
      expect(allOf(refused)).not.toContain('ada@example.org');
    });

    it('[oidc-sign-out] gives no proof that says something about the person', async () => {
      const proof = async () =>
        (await its.provider.completeLogin(await visit(await its.provider.startLogin()))).proof;
      expect(await proof()).toBeUndefined();
      its.keepDetailsOutOfProof();
      expect(await proof()).toBeInstanceOf(Secret);
    });

    it('[oidc-sign-out] says where, and asks for the way back only with the proof', async () => {
      its.keepDetailsOutOfProof();
      const { proof } = await its.provider.completeLogin(
        await visit(await its.provider.startLogin()),
      );
      if (proof === undefined) throw new Error('There is no proof');
      const [first, second] = [
        await its.provider.signOutAddress(proof),
        await its.provider.signOutAddress(proof),
      ];
      const stateIn = (address = '') => new URL(address).searchParams.get('state');
      expect(first?.sentBackWith).toBeTruthy();
      expect(stateIn(first?.redirectUrl)).toBe(first?.sentBackWith);
      expect(first?.redirectUrl).toContain(proof.reveal());
      // So nobody can write into a link what shows that the service has sent somebody back.
      expect(second?.sentBackWith).not.toBe(first?.sentBackWith);
      const without = await its.provider.signOutAddress(undefined);
      expect(without?.sentBackWith).toBeUndefined();
      expect(stateIn(without?.redirectUrl)).toBeNull();
    });

    it('has one of the known words and no secret in each error', async () => {
      const errors: ServiceSignInError[] = [];
      const fail = async (answer: ServiceAnswer): Promise<void> => {
        errors.push(await refusalOf(its.provider.completeLogin(answer)));
      };
      const answer = await visit(await its.provider.startLogin());
      await its.provider.completeLogin(answer);
      await fail(answer);
      const changed = await visit(await its.provider.startLogin());
      await fail({
        ...changed,
        returned: Object.fromEntries(
          Object.entries(changed.returned).map(([field, value]) => [field, `${value}x`]),
        ),
      });
      its.refuse();
      const last = await visit(await its.provider.startLogin());
      await fail(last);
      await its.disappear();
      const gone = its.provider.startLogin().then(visit).then(fail);
      await gone.catch(async () => {
        errors.push(await refusalOf(gone));
      });

      const secrets = [
        ...its.secrets(),
        ...[answer, changed, last].flatMap(({ login, returned }) => [
          login?.reveal() ?? '',
          ...Object.values(returned),
        ]),
      ].filter((text) => text.length > 3);
      expect(secrets).not.toEqual([]);
      for (const error of errors) {
        expect(SERVICE_SIGN_IN_PROBLEMS).toContain(error.problem);
        expect(error.cause).toBeUndefined();
        const all = allOf(error);
        for (const secret of secrets) expect(all.includes(secret)).toBe(false);
      }
    });
  });
}
