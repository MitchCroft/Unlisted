import { PAGE_HEADER, SESSION_ADDRESS, type Actor } from '@unlisted/core';
import {
  FakeAllowedMailServers,
  FakeChannelRepository,
  FakeCredentialRepository,
  FakeEventRepository,
  FakeFolderDetails,
  FakeJobRepository,
  FakePersonFolders,
  FakePastedAnswerRepository,
  FakePersonRepository,
  FakeMailboxLookRepository,
  FakeReplyRepository,
  FakeRequestRepository,
  FakeSendingRepository,
  FakeWaitingFormRepository,
  SignInSetup,
  type RecordingLogger,
} from '@unlisted/testing';
import type { FastifyInstance, InjectOptions, LightMyRequestResponse } from 'fastify';
import { buildApp } from './app.js';
import { compose, type Adapters, type Container } from './compose.js';
import { loadConfig } from './config.js';
import type { ActorSource } from './http/access/access-gate.js';
import type { WebApp } from './web/read-web-app.js';

/** For the tests of the server. All data is synthetic. */

/** The address in the `BASE_URL` of most tests, as a browser sends it from a page of the app. */
export const origin = 'http://localhost:3000';

/** Fakes for everything that `compose` needs. A test replaces those that it looks at. */
export function fakeAdapters(
  setup = new SignInSetup(),
): Adapters & { readonly logger: RecordingLogger } {
  const { clock, timers, logger, ids, accountRepository, sessionRepository, hasher } = setup;
  const { linkRepository } = setup;
  const { serviceAccountRepository } = setup;
  const people = new FakePersonRepository();
  const [jobRepository, requests] = [new FakeJobRepository(), new FakeRequestRepository()];
  const channels = new FakeChannelRepository();
  const pastedAnswers = new FakePastedAnswerRepository(jobRepository);
  return {
    clock,
    timers,
    logger,
    ids,
    jobRepository,
    openJobs: jobRepository,
    accessRepository: people,
    people,
    knownPeople: people,
    folders: new FakePersonFolders(people),
    folderDetails: new FakeFolderDetails(),
    requests,
    replies: new FakeReplyRepository(),
    looks: new FakeMailboxLookRepository(),
    events: new FakeEventRepository(people, []),
    channels,
    pastedAnswers,
    waitingForms: new FakeWaitingFormRepository(),
    credentialRepository: new FakeCredentialRepository(channels),
    allowedMailServers: new FakeAllowedMailServers(),
    sendings: new FakeSendingRepository({
      people,
      jobs: jobRepository,
      requests,
      audit: setup.audit,
      pastedAnswers,
    }),
    accountRepository,
    serviceAccountRepository,
    sessionRepository,
    linkRepository,
    auditRepository: setup.audit,
    passwordHasher: hasher,
    tokens: setup.tokens,
    knownBrowsers: setup.browsers,
  };
}

/** Whoever asks is not signed in, also with a session in the cookie. */
export const nobodySignedIn: ActorSource = { actorFor: () => Promise.resolve(undefined) };

const pageToken = 'made-up-token-of-the-page';

/** A request comes from this account, whatever is in it. */
export const signedInAs = (actor: Actor): ActorSource => ({
  actorFor: () => Promise.resolve({ ...actor, pageToken }),
});

/** A request says who is asking with a plain `x-test-account` header. */
export const signedInByHeader = (accounts: readonly Actor[]): ActorSource => ({
  actorFor: ({ headers }) => {
    const actor = accounts.find(({ accountId }) => accountId === headers['x-test-account']);
    return Promise.resolve(actor && { ...actor, pageToken });
  },
});

/** The headers of a request from this account, as a page of the app sends it. */
export const as = (actor: Pick<Actor, 'accountId'>): Record<string, string> => ({
  'x-test-account': actor.accountId,
  origin,
  [PAGE_HEADER]: pageToken,
});

interface FakeAppParts {
  /** The same one again is the same data, as after a restart. */
  readonly setup?: SignInSetup;
  readonly webApp?: WebApp;
  /** In the place of the fakes. */
  readonly adapters?: Partial<Adapters>;
}

/** The real app with these settings, on fakes. The address is that of `origin` unless a test has another. */
export function fakeApp(
  settings: Readonly<Record<string, string>> = {},
  { setup = new SignInSetup(), webApp, adapters }: FakeAppParts = {},
): { readonly setup: SignInSetup; readonly container: Container; readonly app: FastifyInstance } {
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: '/tmp/unlisted-test',
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    ...settings,
  });
  const container = compose(config, { ...fakeAdapters(setup), webApp, ...adapters });
  return { setup, container, app: buildApp(container) };
}

interface Kept {
  readonly value: string;
  /** Everything after the value, as it was sent. */
  readonly attributes: string;
}

/**
 * A browser with a page of the app open. It treats cookies as real ones do, as far as the app relies on it,
 * and sends the token of the page along.
 */
export class FakeBrowser {
  readonly cookies = new Map<string, Kept>();
  pageToken: string | undefined;

  constructor(
    private readonly app: FastifyInstance,
    /** The address in its address bar, without the path. */
    private readonly address = origin,
    /** Where it is. */
    private readonly remoteAddress = '192.0.2.1',
  ) {}

  /** Another one with the same cookies, as if somebody had copied them. */
  copy(remoteAddress = this.remoteAddress): FakeBrowser {
    const copied = new FakeBrowser(this.app, this.address, remoteAddress);
    for (const [name, kept] of this.cookies) copied.cookies.set(name, kept);
    copied.pageToken = this.pageToken;
    return copied;
  }

  async ask(
    method: 'GET' | 'HEAD' | 'POST' | 'PUT' | 'DELETE',
    url: string,
    payload?: object,
    headers: InjectOptions['headers'] = {},
  ): Promise<LightMyRequestResponse> {
    const cookie = [...this.cookies].map(([name, { value }]) => `${name}=${value}`).join('; ');
    const response = await this.app.inject({
      method,
      url,
      remoteAddress: this.remoteAddress,
      headers: {
        ...(cookie === '' ? {} : { cookie }),
        ...(method === 'GET' || method === 'HEAD' ? {} : { origin: this.address }),
        ...(this.pageToken === undefined ? {} : { [PAGE_HEADER]: this.pageToken }),
        ...headers,
      },
      ...(payload === undefined ? {} : { payload }),
    });
    for (const line of [response.headers['set-cookie'] ?? []].flat()) this.keep(line);
    const pageToken = response.headers[PAGE_HEADER];
    if (typeof pageToken === 'string') this.pageToken = pageToken;
    return response;
  }

  signIn(email: string, password: string): Promise<LightMyRequestResponse> {
    return this.ask('POST', SESSION_ADDRESS, { email, password });
  }

  /** The status when it asks who is signed in: 200 or 401. */
  async status(): Promise<number> {
    return (await this.ask('GET', SESSION_ADDRESS)).statusCode;
  }

  private keep(line: string): void {
    const [, name = '', value = '', attributes = ''] = /^([^=]+)=([^;]*)(.*)$/.exec(line) ?? [];
    const { protocol, hostname } = new URL(this.address);
    const isSecure = /; *Secure(;|$)/i.test(attributes);
    const canBeSecure = protocol === 'https:' || hostname === 'localhost';
    const isHostOnly = !/; *Domain=/i.test(attributes) && /; *Path=\/(;|$)/i.test(attributes);
    if (isSecure && !canBeSecure) return;
    if (name.startsWith('__Host-') && !(isSecure && protocol === 'https:' && isHostOnly)) return;
    if (/; *Max-Age=0(;|$)/i.test(attributes)) this.cookies.delete(name);
    else this.cookies.set(name, { value, attributes });
  }
}
