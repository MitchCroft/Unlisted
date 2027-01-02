// @vitest-environment page-and-server
import { FakeOidcService, sendJson } from '@unlisted/testing';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVICE_RETURN_ADDRESS, SIGNED_OUT_ADDRESS } from '@unlisted/core';
// Only here: the web app itself knows the server through `@unlisted/core` alone.
import {
  serverForPages,
  type ServerForPages,
} from '../../../server/src/server-for-pages.test-helper.js';
import { App } from '../App.js';
import { LinkInAddress } from '../links/link-in-address.js';
import type { Fetch } from '../server/send.js';
import { NO_OTHER_TABS } from './tabs.js';

/** All data is synthetic, and the sign-in service is a pretend one on this machine. */
const NAME = 'Our home';
const PASSWORD = 'marker a long password';
const BUTTON = `Sign in with ${NAME}`;
const ADMINS = { OIDC_ADMIN_GROUP: 'unlisted-admins' };
const NO_PASSWORDS = { PASSWORD_SIGN_IN: 'false' };

const heading = (name: string | RegExp) =>
  waitFor(() => screen.getByRole('heading', { name, level: 1 }), { timeout: 10_000 });

let service: FakeOidcService;
let server: ServerForPages | undefined;
let browser: Fetch;
/** Where the page has sent the browser. */
let left: string[];

beforeEach(async () => {
  const { origin } = window.location;
  service = await FakeOidcService.start({
    redirectUri: `${origin}${SERVICE_RETURN_ADDRESS}`,
    signedOutUri: `${origin}${SIGNED_OUT_ADDRESS}`,
  });
  window.sessionStorage.clear();
});
afterEach(async () => {
  cleanup();
  await server?.stop();
  server = undefined;
  await service.stop();
});

async function start(settings: Readonly<Record<string, string>>): Promise<ServerForPages> {
  const { origin } = window.location;
  server = await serverForPages(origin, {
    OIDC_ISSUER: service.issuer,
    OIDC_CLIENT_ID: service.clientId,
    OIDC_CLIENT_SECRET: service.clientSecret,
    OIDC_NAME: NAME,
    OIDC_ALLOW_HTTP: 'true',
    OIDC_ALLOW_PRIVATE_ADDRESS: 'true',
    ...settings,
  });
  browser = server.browserAt(origin);
  return server;
}

/** Loads the page at an address, as the browser does when it comes from somewhere else. */
function open(address: string): void {
  cleanup();
  left = [];
  window.history.replaceState(null, '', address);
  render(
    <StrictMode>
      <App
        fetch={browser}
        tabs={NO_OTHER_TABS}
        links={new LinkInAddress()}
        leaveTo={(elsewhere) => {
          left.push(elsewhere);
        }}
      />
    </StrictMode>,
  );
}

/** Presses the button, goes to the service, comes back, and loads the page where the server leads. */
async function goThere(button = BUTTON): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: button }));
  await waitFor(() => {
    expect(left).toHaveLength(1);
  });
  const sentBack = await fetch(left[0] ?? '', { redirect: 'manual' });
  const back = new URL(sentBack.headers.get('location') ?? '');
  const answer = await browser(`${back.pathname}${back.search}`, { redirect: 'manual' });
  open(answer.headers.get('location') ?? '');
}

const person = (sub: string, ...groups: readonly string[]) => ({
  ...{ sub, email: `${sub}@example.org`, email_verified: true, name: `${sub} Example` },
  groups,
});

const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const type = (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
};
/** Makes the first admin with the code, as Dia, and signs in. */
async function asDia(setupCode: string): Promise<void> {
  open('/');
  await heading('Welcome to Unlisted');
  type('Code', setupCode);
  press('Go on');
  await heading('Your account');
  type('Your name', 'Dia Example');
  type('Email address', 'dia@example.org');
  type('Password', PASSWORD);
  press('Make my account');
  await heading('Everything is ready');
}

describe('[account-link] the pages with the real server and a service', { timeout: 60_000 }, () => {
  const HERE = 'Your password for Unlisted';

  it('connect an account, disconnect it, and connect it again at the next sign-in', async () => {
    const { setupCode, browserAt, log } = await start({ ...ADMINS, OIDC_AUTO_ACCOUNTS: 'true' });
    await asDia(setupCode);
    // Another address than here, and in the group for admins.
    service.person = person('dia.private', 'unlisted-admins');
    open('/account');
    await goThere(`Connect with ${NAME}`);
    expect(window.location.pathname).toBe('/account');
    await screen.findByText(/you are signed in as dia.private Example, dia.private@example.org/);
    type(HERE, 'made-up');
    press('Connect');
    await screen.findByText('This is not the password of the account');
    type(HERE, PASSWORD);
    press('Connect');
    await screen.findByText('It is connected, as dia.private@example.org.');

    // In another browser it is the same account, without a password.
    browser = browserAt(window.location.origin);
    open('/account');
    await goThere();
    await heading('Your account');
    expect(document.body).toHaveTextContent('You are signed in as Dia Example, dia@example.org.');

    fireEvent.click(await screen.findByRole('button', { name: `Disconnect from ${NAME}` }));
    type(HERE, PASSWORD);
    press('Disconnect');
    await screen.findByText(/is not connected with Our home any more/);
    // With the new session, a change goes through.
    press('Sign out');
    await heading('Sign in');
    await goThere();
    await heading('Your account is not connected with Our home any more');
    type(HERE, PASSWORD);
    press('Connect and sign in');
    await waitFor(() => {
      expect(screen.queryByLabelText(HERE)).toBeNull();
    });
    open('/account');
    await screen.findByText('It is connected, as dia.private@example.org.');
    expect(log()).not.toMatch(/dia|marker/);
  });

  it('let somebody in with the password once whose address has an account', async () => {
    const { setupCode, browserAt } = await start(ADMINS);
    await asDia(setupCode);
    browser = browserAt(window.location.origin);
    service.person = person('dia', 'others');
    open('/account');
    await goThere();
    await heading('There is already an account with your address');
    type(HERE, PASSWORD);
    press('Connect and sign in');
    // She is in no group for admins. But she is the only admin, so she stays one.
    await heading('Your account');
    open('/admin/sign-in');
    await heading('Signing in');
  });
});

describe(
  '[admin-role] the accounts with the real server and a service',
  { timeout: 60_000 },
  () => {
    it('are switched off and on, and somebody gets the admin right that another one gives up', async () => {
      const { setupCode, browserAt, log } = await start({ OIDC_AUTO_ACCOUNTS: 'true' });
      await asDia(setupCode);
      const [ofDia, ofBob] = [browser, browserAt(window.location.origin)];
      browser = ofBob;
      service.person = person('bob');
      open('/account');
      await goThere();
      await heading('Your account');
      const answerWith = async (name: string) => {
        const question = await screen.findByRole('dialog');
        fireEvent.click(within(question).getByRole('button', { name }));
      };

      browser = ofDia;
      open('/admin/accounts');
      fireEvent.click(await screen.findByRole('link', { name: /Dia Example.*Admin, you/ }));
      await screen.findByText(/You are the last admin who can sign in\. Make somebody else/);
      open('/admin/accounts');
      fireEvent.click(await screen.findByRole('link', { name: /bob Example/ }));
      await heading('bob Example');
      press('Switch this account off');
      await answerWith('Switch off');
      await screen.findByText('The account of bob Example is switched off.');

      browser = ofBob;
      open('/account');
      await heading('Sign in');
      await goThere();
      await heading('You do not have access');

      browser = ofDia;
      open('/admin/accounts');
      fireEvent.click(await screen.findByRole('link', { name: /bob Example.*Switched off/ }));
      await heading('bob Example');
      press('Switch this account on');
      await answerWith('Switch on');
      await screen.findByText('The account of bob Example is switched on.');
      press('Make bob Example an admin');
      await answerWith('Make an admin');
      await screen.findByText('bob Example is an admin now.');
      open('/admin/accounts');
      fireEvent.click(await screen.findByRole('link', { name: /Dia Example.*Admin, you/ }));
      await heading('Dia Example');
      press('Give up your admin right');
      await answerWith('Give it up');
      await heading('You are no admin any more');

      browser = ofBob;
      open('/');
      await heading('Sign in');
      await goThere();
      await heading('Set up your requests');
      open('/admin/accounts');
      await screen.findByRole('link', { name: /bob Example.*Admin, you/ });
      expect(log()).not.toMatch(/dia|bob|marker/i);
    });
  },
);

describe('[first-start] the pages with the real server and a service', { timeout: 60_000 }, () => {
  it('group for admins and no passwords: the first of the group becomes the admin, and goes on', async () => {
    const { setupCode, log } = await start({
      ...{ ...ADMINS, ...NO_PASSWORDS },
      // Without it, everybody whom the service signs in may come in.
      OIDC_USER_GROUP: 'unlisted-users',
    });
    expect(setupCode).toBe('');
    service.person = person('bob', 'others');
    open('/');
    await heading('Sign in');
    expect(screen.queryByLabelText('Code')).toBeNull();
    await goThere();
    await heading('You do not have access');

    service.person = person('ada', 'unlisted-admins');
    open('/');
    await goThere();
    await heading('Everything is ready');
    expect(document.body).toHaveTextContent('The sign-in service');
    // They have entered none.
    expect(screen.queryByText('The code')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Set up my requests' }));
    await heading('Set up your requests');
    open('/account');
    await heading('Your account');
    expect(await screen.findByText(/You sign in with Our home\./)).toBeInTheDocument();
    open('/admin/sign-in');
    await heading('Signing in');
    expect(document.body).toHaveTextContent(service.issuer);
    expect(document.body).not.toHaveTextContent(service.clientSecret);
    expect(log()).not.toContain(service.clientSecret);
  });

  it('group for admins and passwords: both ways are there until there is an admin', async () => {
    const { setupCode, browserAt } = await start(ADMINS);
    expect(setupCode).not.toBe('');
    open('/');
    await heading('Welcome to Unlisted');
    service.person = person('ada', 'unlisted-admins');
    await goThere();
    await heading('Everything is ready');
    fireEvent.click(screen.getByRole('link', { name: 'Set up my requests' }));
    await heading('Set up your requests');

    // Somebody else, in a browser of their own. The code is over.
    browser = browserAt(window.location.origin);
    open('/people/some-id');
    await heading('Sign in');
    expect(screen.queryByRole('button', { name: /code/ })).toBeNull();
    service.person = person('bob', 'unlisted-admins');
    await goThere();
    await heading('There is no account for you yet');
    expect(window.location.pathname).toBe('/people/some-id');
  });

  it('no group for admins: whoever comes through the service is no admin, and the code still works', async () => {
    const { setupCode, browserAt } = await start({ OIDC_AUTO_ACCOUNTS: 'true' });
    service.person = person('bob');
    open('/');
    await heading('Welcome to Unlisted');
    await goThere();
    await heading('Set up your requests');
    open('/admin/start-check');
    await heading('This page does not exist');

    browser = browserAt(window.location.origin);
    open('/');
    await heading('Welcome to Unlisted');
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: setupCode } });
    fireEvent.click(screen.getByRole('button', { name: 'Go on' }));
    await heading('Your account');
    for (const [label, value] of [
      ['Your name', 'Dia Example'],
      ['Email address', 'dia@example.org'],
      ['Password', 'a long password'],
    ] as const) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Make my account' }));
    await heading('Everything is ready');
    open('/account');
    expect(await screen.findByText(/email address and a password/)).toBeInTheDocument();
  });

  it('signs out while the service is away for hours, and says so only because it is true', async () => {
    const { pass } = await start(ADMINS);
    service.person = person('ada', 'unlisted-admins');
    open('/');
    await heading('Welcome to Unlisted');
    await goThere();
    await heading('Everything is ready');
    open('/account');
    await heading('Your account');
    service.answersWith('/token', (_request, response) => {
      sendJson(response, 503, {});
    });
    pass(2 * 60 * 60_000);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await heading('Sign in');
    expect(document.body).toHaveTextContent('You are signed out');
    // The next person at this computer, when the service is back.
    service.answersWith('/token', undefined);
    pass(60_000);
    open('/');
    await heading('Sign in');
  });

  it('says that the service is not there, and leaves the reason to the log', async () => {
    const { log } = await start(ADMINS);
    await service.stop();
    open('/');
    fireEvent.click(await screen.findByRole('button', { name: BUTTON }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Signing in with Our home does not work at the moment (APP-01)',
    );
    expect(left).toEqual([]);
    expect(log()).toContain('SIGNIN-07');
  });
});

describe('[oidc-sign-out] signing out there too, with the real server', { timeout: 60_000 }, () => {
  /** Signs in through the service, and out again on the page of the account. */
  const signInAndOut = async (): Promise<void> => {
    service.person = person('ada', 'unlisted-admins');
    open('/');
    await goThere();
    await heading('Everything is ready');
    open('/account');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await heading('Sign in');
  };
  const SETTINGS = { ...ADMINS, ...NO_PASSWORDS };
  const MAY_STILL = /you may still be signed in there/;

  /** What a browser does with an address at the service, until it stands still on a page there. */
  const pageThere = async (): Promise<URL> => new URL((await fetch(left[0] ?? '')).url);

  it('ends here, then there, and the page says that the service has answered', async () => {
    service.hasDetailsInProof = false;
    const { log } = await start(SETTINGS);
    await signInAndOut();
    expect(document.body).toHaveTextContent(MAY_STILL);
    expect(left).toHaveLength(1);
    const { searchParams: asked } = await pageThere();
    expect(service.signedOut).toHaveLength(1);
    // The script of that page goes on, so all of its address stays in the history of the browser.
    const [back, state] = [asked.get('post_logout_redirect_uri'), asked.get('state')];
    for (const text of ['ada', 'Ada', 'unlisted-admins']) {
      const proof = Buffer.from(asked.get('id_token_hint')?.split('.')[1] ?? '', 'base64url');
      expect(proof.toString()).not.toContain(text);
    }
    expect(new URL(back ?? '').pathname).toBe('/signed-out');
    open(`${String(back)}?state=${String(state)}`);
    await heading('Sign in');
    expect(screen.getByRole('status')).toHaveTextContent(`${NAME} says that it signed you out too`);
    expect(left).toEqual([]);
    for (const secret of service.secrets) expect(log()).not.toContain(secret);
  });

  it('ends there without a way back when the service has signed personal details', async () => {
    await start(SETTINGS);
    await signInAndOut();
    const { pathname, search } = await pageThere();
    // It stays there, and nothing about the person is in the address.
    expect(pathname).toMatch(/\/end-session$/);
    expect(search).toBe(`?client_id=${service.clientId}`);
    expect(service.signedOut).toHaveLength(1);
    // With "back", or when they open Unlisted again.
    open('/');
    await heading('Sign in');
    expect(document.body).toHaveTextContent(MAY_STILL);
  });

  it('ends here only when the service has gone in the meantime, and nobody is sent there', async () => {
    await start(SETTINGS);
    service.person = person('ada', 'unlisted-admins');
    open('/');
    await goThere();
    await heading('Everything is ready');
    await service.stop();
    open('/account');
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    await heading('Sign in');
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(MAY_STILL);
    });
    expect(left).toEqual([]);
  });

  it('ends here also when the service names no address for it', async () => {
    service.metadata = { end_session_endpoint: undefined };
    await start(SETTINGS);
    await signInAndOut();
    expect(left).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent(MAY_STILL);
    open('/account');
    await heading('Sign in');
  });
});
