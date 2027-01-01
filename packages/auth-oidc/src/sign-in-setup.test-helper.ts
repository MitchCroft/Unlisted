import { Secret, type ExternalIdentity, type ServiceAnswer } from '@unlisted/core';
import {
  FakeNameLookup,
  FakeOidcService,
  FakeTimers,
  FakeTokenGenerator,
  type FakeOidcServiceOptions,
} from '@unlisted/testing';
import type { OidcSettings } from './oidc-settings.js';
import { OidcSignIn, type OidcSignInParts } from './oidc-sign-in.js';

const LOOPBACK = '127.0.0.1';

/** As for `ServiceAuthProvider.startLogin`. */
type How = Parameters<OidcSignIn['startLogin']>[0];

export interface Setup {
  readonly service: FakeOidcService;
  readonly names: FakeNameLookup;
  readonly timers: FakeTimers;
  readonly provider: OidcSignIn;
  /** Every token that the app made, in order: for each login the state, the nonce, the verifier and the cookie. */
  readonly tokens: readonly Secret[];
  /** Begins a login and goes to the service with it. */
  begin(how?: How): Promise<ServiceAnswer>;
  /** A whole login. */
  signIn(how?: How): Promise<ExternalIdentity>;
}

/** The names that lead to this machine in these tests. Another name has no address. */
export const namesHere = (): FakeNameLookup =>
  new FakeNameLookup().set('localhost', [LOOPBACK]).set('id.localhost', [LOOPBACK]);

/** What a test has to allow, because its service is on this machine and has no certificate. */
export const settingsFor = (service: FakeOidcService): OidcSettings => ({
  issuer: service.issuer,
  clientId: service.clientId,
  clientSecret: new Secret(service.clientSecret),
  redirectUri: service.redirectUri,
  signedOutUri: service.signedOutUri,
  allowHttp: true,
});

export async function setUp(
  options: {
    readonly service?: FakeOidcServiceOptions;
    readonly settings?: Partial<OidcSettings>;
    readonly parts?: Partial<OidcSignInParts>;
  } = {},
): Promise<Setup> {
  const service = await FakeOidcService.start(options.service);
  const names = namesHere();
  const timers = new FakeTimers();
  const tokens: Secret[] = [];
  const made = new FakeTokenGenerator();
  const newToken = (): Secret => {
    const token = made.newToken();
    tokens.push(token);
    return token;
  };
  const provider = new OidcSignIn(
    { ...settingsFor(service), ...options.settings },
    {
      names,
      timers,
      tokens: { newToken },
      mayConnect: ({ address }) => address === LOOPBACK,
      ...options.parts,
    },
  );
  const begin = async (how?: How): Promise<ServiceAnswer> => {
    const { login, redirectUrl } = await provider.startLogin(how);
    return { login, returned: service.visit(redirectUrl) };
  };
  const signIn = async (how?: How): Promise<ExternalIdentity> =>
    (await provider.completeLogin(await begin(how))).who;
  return { service, names, timers, provider, tokens, begin, signIn };
}
