import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { FakeOidcService } from './fake-oidc-service.js';

/** A client that knows only the standard, to show that the service is as strict as a real one. */
describe('[oidc-login] FakeOidcService', () => {
  let service: FakeOidcService;
  const verifier = 'a-verifier-that-nobody-can-guess-if-it-is-long-enough';
  const start = async (): Promise<void> => {
    service = await FakeOidcService.start();
  };
  afterEach(() => service.stop());

  const question = (changes: Readonly<Record<string, string>> = {}): string => {
    const address = new URL(service.addressOf('/authorize'));
    address.search = new URLSearchParams({
      response_type: 'code',
      client_id: service.clientId,
      redirect_uri: service.redirectUri,
      scope: 'openid',
      state: 'state-1',
      nonce: 'nonce-1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      ...changes,
    }).toString();
    return address.href;
  };
  const exchange = async (changes: Readonly<Record<string, string>> = {}): Promise<Response> =>
    fetch(service.addressOf('/token'), {
      method: 'POST',
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: service.visit(question())['code'] ?? '',
        redirect_uri: service.redirectUri,
        code_verifier: verifier,
        client_id: service.clientId,
        client_secret: service.clientSecret,
        ...changes,
      }),
    });

  it('sends a browser back with a code and the state', async () => {
    await start();
    const answer = await fetch(question(), { redirect: 'manual' });
    expect(answer.status).toBe(302);
    const back = new URL(answer.headers.get('location') ?? '');
    expect(`${back.origin}${back.pathname}`).toBe(service.redirectUri);
    expect(Object.fromEntries(back.searchParams)).toEqual({
      code: expect.stringMatching(/^code-/) as unknown,
      state: 'state-1',
    });
  });

  it.each([
    { client_id: 'other' },
    { redirect_uri: 'https://other.example.org/' },
    { code_challenge_method: 'plain' },
    { response_type: 'token' },
    { scope: 'email' },
  ])('sends nobody back with %j', async (changes) => {
    await start();
    expect((await fetch(question(changes), { redirect: 'manual' })).status).toBe(400);
  });

  it('gives a proof for a code', async () => {
    await start();
    const answer = (await (await exchange()).json()) as { id_token: string };
    const [header = '', claims = '', signature] = answer.id_token.split('.');
    const read = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString());
    expect(read(header)).toEqual({ alg: 'ES256', typ: 'JWT', kid: 'key-1' });
    expect(read(claims)).toMatchObject({
      iss: service.issuer,
      aud: service.clientId,
      nonce: 'nonce-1',
      sub: 'person-7',
    });
    expect(signature).not.toBe('');
  });

  // As Authentik without "Include claims in id_token": see docs/research/sign-in-services.md.
  it('can keep the person out of the proof, and say it only to whoever asks', async () => {
    await start();
    service.hasDetailsInProof = false;
    const tokens = (await (await exchange()).json()) as Record<'id_token' | 'access_token', string>;
    const claims = Buffer.from(tokens.id_token.split('.')[1] ?? '', 'base64url').toString();
    const sub = createHash('sha256').update('person-7').digest('hex');
    const names = ['iss', 'sub', 'aud', 'iat', 'exp', 'auth_time', 'nonce'];
    expect(Object.keys(JSON.parse(claims) as object).sort()).toEqual(names.sort());
    expect(claims).toContain(sub);
    const headers = { authorization: `Bearer ${tokens.access_token}` };
    const more = await fetch(service.addressOf('/userinfo'), { headers });
    expect(await more.json()).toMatchObject({ sub, email: 'ada@example.org', name: 'Ada Example' });
  });

  it.each([
    [{ code: 'made-up' }, 400, 'invalid_grant'],
    [{ code_verifier: 'another' }, 400, 'invalid_grant'],
    [{ redirect_uri: 'https://other.example.org/' }, 400, 'invalid_grant'],
    [{ client_secret: 'wrong' }, 401, 'invalid_client'],
    [{ client_id: 'other' }, 401, 'invalid_client'],
  ])('gives none for %j', async (changes, status, error) => {
    await start();
    const answer = await exchange(changes);
    expect(answer.status).toBe(status);
    expect(await answer.json()).toMatchObject({ error });
  });

  it('takes each code once', async () => {
    await start();
    const code = service.visit(question())['code'] ?? '';
    expect((await exchange({ code })).status).toBe(200);
    expect((await exchange({ code })).status).toBe(400);
  });

  it('says more only to whoever has a token from it', async () => {
    await start();
    service.userInfo = { groups: ['staff'] };
    const { access_token: token } = (await (await exchange()).json()) as { access_token: string };
    const ask = (shown: string): Promise<Response> =>
      fetch(service.addressOf('/userinfo'), { headers: { authorization: `Bearer ${shown}` } });
    expect(await (await ask(token)).json()).toEqual({ sub: 'person-7', groups: ['staff'] });
    expect((await ask('made-up')).status).toBe(401);
  });

  const signOutWith = (query: Readonly<Record<string, string>>): string => {
    const address = new URL(service.addressOf('/end-session'));
    address.search = new URLSearchParams(query).toString();
    return address.href;
  };
  const proof = async (): Promise<string> =>
    ((await (await exchange()).json()) as { id_token: string }).id_token;

  it('signs a browser out, and sends it back with the state', async () => {
    await start();
    const query = {
      id_token_hint: await proof(),
      post_logout_redirect_uri: service.signedOutUri,
      state: 'state-2',
    };
    expect(service.signOut(signOutWith(query))).toBe(`${service.signedOutUri}?state=state-2`);
    // A real browser goes through a page of the service, as at Authentik. Its address has everything in it.
    const answer = await fetch(signOutWith(query));
    expect(answer.url).toBe(signOutWith(query).replace('/end-session?', '/goodbye?'));
    expect(await answer.text()).toContain('location.assign(back)');
    expect(service.signedOut).toEqual([query, query]);
  });

  it('keeps a browser that asks for no way back', async () => {
    await start();
    const answer = await fetch(signOutWith({ client_id: service.clientId }));
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain('Signed out here');
    expect(service.signedOut).toHaveLength(1);
  });

  // As Authentik: see docs/research/sign-in-services.md.
  it('refuses a way back without the proof, or to anywhere else, and then signs nobody out', async () => {
    await start();
    const id_token_hint = await proof();
    for (const query of [
      { client_id: service.clientId, post_logout_redirect_uri: service.signedOutUri },
      { id_token_hint, post_logout_redirect_uri: 'https://other.example.org/' },
      { id_token_hint: 'made.up.proof', post_logout_redirect_uri: service.signedOutUri },
      { client_id: 'other' },
    ]) {
      expect((await fetch(signOutWith(query), { redirect: 'manual' })).status).toBe(400);
    }
    expect(service.signedOut).toEqual([]);
  });
});
