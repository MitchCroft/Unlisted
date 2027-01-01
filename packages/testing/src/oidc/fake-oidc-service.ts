import { createHash, randomBytes } from 'node:crypto';
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { LoopbackListener } from '../mail/loopback-listener.js';
import {
  createSelfSignedCertificate,
  type SelfSignedCertificate,
} from '../mail/self-signed-certificate.js';
import { createSigningKey, signToken, type SigningKey, type TokenAlgorithm } from './sign-token.js';

export interface FakeOidcServiceOptions {
  /** With a certificate of its own for `localhost`, see `certificatePem`. */
  readonly https?: boolean;
  /** The name in its address. It has to end in `localhost`, or the tests may not connect to it. */
  readonly host?: string;
  readonly clientId?: string;
  readonly clientSecret?: string;
  /** Where the browser may go back to. */
  readonly redirectUri?: string;
  /** Where the browser may go back to after signing out. */
  readonly signedOutUri?: string;
}

/** The addresses of the service, below its own one. */
export type ServicePath =
  | '/.well-known/openid-configuration'
  | '/authorize'
  | '/token'
  | '/keys'
  | '/userinfo'
  | '/end-session'
  /** Its page that a browser sees for a moment when it has signed out. */
  | '/goodbye';
/** What only the browser asks for. */
const FOR_BROWSERS: readonly ServicePath[] = ['/authorize', '/end-session', '/goodbye'];
/**
 * The same for everybody: what the browser came with is still in its address. It goes on only after the page is there,
 * because a browser would not remember the address otherwise.
 */
const GOODBYE = `<!doctype html><title>Signed out</title><h1>Signed out here</h1><script>
const asked = new URLSearchParams(location.search);
const back = new URL(asked.get('post_logout_redirect_uri'));
if (asked.has('state')) back.searchParams.set('state', asked.get('state'));
addEventListener('load', () => setTimeout(() => location.assign(back), 50));
</script>`;

type Fields = Readonly<Record<string, unknown>>;
type Answer = (request: IncomingMessage, response: ServerResponse) => void;

interface OpenCode {
  readonly challenge: string;
  readonly nonce: string | undefined;
  readonly isForRefresh: boolean;
}

/**
 * A sign-in service on this machine, with no page: whoever goes there is signed in at once as `person`.
 *
 * Made from the standards, not from one product: OpenID Connect Core 1.0 and Discovery 1.0, RFC 6749
 * (codes), RFC 7636 (PKCE), RFC 7517 (keys) and RFC 9207 (`iss` in the return address). It insists on what
 * a strict service insists on: the client id and secret, the exact return address, PKCE with S256, and a
 * code that works once. Signing out is from OpenID Connect RP-Initiated Logout 1.0, and as strict about the
 * way back as Authentik: that needs a proof that this service has made. Its own address ends in a slash and
 * has a path, as those of Authentik have.
 *
 * It gives a refresh token only to a login that asks for `offline_access`. One that was used works no more,
 * and another one comes with the answer, which has what `person` is at that moment.
 */
export class FakeOidcService {
  readonly issuer: string;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly signedOutUri: string;
  /** What to trust to connect to it. Undefined without `https`. */
  readonly certificatePem: string | undefined;

  /** What it says about whoever signs in next, with the proof itself. */
  person: Fields = {
    sub: 'person-7',
    email: 'ada@example.org',
    email_verified: true,
    name: 'Ada Example',
  };
  /** What it says when it is asked for more about the same person. Its `sub` is that of the proof. */
  userInfo: Fields = {};
  /**
   * When false, it says everything about `person` only when it is asked for more, and their `sub` is a hash. That
   * is Authentik without "Include claims in id_token" (docs/research/sign-in-services.md).
   */
  hasDetailsInProof = true;

  /** Sends that as a token too, signed like the proof. */
  signsUserInfo = false;

  /** What is different in its description of itself. A field that is undefined is left out. */
  metadata: Fields = {};
  /** What is different in the proof, which is an ID token. */
  idToken: Fields = {};
  /** With what it signs. Something else than `ES256` is not announced, unless `metadata` says so. */
  algorithm: TokenAlgorithm = 'ES256';
  /** Signs with a key that it does not publish, under the name of the one that it does. */
  signsWithWrongKey = false;
  /** Changes the proof after it was signed. */
  changesProof: (token: string) => string = (token) => token;
  /** Changes what the browser brings back. */
  returns: (fields: Readonly<Record<string, string>>) => Readonly<Record<string, string>> = (
    fields,
  ) => fields;
  /** The error that it answers every sign-in with. */
  refusesWith: string | undefined;
  /** It refuses a login that asks for `offline_access`, and does not ignore it as others do. */
  refusesOfflineAccess = false;
  /** How it does that: when the browser comes back, or only when the app brings the code. */
  offlineAccessRefusal: { readonly at: 'return' | 'token'; readonly error: string } = {
    at: 'return',
    error: 'invalid_scope',
  };
  /** What is different in the answer to somebody who brings a refresh token. */
  refreshed: Fields = {};
  /** The error that it answers everybody with who brings a refresh token. */
  refusesRefreshWith: string | undefined;
  /** Whether a way back after signing out is registered. Without one, it takes no notice of any. */
  hasWayBack = true;
  /** What each browser brought along that came to sign out, in order. */
  readonly signedOut: Readonly<Record<string, string>>[] = [];

  /** What the app has asked for, in order. The browser is not in it. */
  readonly asked: ServicePath[] = [];
  /** Every code and token that it has given out, and every code verifier and secret that it was sent. */
  readonly secrets: string[] = [];

  private readonly proofs = new Set<string>();
  private readonly headers = new Map<ServicePath, IncomingHttpHeaders>();
  private readonly codes = new Map<string, OpenCode>();
  private readonly accessTokens = new Map<string, unknown>();
  private readonly refreshTokens = new Set<string>();
  private readonly instead = new Map<ServicePath, Answer>();
  private readonly waiting: { readonly path: ServicePath; readonly seen: () => void }[] = [];
  private readonly keys: SigningKey[] = [createSigningKey('ES256', 'key-1')];
  private keysSoFar = 1;

  private constructor(
    private readonly listener: LoopbackListener,
    options: FakeOidcServiceOptions,
    certificate: SelfSignedCertificate | undefined,
  ) {
    const scheme = certificate === undefined ? 'http' : 'https';
    const origin = `${scheme}://${options.host ?? 'localhost'}:${String(listener.address.port)}`;
    this.issuer = `${origin}/application/o/unlisted/`;
    this.certificatePem = certificate?.certificatePem;
    this.clientId = options.clientId ?? 'unlisted-client';
    this.clientSecret = options.clientSecret ?? 'secret of the client: +&%/ä';
    this.redirectUri = options.redirectUri ?? 'https://unlisted.example.org/auth/oidc/callback';
    this.signedOutUri = options.signedOutUri ?? 'https://unlisted.example.org/signed-out';
  }

  static async start(options: FakeOidcServiceOptions = {}): Promise<FakeOidcService> {
    const certificate = options.https === true ? createSelfSignedCertificate() : undefined;
    const answer = (request: IncomingMessage, response: ServerResponse): void => {
      service.answer(request, response);
    };
    const server =
      certificate === undefined
        ? createServer(answer)
        : createTlsServer(
            { cert: certificate.certificatePem, key: certificate.privateKeyPem },
            answer,
          );
    const listener = await LoopbackListener.listen(server);
    const service = new FakeOidcService(listener, options, certificate);
    return service;
  }

  stop(): Promise<void> {
    return this.listener.stop();
  }

  get port(): number {
    return this.listener.address.port;
  }

  addressOf(path: ServicePath): string {
    return `${this.issuer.replace(/\/$/, '')}${path}`;
  }

  /** What came with the last question there. */
  headersAt(path: ServicePath): IncomingHttpHeaders {
    return this.headers.get(path) ?? {};
  }

  /** From now on it gives this answer there. Undefined for the usual one. */
  answersWith(path: ServicePath, answer: Answer | undefined): void {
    if (answer === undefined) this.instead.delete(path);
    else this.instead.set(path, answer);
  }

  /** From now on it takes the question there and never answers. */
  hangsAt(path: ServicePath): void {
    this.answersWith(path, () => undefined);
  }

  /** Settles when the app asks for this the next time. */
  isAsked(path: ServicePath): Promise<void> {
    return new Promise((seen) => {
      this.waiting.push({ path, seen });
    });
  }

  /** No refresh token that it has given out works any more. */
  takeBackRefreshTokens(): void {
    this.refreshTokens.clear();
  }

  /** It signs with another key from now on, and publishes only that one. */
  changeKey(): void {
    this.keysSoFar += 1;
    this.keys.splice(0, 1, createSigningKey('ES256', `key-${String(this.keysSoFar)}`));
  }

  /**
   * What the browser of `person` does: it goes to the address that the app gave it, signs in there, and
   * comes back with these fields.
   */
  visit(address: string): Readonly<Record<string, string>> {
    const back = this.signIn(new URL(address));
    if (`${back.origin}${back.pathname}` !== this.redirectUri) throw new Error('It went elsewhere');
    return this.returns(Object.fromEntries(back.searchParams));
  }

  /**
   * What a browser does that comes to sign out: it goes to the address that the app gave it. Gives the
   * address to which the service sends it back, or undefined when it stays there.
   */
  signOut(address: string): string | undefined {
    const asked = new URL(address);
    if (`${asked.origin}${asked.pathname}` !== this.addressOf('/end-session')) {
      throw new Error('This is not where people sign out');
    }
    const fields = Object.fromEntries(asked.searchParams);
    const { id_token_hint: proof, post_logout_redirect_uri: back, client_id: client } = fields;
    if (proof !== undefined && !this.proofs.has(proof)) throw new Error('This is no proof of mine');
    if (client !== undefined && client !== this.clientId) throw new Error('An unknown client');
    const mayGoBack = back !== undefined && this.hasWayBack;
    if (mayGoBack && proof === undefined) throw new Error('A way back needs the proof');
    if (mayGoBack && back !== this.signedOutUri) throw new Error('Not a registered way back');
    this.signedOut.push(fields);
    if (!mayGoBack) return undefined;
    const goTo = new URL(back);
    if (fields['state'] !== undefined) goTo.searchParams.set('state', fields['state']);
    return goTo.href;
  }

  /**
   * The same for a real browser. As Authentik, it sends it to a page of its own first, with all that it came with.
   * So that address is in the history of the browser, also when everything goes well.
   */
  private signBrowserOut(asked: URL, response: ServerResponse): void {
    let back: string | undefined;
    try {
      back = this.signOut(asked.href);
    } catch {
      sendJson(response, 400, { error: 'invalid_request' });
      return;
    }
    const page = `${this.addressOf('/goodbye')}${asked.search}`;
    if (back !== undefined) response.writeHead(302, { location: page }).end();
    else response.writeHead(200, { 'content-type': 'text/html' }).end('<h1>Signed out here</h1>');
  }

  /** As `visit`, for a real browser. */
  private sendBrowserBack(asked: URL, response: ServerResponse): void {
    let back: URL;
    try {
      back = this.signIn(asked);
    } catch {
      sendJson(response, 400, { error: 'invalid_request' });
      return;
    }
    back.search = new URLSearchParams(
      this.returns(Object.fromEntries(back.searchParams)),
    ).toString();
    response.writeHead(302, { location: back.href }).end();
  }

  /** Where the browser goes next. */
  private signIn(asked: URL): URL {
    const fields = asked.searchParams;
    const expected = {
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: this.redirectUri,
      code_challenge_method: 'S256',
    };
    for (const [name, value] of Object.entries(expected)) {
      if (fields.get(name) !== value) throw new Error(`The service does not accept this ${name}`);
    }
    const scopes = fields.get('scope')?.split(' ') ?? [];
    if (!scopes.includes('openid')) throw new Error('No openid');
    const isForRefresh = scopes.includes('offline_access');

    const back = new URL(this.redirectUri);
    const state = fields.get('state');
    if (state !== null) back.searchParams.set('state', state);
    if (this.description()['authorization_response_iss_parameter_supported'] === true) {
      back.searchParams.set('iss', this.issuer);
    }
    const error = (isForRefresh ? this.refusalAt('return') : undefined) ?? this.refusesWith;
    if (error !== undefined) {
      back.searchParams.set('error', error);
      back.searchParams.set('error_description', `No entry for ${String(this.person['email'])}`);
      return back;
    }
    const code = this.newSecret('code');
    this.codes.set(code, {
      challenge: fields.get('code_challenge') ?? '',
      nonce: fields.get('nonce') ?? undefined,
      isForRefresh,
    });
    back.searchParams.set('code', code);
    return back;
  }

  private answer(request: IncomingMessage, response: ServerResponse): void {
    const address = new URL(request.url ?? '', this.issuer);
    const path = address.pathname.replace('/application/o/unlisted', '') as ServicePath;
    this.headers.set(path, request.headers);
    if (!FOR_BROWSERS.includes(path)) {
      this.asked.push(path);
      for (const one of this.waiting.splice(0)) {
        if (one.path === path) one.seen();
        else this.waiting.push(one);
      }
    }
    const answer = this.instead.get(path);
    if (answer !== undefined) {
      answer(request, response);
      return;
    }
    switch (path) {
      case '/.well-known/openid-configuration':
        sendJson(response, 200, this.description());
        return;
      case '/keys':
        sendJson(response, 200, { keys: this.keys.map((key) => key.published) });
        return;
      case '/authorize':
        this.sendBrowserBack(address, response);
        return;
      case '/end-session':
        this.signBrowserOut(address, response);
        return;
      case '/goodbye':
        response.writeHead(200, { 'content-type': 'text/html' }).end(GOODBYE);
        return;
      case '/userinfo':
        this.sayMore(request, response);
        return;
      case '/token':
        void readBody(request).then((body) => {
          this.giveTokens(request, new URLSearchParams(body), response);
        });
        return;
      default:
        response.writeHead(404, { 'content-type': 'text/html' }).end('<p>Not found</p>');
    }
  }

  private description(): Fields {
    return {
      issuer: this.issuer,
      authorization_endpoint: this.addressOf('/authorize'),
      token_endpoint: this.addressOf('/token'),
      userinfo_endpoint: this.addressOf('/userinfo'),
      jwks_uri: this.addressOf('/keys'),
      end_session_endpoint: this.addressOf('/end-session'),
      response_types_supported: ['code'],
      subject_types_supported: ['public'],
      id_token_signing_alg_values_supported: ['ES256'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      code_challenge_methods_supported: ['S256'],
      ...this.metadata,
    };
  }

  private giveTokens(
    request: IncomingMessage,
    form: URLSearchParams,
    response: ServerResponse,
  ): void {
    const verifier = form.get('code_verifier') ?? '';
    if (verifier !== '') this.secrets.push(verifier);
    if (!this.isTheClient(request, form)) {
      response.setHeader('www-authenticate', 'Basic realm="sign-in"');
      sendJson(response, 401, { error: 'invalid_client' });
      return;
    }
    if (form.get('grant_type') === 'refresh_token') {
      this.refresh(form.get('refresh_token') ?? '', response);
      return;
    }
    const code = form.get('code') ?? '';
    const open = this.codes.get(code);
    this.codes.delete(code);
    const isRight =
      open !== undefined &&
      form.get('grant_type') === 'authorization_code' &&
      form.get('redirect_uri') === this.redirectUri &&
      createHash('sha256').update(verifier).digest('base64url') === open.challenge;
    if (!isRight) {
      sendJson(response, 400, { error: 'invalid_grant', error_description: `No code ${code}` });
      return;
    }
    const error = open.isForRefresh ? this.refusalAt('token') : undefined;
    if (error !== undefined) {
      sendJson(response, 400, { error, error_description: 'No offline tokens' });
      return;
    }
    sendJson(response, 200, this.tokensFor(open));
  }

  /** What it says there to a login that asks for `offline_access`, if it refuses that. */
  private refusalAt(place: 'return' | 'token'): string | undefined {
    const { at, error } = this.offlineAccessRefusal;
    return this.refusesOfflineAccess && at === place ? error : undefined;
  }

  private refresh(token: string, response: ServerResponse): void {
    const error =
      this.refusesRefreshWith ?? (this.refreshTokens.delete(token) ? undefined : 'invalid_grant');
    if (error !== undefined) {
      sendJson(response, 400, { error, error_description: `No token ${token}` });
      return;
    }
    const tokens = this.tokensFor({ nonce: undefined, isForRefresh: true });
    sendJson(response, 200, { ...tokens, ...this.refreshed });
  }

  private tokensFor({ nonce, isForRefresh }: Omit<OpenCode, 'challenge'>): Fields {
    const accessToken = this.newSecret('access');
    const claims = this.proofFor(nonce);
    this.accessTokens.set(accessToken, claims['sub']);
    const idToken = this.changesProof(this.signed(claims));
    this.secrets.push(idToken);
    this.proofs.add(idToken);
    const refreshToken = isForRefresh ? this.newSecret('refresh') : undefined;
    if (refreshToken !== undefined) this.refreshTokens.add(refreshToken);
    return {
      access_token: accessToken,
      refresh_token: refreshToken,
      token_type: 'Bearer',
      expires_in: 300,
      id_token: idToken,
    };
  }

  /** In the header (RFC 6749, 2.3.1), or in the form. */
  private isTheClient(request: IncomingMessage, form: URLSearchParams): boolean {
    const [, basic] = /^Basic (.+)$/.exec(request.headers.authorization ?? '') ?? [];
    const pair =
      basic === undefined
        ? [form.get('client_id'), form.get('client_secret')]
        : Buffer.from(basic, 'base64')
            .toString()
            .split(':')
            .map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
    const [id, secret] = pair;
    if (typeof secret === 'string') this.secrets.push(secret);
    return pair.length === 2 && id === this.clientId && secret === this.clientSecret;
  }

  private proofFor(nonce: string | undefined): Fields {
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: this.issuer,
      aud: this.clientId,
      iat: now,
      exp: now + 300,
      // They have signed in right before.
      auth_time: now,
      nonce,
      ...(this.hasDetailsInProof ? this.person : { sub: hashOf(this.person['sub']) }),
      ...this.idToken,
    };
  }

  private signed(claims: Fields): string {
    const [key] = this.keys;
    if (key === undefined) throw new Error('The service has no key');
    const alg = this.algorithm;
    const header = { alg, typ: 'JWT', kid: key.id };
    if (alg === 'HS256' || alg === 'none') return signToken(header, claims, this.clientSecret);
    if (this.signsWithWrongKey) {
      return signToken(header, claims, createSigningKey(alg, key.id).privateKey);
    }
    if (key.algorithm === alg) return signToken(header, claims, key.privateKey);
    const other = this.keys.find((one) => one.algorithm === alg) ?? createSigningKey(alg, 'other');
    if (!this.keys.includes(other)) this.keys.push(other);
    return signToken({ ...header, kid: other.id }, claims, other.privateKey);
  }

  private sayMore(request: IncomingMessage, response: ServerResponse): void {
    const [, token = ''] = /^Bearer (.+)$/.exec(request.headers.authorization ?? '') ?? [];
    if (!this.accessTokens.has(token)) {
      response.setHeader('www-authenticate', 'Bearer error="invalid_token"');
      sendJson(response, 401, { error: 'invalid_token' });
      return;
    }
    const more = {
      ...(this.hasDetailsInProof ? {} : this.person),
      sub: this.accessTokens.get(token),
      ...this.userInfo,
    };
    if (!this.signsUserInfo) sendJson(response, 200, more);
    else {
      const claims = { iss: this.issuer, aud: this.clientId, ...more };
      response.writeHead(200, { 'content-type': 'application/jwt' }).end(this.signed(claims));
    }
  }

  private newSecret(kind: string): string {
    const secret = `${kind}-${randomBytes(16).toString('hex')}`;
    this.secrets.push(secret);
    return secret;
  }
}

const hashOf = (subject: unknown): string =>
  createHash('sha256').update(String(subject)).digest('hex');

/** JSON as the service sends it. */
export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const parts: Buffer[] = [];
  for await (const part of request) parts.push(part as Buffer);
  return Buffer.concat(parts).toString();
}
