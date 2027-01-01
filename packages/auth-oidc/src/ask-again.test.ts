import { Secret, type AskedAgain } from '@unlisted/core';
import { sendJson } from '@unlisted/testing';
import { allOf, refusalOf } from '@unlisted/testing/service-sign-in-contract';
import { describe, expect, it, onTestFinished } from 'vitest';
import { ANSWER_LIMIT_MS } from './service-connection.js';
import { setUp, type Setup } from './sign-in-setup.test-helper.js';

/** All data is synthetic. */
const GROUPS = { claims: { groups: 'groups' } };

type Options = NonNullable<Parameters<typeof setUp>[0]>;

async function signedIn(options: Options = { settings: GROUPS }) {
  const its = await setUp(options);
  onTestFinished(() => its.service.stop());
  its.service.person = { ...its.service.person, groups: ['users'] };
  const { refreshToken } = await its.provider.completeLogin(await its.begin());
  if (refreshToken === undefined) throw new Error('It gave no refresh token');
  const ask = (token = refreshToken): Promise<AskedAgain> =>
    its.provider.askAgain(token, 'person-7');
  const problemOf = async (work = ask()): Promise<unknown> => {
    const { problem, code } = await refusalOf(work);
    return [problem, code];
  };
  return { ...its, refreshToken, ask, problemOf };
}

/** The scopes that a login asks for. */
const askedFor = async ({ provider }: Setup, how?: { withoutRefresh: boolean }): Promise<unknown> =>
  new URL((await provider.startLogin(how)).redirectUrl).searchParams.get('scope');

describe('[service-sessions] asking for a refresh token', () => {
  const start = async (settings: Options['settings'], metadata = {}): Promise<Setup> => {
    const its = await setUp({ settings: settings ?? {} });
    onTestFinished(() => its.service.stop());
    its.service.metadata = metadata;
    return its;
  };
  const KNOWN = { scopes_supported: ['openid', 'offline_access'] };
  const UNKNOWN = { scopes_supported: ['openid', 'email', 'profile'] };

  it.each([
    ['does not say what it knows', {}, true],
    ['knows it', KNOWN, true],
    ['does not name it', UNKNOWN, false],
  ])('happens by itself when the service %s: %#', async (_what, metadata, asks) => {
    const its = await start({}, metadata);
    expect(await askedFor(its)).toBe(`openid profile email${asks ? ' offline_access' : ''}`);
    expect(await askedFor(its, { withoutRefresh: true })).toBe('openid profile email');
    expect(await its.provider.check()).toEqual({ givesRefreshTokens: asks });
    const { who, refreshToken } = await its.provider.completeLogin(await its.begin());
    expect(who.subject).toBe('person-7');
    expect(refreshToken !== undefined).toBe(asks);
  });

  it('is what the operator has set, whatever the service names, and is asked for once', async () => {
    const its = await start({ scopes: ['offline_access', 'email'] }, UNKNOWN);
    expect(await askedFor(its)).toBe('openid offline_access email');
    its.service.refusesOfflineAccess = true;
    // Then it is their setting that is wrong, and nobody leaves it out for them.
    const refused = await refusalOf(its.signIn());
    expect([refused.problem, refused.code]).toEqual(['service-refused', 'INVALID_SCOPE']);
  });

  // Keycloak says `not_allowed` when the app brings the code.
  it.each([
    ['return', 'invalid_scope', 'INVALID_SCOPE'],
    ['return', 'unauthorized_client', 'UNAUTHORIZED_CLIENT'],
    ['return', 'consent_required', 'CONSENT_REQUIRED'],
    ['return', 'a word of its own', undefined],
    ['token', 'not_allowed', 'NOT_ALLOWED'],
    ['token', 'invalid_grant', 'INVALID_GRANT'],
    ['token', 'invalid_scope', 'INVALID_SCOPE'],
    ['token', 'access_denied', undefined],
  ] as const)(
    'can be what the service refuses, whatever it calls that: at the %s, %s',
    async (at, error, code) => {
      const its = await start({});
      its.service.refusesOfflineAccess = true;
      its.service.offlineAccessRefusal = { at, error };
      const refused = await refusalOf(its.signIn());
      expect([refused.problem, refused.code]).toEqual(['refresh-not-given', code]);
      const { login, redirectUrl } = await its.provider.startLogin({ withoutRefresh: true });
      const returned = its.service.visit(redirectUrl);
      const { who, refreshToken } = await its.provider.completeLogin({ login, returned });
      expect([who.subject, refreshToken]).toEqual(['person-7', undefined]);
    },
  );

  it('is at fault only for a login that did ask, and not when the person or the secret is', async () => {
    const its = await start({});
    its.service.refusesWith = 'invalid_scope';
    expect((await refusalOf(its.signIn())).problem).toBe('refresh-not-given');
    const { login, redirectUrl } = await its.provider.startLogin({ withoutRefresh: true });
    const again = its.provider.completeLogin({ login, returned: its.service.visit(redirectUrl) });
    expect((await refusalOf(again)).problem).toBe('service-refused');
    // Somebody has pressed "Cancel" there, and is not sent back to it.
    its.service.refusesWith = 'access_denied';
    expect((await refusalOf(its.signIn())).problem).toBe('denied');
    its.service.refusesWith = undefined;
    for (const [status, error] of [
      [400, 'invalid_client'],
      [401, 'invalid_client'],
      [401, 'unauthorized_client'],
    ] as const) {
      its.service.answersWith('/token', (_request, response) => {
        sendJson(response, status, { error });
      });
      expect((await refusalOf(its.signIn())).problem).toBe('client-refused');
    }
    its.service.answersWith('/token', (_request, response) => {
      sendJson(response, 503, { error: 'not_allowed' });
    });
    expect((await refusalOf(its.signIn())).problem).toBe('answer-unusable');
  });
});

describe('[service-sessions] asking the service again', () => {
  it('needs the secret of the app and the refresh token, and nothing of the browser', async () => {
    const { service, ask, refreshToken } = await signedIn();
    const asked = service.asked.length;
    const { who } = await ask();
    expect(who).toMatchObject({ subject: 'person-7', groups: ['users'] });
    // The keys too, because the proof is signed as it is at a login.
    expect(service.asked.slice(asked)).toEqual(['/token', '/keys']);
    expect(service.headersAt('/token').authorization).toMatch(/^Basic /);
    expect(service.secrets).toContain(refreshToken.reveal());
  });

  it('asks for the rest about the person when the proof does not have it', async () => {
    const { service, ask } = await signedIn();
    service.person = { sub: 'person-7', email: 'ada@example.org' };
    service.userInfo = { name: 'Ada Example', email_verified: true, groups: ['admins'] };
    expect((await ask()).who).toMatchObject({ groups: ['admins'], displayName: 'Ada Example' });
    expect(service.asked.at(-1)).toBe('/userinfo');
  });

  it('can do with an answer that has no proof, when the service says it otherwise', async () => {
    const { service, ask } = await signedIn();
    service.refreshed = { id_token: undefined };
    service.userInfo = { email: 'ada@example.org', groups: ['admins'] };
    const { who, refreshToken } = await ask();
    expect(who).toMatchObject({ subject: 'person-7', groups: ['admins'] });
    // Somebody else can be behind the access token.
    service.userInfo = { ...service.userInfo, sub: 'person-8' };
    expect((await ask(refreshToken)).who).toMatchObject({ problem: 'another-person' });
  });

  it('cannot use an answer that says nothing about a person', async () => {
    const { service, ask } = await signedIn();
    service.refreshed = { id_token: undefined };
    service.metadata = { userinfo_endpoint: undefined };
    // The description is remembered from the login, so this is another app.
    const other = await setUp({ settings: GROUPS });
    onTestFinished(() => other.service.stop());
    other.service.metadata = { userinfo_endpoint: undefined };
    other.service.person = { ...other.service.person, groups: [] };
    const { refreshToken } = await other.provider.completeLogin(await other.begin());
    other.service.refreshed = { id_token: undefined };
    if (refreshToken === undefined) throw new Error('It gave no refresh token');
    const { who } = await other.provider.askAgain(refreshToken, 'person-7');
    expect(who).toMatchObject({ problem: 'answer-unusable' });
    expect((await ask()).who).toMatchObject({ problem: 'no-email' });
  });

  it.each([
    ['signed with another key', 'proof-not-signed'],
    ['for another app', 'proof-audience'],
    ['from another service', 'proof-issuer'],
    ['that is over', 'proof-time'],
  ])('does not believe a proof %s', async (what, problem) => {
    const { service, problemOf } = await signedIn();
    const now = Math.floor(Date.now() / 1000);
    if (what === 'signed with another key') service.signsWithWrongKey = true;
    if (what === 'for another app') service.idToken = { aud: 'other' };
    if (what === 'from another service') service.idToken = { iss: 'https://other.example.org/' };
    if (what === 'that is over') service.idToken = { iat: now - 600, exp: now - 300 };
    expect(await problemOf()).toEqual([problem, expect.any(String)]);
  });

  it('keeps the new refresh token when only the rest about the person fails', async () => {
    const { service, ask } = await signedIn();
    service.person = { sub: 'person-7' };
    service.answersWith('/userinfo', (_request, response) => {
      sendJson(response, 503, { error: 'temporarily_unavailable' });
    });
    const { who, refreshToken } = await ask();
    expect(who).toMatchObject({ name: 'ServiceSignInError' });
    service.answersWith('/userinfo', undefined);
    service.userInfo = { email: 'ada@example.org', groups: ['admins'] };
    expect((await ask(refreshToken)).who).toMatchObject({ groups: ['admins'] });
  });

  it('says that the old refresh token stays when the service gives no other one', async () => {
    const { service, ask } = await signedIn();
    service.refreshed = { refresh_token: undefined };
    expect((await ask()).refreshToken).toBeUndefined();
  });

  it.each([
    // About the person, or what the app has of them.
    ['invalid_grant', 'refresh-refused'],
    ['access_denied', 'denied'],
    ['login_required', 'denied'],
    ['interaction_required', 'denied'],
    ['consent_required', 'denied'],
    // About the app or the service, so nobody knows anything about the person.
    ['invalid_client', 'client-refused'],
    ['unauthorized_client', 'refresh-not-allowed'],
    ['unsupported_grant_type', 'refresh-not-allowed'],
    ['invalid_scope', 'service-refused'],
    ['temporarily_unavailable', 'service-refused'],
    ['server_error', 'service-refused'],
  ])('tells what %s is about', async (word, problem) => {
    const { service, problemOf } = await signedIn();
    service.refusesRefreshWith = word;
    const code = word === 'access_denied' ? undefined : word.toUpperCase();
    expect(await problemOf()).toEqual([problem, code]);
  });

  it('takes a 401 for a wrong secret, whatever the word is', async () => {
    const { service, problemOf } = await signedIn();
    service.answersWith('/token', (_request, response) => {
      sendJson(response, 401, { error: 'unauthorized_client' });
    });
    expect(await problemOf()).toEqual(['client-refused', 'UNAUTHORIZED_CLIENT']);
  });

  it.each(['invalid_grant', 'access_denied'])(
    'takes no word of a service that is broken for a no about the person: %s',
    async (error) => {
      const { service, problemOf } = await signedIn();
      for (const status of [500, 503]) {
        service.answersWith('/token', (_request, response) => {
          sendJson(response, status, { error });
        });
        expect(await problemOf()).toEqual(['answer-unusable', expect.any(String)]);
      }
    },
  );

  it('says nothing about the person when the service is not there, or is broken', async () => {
    const { service, ask, problemOf } = await signedIn();
    service.answersWith('/token', (_request, response) => {
      response.writeHead(502, { 'content-type': 'text/html' }).end('<p>Bad gateway</p>');
    });
    expect((await refusalOf(ask())).problem).toBe('answer-unusable');
    await service.stop();
    expect(await problemOf()).toEqual(['not-reached', 'ECONNREFUSED']);
  });

  it.each(['/token', '/keys', '/userinfo'] as const)(
    'takes 10 seconds at most in all, and afterwards nothing goes on: %s',
    async (path) => {
      const { service, ask, timers } = await signedIn();
      if (path === '/userinfo') service.person = { sub: 'person-7' };
      service.hangsAt(path);
      const isThere = service.isAsked(path);
      const asked = ask().then(
        ({ who }) => who,
        (error: unknown) => error,
      );
      await isThere;
      const before = service.asked.length;
      await timers.advance(ANSWER_LIMIT_MS);
      expect(await asked).toMatchObject({ problem: 'no-answer' });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(service.asked).toHaveLength(before);
      expect(timers.count).toBe(0);
    },
  );

  it('counts the time of all that it asks together', async () => {
    const { service, ask, timers } = await signedIn();
    service.person = { sub: 'person-7' };
    // The first answer takes 6 seconds, and the next one never comes.
    service.changesProof = (proof) => {
      void timers.advance(6_000);
      return proof;
    };
    service.hangsAt('/userinfo');
    const isThere = service.isAsked('/userinfo');
    const asked = ask();
    await isThere;
    await timers.advance(ANSWER_LIMIT_MS - 6_000);
    const { who, refreshToken } = await asked;
    expect(who).toMatchObject({ problem: 'no-answer' });
    expect(refreshToken).toBeDefined();
  });

  it('counts the time for the description too, and then does not use the refresh token', async () => {
    const { service, ask, timers, provider } = await signedIn();
    service.hangsAt('/.well-known/openid-configuration');
    const isThere = service.isAsked('/.well-known/openid-configuration');
    void provider.check().catch(() => undefined);
    await isThere;
    await timers.advance(4_000);
    const refused = refusalOf(ask());
    const used = service.asked.filter((path) => path === '/token').length;
    await timers.advance(ANSWER_LIMIT_MS);
    expect((await refused).problem).toBe('no-answer');
    expect(service.asked.filter((path) => path === '/token')).toHaveLength(used);
  });

  it('has nothing of the answer in an error', async () => {
    const { service, ask, refreshToken } = await signedIn();
    service.answersWith('/token', (_request, response) => {
      sendJson(response, 400, {
        error: refreshToken.reveal(),
        error_description: `ada@example.org ${refreshToken.reveal()}`,
      });
    });
    const all = allOf(await refusalOf(ask(new Secret(refreshToken.reveal()))));
    expect(all).not.toContain(refreshToken.reveal());
    expect(all).not.toContain('ada@example.org');
    expect(all).not.toContain(service.clientSecret);
  });
});
