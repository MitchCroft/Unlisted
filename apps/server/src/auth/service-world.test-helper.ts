import {
  ROUTES,
  SERVICE_LOGIN_ADDRESS,
  SERVICE_RETURN_ADDRESS,
  SIGNED_OUT_ADDRESS,
} from '@unlisted/core';
import type { SignInSetup } from '@unlisted/testing';
import { FakeNameLookup, FakeOidcService } from '@unlisted/testing';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import type { Adapters, Container } from '../compose.js';
import type { FakeBrowser } from '../test-support.js';
import { fakeApp, origin } from '../test-support.js';

/** The app with a sign-in service on this machine, and somebody in front of it. All data is synthetic. */

const LOOPBACK = '127.0.0.1';
export const LOGIN_COOKIE = 'unlisted-login';
export const SESSION_COOKIE = 'unlisted-session';

/** The names that lead to this machine. Another name has no address. */
export const namesHere = (): FakeNameLookup =>
  new FakeNameLookup().set('localhost', [LOOPBACK]).set('keys.localhost', [LOOPBACK]);

/** What the operator sets for it. Both switches are needed, because it is on this machine and has no https. */
export const settingsFor = (service: FakeOidcService): Record<string, string> => ({
  OIDC_ISSUER: service.issuer,
  OIDC_CLIENT_ID: service.clientId,
  OIDC_CLIENT_SECRET: service.clientSecret,
  OIDC_NAME: 'Our home',
  OIDC_ALLOW_HTTP: 'true',
  OIDC_ALLOW_PRIVATE_ADDRESS: 'true',
});

export const startService = (address = origin): Promise<FakeOidcService> =>
  FakeOidcService.start({
    redirectUri: `${address}${SERVICE_RETURN_ADDRESS}`,
    signedOutUri: `${address}${SIGNED_OUT_ADDRESS}`,
  });

export interface ServiceWorld {
  readonly service: FakeOidcService;
  readonly names: FakeNameLookup;
  readonly setup: SignInSetup;
  readonly container: Container;
  readonly app: FastifyInstance;
  close(): Promise<void>;
}

/** With everybody let in who signs in there, unless the settings say something else. */
export async function serviceWorld(
  settings: Readonly<Record<string, string>> = {},
  parts: { readonly setup?: SignInSetup; readonly adapters?: Partial<Adapters> } = {},
): Promise<ServiceWorld> {
  const service = await startService(settings['BASE_URL']);
  const names = namesHere();
  const { setup, container, app } = fakeApp(
    { ...settingsFor(service), OIDC_AUTO_ACCOUNTS: 'true', ...settings },
    { ...parts, adapters: { names, ...parts.adapters } },
  );
  const close = async () => {
    await app.close();
    await service.stop();
  };
  return { service, names, setup, container, app, close };
}

/** Presses the button. */
export const press = (browser: FakeBrowser): Promise<LightMyRequestResponse> =>
  browser.ask('POST', SERVICE_LOGIN_ADDRESS);

/** What the page does with the answer, and what comes back from the service. */
export const visit = (
  service: FakeOidcService,
  pressed: LightMyRequestResponse,
): Readonly<Record<string, string>> => service.visit(pressed.json<{ goTo: string }>().goTo);

export const comeBack = (
  browser: FakeBrowser,
  returned: Readonly<Record<string, string>>,
): Promise<LightMyRequestResponse> =>
  browser.ask('GET', `${SERVICE_RETURN_ADDRESS}?${new URLSearchParams(returned).toString()}`);

/** A whole login. Gives the answer that the browser gets when it comes back. */
export async function signInAtService(
  service: FakeOidcService,
  browser: FakeBrowser,
): Promise<LightMyRequestResponse> {
  return comeBack(browser, visit(service, await press(browser)));
}

/** Where a browser is sent, with the status. */
export const sentTo = ({ statusCode, headers }: LightMyRequestResponse): unknown => [
  statusCode,
  headers.location,
];

export const whoIs = async (browser: FakeBrowser): Promise<unknown> =>
  (await browser.ask('GET', ROUTES.whoIsSignedIn.url)).json();
