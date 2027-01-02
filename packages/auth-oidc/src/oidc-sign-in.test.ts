import { inspect } from 'node:util';
import { SERVICE_LOGIN_MS, Secret, type FinishedLogin } from '@unlisted/core';
import { FakeTokenGenerator, sendJson } from '@unlisted/testing';
import { allOf, refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DESCRIPTION_LIMIT_MS, OidcSignIn } from './oidc-sign-in.js';
import { MOST_OPEN_LOGINS } from './open-logins.js';
import { setUp, settingsFor, type Setup } from './sign-in-setup.test-helper.js';

let its: Setup;
const start = async (...options: Parameters<typeof setUp>): Promise<Setup> => {
  its = await setUp(...options);
  return its;
};
afterEach(() => its.service.stop());

const inSeconds = (seconds: number): number => Math.floor(Date.now() / 1000) + seconds;
const problemOf = async (work: Promise<unknown>): Promise<string> =>
  (await refusalOf(work)).problem;

describe('[oidc-login] a login', () => {
  it('asks for a code with PKCE, and returns who it is', async () => {
    const { service, provider } = await start();
    const { redirectUrl } = await provider.startLogin();
    const asked = new URL(redirectUrl);
    expect(`${asked.origin}${asked.pathname}`).toBe(service.addressOf('/authorize'));
    expect(Object.fromEntries(asked.searchParams)).toEqual({
      response_type: 'code',
      client_id: service.clientId,
      redirect_uri: service.redirectUri,
      scope: 'openid profile email offline_access',
      state: expect.any(String) as unknown,
      nonce: expect.any(String) as unknown,
      code_challenge: expect.stringMatching(/^[\w-]{43}$/) as unknown,
      code_challenge_method: 'S256',
    });
    expect(await its.signIn()).toStrictEqual({
      issuer: service.issuer,
      subject: 'person-7',
      email: 'ada@example.org',
      emailVerified: true,
      displayName: 'Ada Example',
      groups: undefined,
    });
  });

  it('[account-link] asks for a fresh sign-in only when it is told to', async () => {
    const { provider } = await start();
    const promptOf = async (...how: Parameters<OidcSignIn['startLogin']>) =>
      new URL((await provider.startLogin(...how)).redirectUrl).searchParams.get('prompt');
    expect(await promptOf()).toBeNull();
    expect(await promptOf({ fresh: false })).toBeNull();
    expect(await promptOf({ fresh: true })).toBe('login');
  });

  it('[own-password] also says how old the last sign-in may be, so that the service says when it was', async () => {
    const { provider } = await start();
    const ageOf = async (...how: Parameters<OidcSignIn['startLogin']>) =>
      new URL((await provider.startLogin(...how)).redirectUrl).searchParams.get('max_age');
    expect(await ageOf()).toBeNull();
    expect(await ageOf({ fresh: true })).toBe('60');
  });

  it('[account-link] asks for no refresh token when it is told so, also when the scope is set', async () => {
    const scopes = ['openid', 'offline_access', 'email'];
    const { provider } = await start({ settings: { scopes } });
    const scopeOf = async (...how: Parameters<OidcSignIn['startLogin']>) =>
      new URL((await provider.startLogin(...how)).redirectUrl).searchParams.get('scope');
    expect(await scopeOf()).toBe('openid offline_access email');
    expect(await scopeOf({ withoutRefresh: true, fresh: true })).toBe('openid email');
  });

  it('does not give away the verifier, the cookie or the client secret in the address', async () => {
    const { service, provider, tokens } = await start();
    const { redirectUrl } = await provider.startLogin();
    const inAddress = tokens.filter((token) => redirectUrl.includes(token.reveal()));
    // The state and the nonce.
    expect(tokens).toHaveLength(4);
    expect(inAddress).toHaveLength(2);
    expect(decodeURIComponent(redirectUrl.replaceAll('+', ' '))).not.toContain(
      service.clientSecret,
    );
  });

  it('keeps the query that the address of the service has already', async () => {
    const { service, provider } = await start();
    service.metadata = { authorization_endpoint: `${service.addressOf('/authorize')}?brand=home` };
    const { redirectUrl } = await provider.startLogin();
    expect(new URL(redirectUrl).searchParams.get('brand')).toBe('home');
  });

  it('asks for what is set, and always for openid', async () => {
    const scopes = ['email', 'groups'];
    const { provider } = await start({ settings: { scopes } });
    const { redirectUrl } = await provider.startLogin();
    expect(new URL(redirectUrl).searchParams.get('scope')).toBe(
      'openid email groups offline_access',
    );
  });

  it.each([
    ['as the service likes it best', ['client_secret_post', 'client_secret_basic'], undefined],
    ['in the header if it does not say', undefined, undefined],
    ['in the form if it takes nothing else', ['private_key_jwt', 'client_secret_post'], undefined],
    ['as it is set', ['client_secret_basic'], 'form' as const],
  ])('sends the client secret %s', async (_how, methods, secretIn) => {
    const { service } = await start({ settings: secretIn === undefined ? {} : { secretIn } });
    service.metadata = { token_endpoint_auth_methods_supported: methods };
    await its.signIn();
    const isInHeader = secretIn !== 'form' && methods?.includes('client_secret_basic') !== false;
    expect(service.headersAt('/token').authorization !== undefined).toBe(isInHeader);
  });

  it('refuses a service that takes a secret in no way that the app has', async () => {
    const { service } = await start();
    service.metadata = { token_endpoint_auth_methods_supported: ['private_key_jwt'] };
    expect(await problemOf(its.signIn())).toBe('nothing-in-common');
    expect(service.asked).not.toContain('/token');
  });

  it.each(['client', 'secret'])('says that the service does not know the %s', async (what) => {
    const other = what === 'client' ? { clientId: 'x' } : { clientSecret: new Secret('wrong one') };
    for (const secretIn of ['header', 'form'] as const) {
      const { service, provider } = await start({ settings: { ...other, secretIn } });
      const { login, redirectUrl } = await provider.startLogin();
      const asRegistered = new URL(redirectUrl);
      asRegistered.searchParams.set('client_id', service.clientId);
      const returned = service.visit(asRegistered.href);
      expect(await problemOf(provider.completeLogin({ login, returned }))).toBe('client-refused');
      await service.stop();
    }
  });
});

describe('[oidc-login] an answer that belongs to another login', () => {
  it.each([
    ['another state', 'made-up'],
    ['no state', undefined],
    ['an empty state', ''],
  ])('is refused with %s, and the service is not asked', async (_what, state) => {
    const { provider, service } = await start();
    const { login, returned } = await its.begin();
    const { state: _own, ...rest } = returned;
    const changed = { ...rest, ...(state === undefined ? {} : { state }) };
    const refused = await refusalOf(provider.completeLogin({ login, returned: changed }));
    expect(refused.problem).toBe('another-login');
    expect(service.asked).not.toContain('/token');
    // Nobody can try one state after the other.
    expect(await problemOf(provider.completeLogin({ login, returned }))).toBe('login-unknown');
  });

  it('is refused when its time is over', async () => {
    const { provider, timers } = await start();
    const early = await its.begin();
    const late = await its.begin();
    await timers.advance(SERVICE_LOGIN_MS - 1);
    expect(await provider.completeLogin(early)).toMatchObject({ who: { subject: 'person-7' } });
    await timers.advance(1);
    expect(await problemOf(provider.completeLogin(late))).toBe('login-unknown');
  });

  it('does not fill the memory, whoever begins logins', { timeout: 30_000 }, async () => {
    const { provider, service } = await start();
    const first = await its.begin();
    const second = await its.begin();
    for (let count = 1; count < MOST_OPEN_LOGINS; count += 1) await provider.startLogin();
    expect(await problemOf(provider.completeLogin(first))).toBe('login-unknown');
    expect(await provider.completeLogin(second)).toMatchObject({ who: { subject: 'person-7' } });
    expect(service.asked.filter((path) => path.startsWith('/.well-known'))).toHaveLength(1);
  });

  it.each([
    ['another nonce', 'made-up'],
    ['no nonce', undefined],
    ['a nonce of another kind', 5],
  ])('is refused when the proof has %s', async (_what, nonce) => {
    const { service } = await start();
    service.idToken = { nonce };
    const problem = nonce === undefined ? 'answer-unusable' : 'proof-login';
    expect(await problemOf(its.signIn())).toBe(problem);
  });

  it('is refused when the code is that of another login', async () => {
    const { provider } = await start();
    for (const withoutRefresh of [true, false]) {
      const mine = await its.begin({ withoutRefresh });
      const other = await its.begin({ withoutRefresh });
      const returned = { ...mine.returned, code: other.returned['code'] ?? '' };
      // The service sees it, because the verifier does not fit the code.
      const refused = await refusalOf(provider.completeLogin({ login: mine.login, returned }));
      const problem = withoutRefresh ? 'code-refused' : 'refresh-not-given';
      expect(refused).toMatchObject({ problem, code: 'INVALID_GRANT' });
    }
  });
});

describe('[own-password] how long ago they signed in at the service', () => {
  const NOW = Math.floor(Date.now() / 1000);
  const agoWith = async (
    idToken: Readonly<Record<string, unknown>>,
    userInfo: Readonly<Record<string, unknown>> = {},
  ): Promise<FinishedLogin['signedInAgoMs']> => {
    const { service, provider } = await start();
    Object.assign(service, { idToken, userInfo });
    return (await provider.completeLogin(await its.begin({ fresh: true }))).signedInAgoMs;
  };

  it('is what the signed proof says, by the clock of the service alone', async () => {
    expect(await agoWith({ iat: NOW, auth_time: NOW - 90 })).toBe(90_000);
    // Its clock is an hour behind, and nobody can tell from here. The two times still fit together.
    expect(await agoWith({ iat: NOW - 3600, auth_time: NOW - 3602 })).toBe(2_000);
    expect(await agoWith({})).toBe(0);
  });

  it('is not known without it, and nothing else counts', async () => {
    expect(await agoWith({ auth_time: undefined })).toBeUndefined();
    expect(await agoWith({ auth_time: undefined }, { auth_time: NOW, iat: NOW })).toBeUndefined();
    expect(await agoWith({ auth_time: undefined }, { auth_time: NOW - 3600 })).toBeUndefined();
  });

  it('[account-link] makes no sense when it has not come yet, which is not the same as not known', async () => {
    // As with milliseconds in place of seconds.
    expect(await agoWith({ iat: NOW, auth_time: NOW * 1000 })).toBe('unusable');
    expect(await agoWith({ iat: NOW, auth_time: NOW + 31 })).toBe('unusable');
    // A service can have several clocks.
    expect(await agoWith({ iat: NOW, auth_time: NOW + 30 })).toBe(0);
  });

  it.each([null, 'a minute ago', -1])('is no number: %s', async (signedIn) => {
    await expect(agoWith({ auth_time: signedIn })).rejects.toMatchObject({
      problem: 'answer-unusable',
    });
  });
});

describe('[oidc-login] the service that the answer names', () => {
  const answerFrom = async (iss: string | undefined, isPromised: boolean): Promise<string> => {
    const { service, provider } = await start();
    service.metadata = { authorization_response_iss_parameter_supported: isPromised };
    const { login, returned } = await its.begin();
    const { iss: _own, ...rest } = returned;
    const named = iss === 'right' ? service.issuer : iss;
    const answer = { ...rest, ...(named === undefined ? {} : { iss: named }) };
    const result = await provider.completeLogin({ login, returned: answer }).then(
      () => 'signed in',
      () => undefined,
    );
    return result ?? (await problemOf(provider.completeLogin({ login, returned: answer })));
  };

  it.each([true, false])('may be the right one (promised: %s)', async (isPromised) => {
    expect(await answerFrom('right', isPromised)).toBe('signed in');
  });

  it.each([true, false])('may not be another one (promised: %s)', async (isPromised) => {
    const { service, provider } = await start();
    service.metadata = { authorization_response_iss_parameter_supported: isPromised };
    for (const iss of ['https://other.example.org/', service.issuer.slice(0, -1)]) {
      const { login, returned } = await its.begin();
      const answer = { login, returned: { ...returned, iss } };
      expect(await problemOf(provider.completeLogin(answer))).toBe('another-service');
    }
    expect(service.asked).not.toContain('/token');
  });

  it('may be missing only if the service does not promise to name itself', async () => {
    expect(await answerFrom(undefined, false)).toBe('signed in');
    await its.service.stop();
    const { service, provider } = await start();
    service.metadata = { authorization_response_iss_parameter_supported: true };
    for (const iss of [{}, { iss: '' }]) {
      const { login, returned } = await its.begin();
      const { iss: _own, ...rest } = returned;
      const answer = { login, returned: { ...rest, ...iss } };
      expect(await problemOf(provider.completeLogin(answer))).toBe('another-service');
    }
    expect(service.asked).not.toContain('/token');
  });
});

describe('[oidc-login] a proof', () => {
  it.each<[string, Record<string, unknown>, string]>([
    ['for another app', { aud: 'another-client' }, 'proof-audience'],
    [
      'for another app too, and not ours first',
      { aud: ['unlisted-client', 'b'] },
      'proof-audience',
    ],
    [
      'for us that was given to another app',
      { aud: ['unlisted-client', 'b'], azp: 'b' },
      'proof-audience',
    ],
    ['for nobody', { aud: undefined }, 'answer-unusable'],
    ['from another service', { iss: 'https://other.example.org/' }, 'proof-issuer'],
    ['from nobody', { iss: undefined }, 'answer-unusable'],
    ['without an end', { exp: undefined }, 'answer-unusable'],
    ['about nobody', { sub: undefined }, 'answer-unusable'],
    ['about a number', { sub: 7 }, 'answer-unusable'],
    ['about an empty text', { sub: '' }, 'claim-unusable'],
  ])('%s is refused', async (_what, idToken, problem) => {
    const { service } = await start();
    service.idToken = idToken;
    expect(await problemOf(its.signIn())).toBe(problem);
  });

  it('for two apps is accepted if it was given to ours', async () => {
    const { service } = await start();
    service.idToken = { aud: ['unlisted-client', 'b'], azp: 'unlisted-client' };
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });

  it.each<[string, () => Record<string, unknown>, boolean]>([
    ['that has just ended', () => ({ exp: inSeconds(-15) }), true],
    ['that is over', () => ({ exp: inSeconds(-45) }), false],
    ['that begins in a moment', () => ({ nbf: inSeconds(15) }), true],
    ['that begins later', () => ({ nbf: inSeconds(60) }), false],
    ['made in the future by a clock that is fast', () => ({ iat: inSeconds(3600) }), true],
  ])('%s: is the time right?', async (_what, times, isRight) => {
    const { service } = await start();
    service.idToken = times();
    if (isRight) expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
    else expect(await problemOf(its.signIn())).toBe('proof-time');
  });

  it('signed with a key that the service does not publish is refused', async () => {
    const { service } = await start();
    service.signsWithWrongKey = true;
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
  });

  it('with a changed word is refused', async () => {
    const { service } = await start();
    service.changesProof = (token) => {
      const [header = '', claims = '', signature = ''] = token.split('.');
      const text = Buffer.from(claims, 'base64url').toString().replace('person-7', 'person-8');
      return [header, Buffer.from(text).toString('base64url'), signature].join('.');
    };
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
  });

  it('with a name for the key that nobody knows is refused', async () => {
    const { service } = await start();
    await its.signIn();
    service.answersWith('/keys', (_request, response) => {
      sendJson(response, 200, { keys: [] });
    });
    service.metadata = { jwks_uri: `${service.addressOf('/keys')}?new` };
    await its.timers.advance(DESCRIPTION_LIMIT_MS);
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
  });

  it.each(['HS256', 'RS256', 'none'] as const)(
    'signed with %s, which the service did not announce, is refused',
    async (algorithm) => {
      const { service } = await start();
      service.algorithm = algorithm;
      expect(await problemOf(its.signIn())).toBe('proof-algorithm');
      expect(service.asked).not.toContain('/keys');
    },
  );

  it.each(['HS256', 'none'] as const)(
    'signed with %s is refused even if announced',
    async (alg) => {
      const { service } = await start();
      service.metadata = { id_token_signing_alg_values_supported: ['ES256', alg] };
      service.algorithm = alg;
      expect(await problemOf(its.signIn())).toBe('proof-algorithm');
    },
  );

  it('signed with RS256 is accepted if the service announces it, or announces nothing', async () => {
    const { service } = await start();
    service.algorithm = 'RS256';
    service.metadata = { id_token_signing_alg_values_supported: ['RS256'] };
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
    service.metadata = { id_token_signing_alg_values_supported: undefined };
    await its.timers.advance(DESCRIPTION_LIMIT_MS);
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });

  it('is needed: an answer without one is refused', async () => {
    const { service } = await start();
    service.answersWith('/token', (_request, response) => {
      sendJson(response, 200, { access_token: 'access-1', token_type: 'Bearer' });
    });
    expect(await problemOf(its.signIn())).toBe('answer-unusable');
  });
});

describe('[oidc-login] when the service says no', () => {
  it.each([
    ['access_denied', 'denied', undefined],
    ['invalid_request', 'service-refused', 'INVALID_REQUEST'],
    ['temporarily_unavailable', 'service-refused', 'TEMPORARILY_UNAVAILABLE'],
    ['Ada_was_here', 'service-refused', undefined],
  ])('with %s', async (word, problem, code) => {
    const { service } = await start();
    service.refusesWith = word;
    // The first one can have been refused because it asked for a refresh token (ask-again.test.ts).
    for (const [withoutRefresh, expected] of [
      [true, problem],
      [false, problem === 'denied' ? problem : 'refresh-not-given'],
    ] as const) {
      const refused = await refusalOf(its.signIn({ withoutRefresh }));
      expect([refused.problem, refused.code]).toEqual([expected, code]);
      expect(allOf(refused)).not.toMatch(/ada/i);
    }
    expect(service.asked).not.toContain('/token');
  });

  it('believes only an answer to its own question', async () => {
    const { service, provider } = await start();
    service.refusesWith = 'access_denied';
    const { login, returned } = await its.begin();
    const answer = { login, returned: { ...returned, state: 'made-up' } };
    expect(await problemOf(provider.completeLogin(answer))).toBe('another-login');
  });
});

describe('[oidc-login] what an error says', () => {
  it('has nothing in it that somebody could use', async () => {
    const { service, provider, tokens } = await start();
    const errors = [];
    const ways: (() => void)[] = [
      () => (service.idToken = { aud: 'another-client' }),
      () => (service.idToken = { exp: inSeconds(-600) }),
      () => (service.idToken = { nonce: 'made-up' }),
      () => (service.idToken = { email: 5 }),
      () => (service.signsWithWrongKey = true),
      () => {
        service.userInfo = { sub: 'person-8' };
        service.person = { sub: 'person-7', email: 'ada@example.org' };
      },
      () => {
        service.answersWith('/token', (_request, response) => {
          sendJson(response, 400, { error: 'invalid_request', error_description: service.secrets });
        });
      },
      () => {
        service.answersWith('/token', (request, response) => {
          response
            .writeHead(401, { 'www-authenticate': request.headers.authorization ?? '' })
            .end();
        });
      },
    ];
    for (const way of ways) {
      service.idToken = {};
      service.signsWithWrongKey = false;
      way();
      const answer = await its.begin();
      errors.push(await refusalOf(provider.completeLogin(answer)));
      errors.push(await refusalOf(provider.completeLogin(answer)));
    }
    const secrets = [
      ...service.secrets,
      ...tokens.map((token) => token.reveal()),
      service.clientSecret,
      encodeURIComponent(service.clientSecret),
      Buffer.from(service.clientSecret).toString('base64'),
      'ada@example.org',
      'person-7',
    ];
    expect(service.secrets.length).toBeGreaterThan(20);
    expect(new Set(errors.map(({ problem }) => problem)).size).toBeGreaterThan(6);
    for (const error of errors) {
      expect(error.namedIssuer).toBeUndefined();
      const all = allOf(error);
      expect(secrets.filter((secret) => all.includes(secret))).toEqual([]);
    }
  });

  it('has nothing about an open login in the object itself', async () => {
    const { provider, tokens, service } = await start();
    await provider.startLogin();
    const all = inspect(provider, { depth: Infinity, showHidden: true });
    for (const token of tokens) expect(all).not.toContain(token.reveal());
    expect(all).not.toContain(service.clientSecret);
  });
});

describe('[oidc-login] the description of the service', () => {
  it('is fetched once for an hour, and again after that', async () => {
    const { service, timers } = await start();
    const times = (): number => service.asked.filter((path) => path.startsWith('/.well')).length;
    await Promise.all([its.begin(), its.begin()]);
    await timers.advance(DESCRIPTION_LIMIT_MS - 1);
    await its.signIn();
    expect(times()).toBe(1);
    await timers.advance(1);
    await its.signIn();
    expect(times()).toBe(2);
  });

  it('is fetched again when it could not be read', async () => {
    const { service, provider } = await start();
    service.answersWith('/.well-known/openid-configuration', (_request, response) => {
      response.writeHead(503).end();
    });
    expect(await problemOf(provider.startLogin())).toBe('answer-unusable');
    service.answersWith('/.well-known/openid-configuration', undefined);
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });

  it('stays the same for a login that has begun', async () => {
    const { service, provider, timers } = await start();
    await provider.startLogin();
    await timers.advance(DESCRIPTION_LIMIT_MS - 1);
    const early = await its.begin();
    service.metadata = { token_endpoint: `${service.issuer}gone` };
    await timers.advance(1);
    expect(await problemOf(its.signIn())).toBe('answer-unusable');
    expect(await provider.completeLogin(early)).toMatchObject({ who: { subject: 'person-7' } });
  });

  it.each([
    ['another service', (own: string) => own.replace('unlisted', 'other')],
    ['the same without the slash', (own: string) => own.slice(0, -1)],
    ['a template for many', () => 'https://login.example.org/{tenantid}/v2.0'],
  ])('is refused if it is that of %s', async (_what, change) => {
    const { service, provider } = await start();
    const named = change(service.issuer);
    service.metadata = { issuer: named };
    // The operator has to see what to write into the settings.
    expect(await refusalOf(provider.startLogin())).toMatchObject({
      problem: 'another-issuer',
      namedIssuer: named,
    });
  });

  it('is fetched anew for a check, which fails as a login does', async () => {
    const { service, provider } = await start();
    await provider.check();
    const own = service.issuer;
    service.metadata = { issuer: own.slice(0, -1) };
    expect(await refusalOf(provider.check())).toMatchObject({
      problem: 'another-issuer',
      namedIssuer: own.slice(0, -1),
    });
    // So that somebody who signs in now gets no answer that a check has found wrong.
    expect(await problemOf(provider.startLogin())).toBe('another-issuer');
    service.metadata = {};
    await provider.check();
    const asked = service.asked.length;
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
    expect(service.asked.slice(asked)).not.toContain('/.well-known/openid-configuration');
  });

  describe('at an address without a path', () => {
    const startAt = async (
      inSettings: (origin: string) => string,
      named: (origin: string) => string,
    ): Promise<OidcSignIn> => {
      const { service, names, timers } = await start();
      const { origin } = new URL(service.issuer);
      service.metadata = { issuer: named(origin) };
      service.idToken = { iss: named(origin) };
      return new OidcSignIn(
        { ...settingsFor(service), issuer: inSettings(origin) },
        { names, timers, tokens: new FakeTokenGenerator(), mayConnect: () => true },
      );
    };
    const bare = (origin: string): string => origin;
    const withSlash = (origin: string): string => `${origin}/`;
    const inCapitals = (origin: string): string => origin.replace('localhost', 'LocalHost');

    it.each([
      ['a slash too few in the settings', bare, withSlash],
      ['a slash too many in the settings', withSlash, bare],
      ['capital letters in the settings', inCapitals, bare],
      ['capital letters at the service', bare, inCapitals],
    ])('is refused with %s', async (_what, inSettings, named) => {
      const provider = await startAt(inSettings, named);
      const refused = await refusalOf(provider.startLogin());
      expect(refused.problem).toBe('another-issuer');
      expect(refused.namedIssuer).toBe(named(new URL(its.service.issuer).origin));
    });

    it.each([
      ['a slash', withSlash],
      ['no slash', bare],
      ['capital letters', inCapitals],
    ])('is accepted if both have %s', async (_what, same) => {
      const provider = await startAt(same, same);
      const { login, redirectUrl } = await provider.startLogin();
      const returned = its.service.visit(redirectUrl);
      const { who } = await provider.completeLogin({ login, returned });
      expect(who.issuer).toBe(same(new URL(its.service.issuer).origin));
    });
  });

  it.each([
    ['no JSON', 'Hello'],
    ['a list', '[]'],
    ['no address of its own', '{}'],
    ['an address that is none', '{"issuer":"Hello"}'],
  ])('is refused if it is %s', async (_what, text) => {
    const { service, provider } = await start();
    service.answersWith('/.well-known/openid-configuration', (_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' }).end(text);
    });
    expect(await problemOf(provider.startLogin())).toBe('answer-unusable');
  });

  it.each(['authorization_endpoint', 'token_endpoint', 'jwks_uri'])(
    'is not enough without %s',
    async (field) => {
      const { service } = await start();
      service.metadata = { [field]: undefined };
      expect(await problemOf(its.signIn())).toBe('answer-unusable');
    },
  );
});

describe('[oidc-login] a new key of the service', () => {
  afterEach(() => vi.useRealTimers());

  it('is fetched when a proof is signed with it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service } = await start();
    await its.signIn();
    service.changeKey();
    // The library asks for the keys once a minute at most, so that nobody can make it ask all the time.
    expect(await problemOf(its.signIn())).toBe('proof-not-signed');
    vi.setSystemTime(Date.now() + 61_000);
    expect(await its.signIn()).toMatchObject({ subject: 'person-7' });
  });
});
