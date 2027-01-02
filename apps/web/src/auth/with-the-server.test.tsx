// @vitest-environment page-and-server
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Only here: the web app itself knows the server through `@unlisted/core` alone.
import {
  serverForPages,
  type ServerForPages,
} from '../../../server/src/server-for-pages.test-helper.js';
import { App } from '../App.js';
import { LinkInAddress } from '../links/link-in-address.js';
import type { Fetch } from '../server/send.js';
import { NO_OTHER_TABS } from './tabs.js';

/** All data is synthetic. */
const EMAIL = 'dia@example.org';
const PASSWORD = 'marker-a-long-password';
const NEXT = 'marker-another-long-one';

const heading = (name: string | RegExp) =>
  waitFor(() => screen.getByRole('heading', { name, level: 1 }), { timeout: 10_000 });
const press = (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = (fetch: Fetch, address = '/') => {
  window.history.replaceState(null, '', address);
  render(
    <StrictMode>
      <App
        fetch={fetch}
        tabs={NO_OTHER_TABS}
        links={new LinkInAddress()}
        leaveTo={() => undefined}
      />
    </StrictMode>,
  );
};
const signIn = (password: string) => {
  type('Email address', EMAIL);
  type('Password', password);
  press('Sign in');
};

describe('[first-run] the pages with the real server', { timeout: 60_000 }, () => {
  let server: ServerForPages;
  let browser: Fetch;
  beforeAll(async () => {
    server = await serverForPages(window.location.origin);
    browser = server.browserAt(window.location.origin);
  }, 60_000);
  afterAll(() => server.stop());

  // In this order: each goes on from what the one before has left in the server.
  it('makes the first admin with the code from the log, and signs them in', async () => {
    open(browser);
    await heading('Welcome to Unlisted');
    type('Code', 'not-the-code');
    press('Go on');
    await heading('Your account');
    type('Your name', 'Dia Example');
    type('Email address', EMAIL);
    type('Password', PASSWORD);
    press('Make my account');
    await heading('Welcome to Unlisted');
    expect(screen.getByLabelText('Code')).toHaveAccessibleDescription(/This is not the code/);

    type('Code', ` ${server.setupCode}\n`);
    press('Go on');
    await heading('Your account');
    // Nothing has to be typed again.
    press('Make my account');
    // The real server has looked at its real folders.
    await heading('Everything is ready');
    expect(document.body).toHaveTextContent(window.location.origin);
  });

  it('is signed in after a reload, and signs out', async () => {
    open(browser);
    await heading('Set up your requests');
    cleanup();
    open(browser, '/account');
    await heading('Your account');
    expect(document.body).toHaveTextContent('Dia Example');
    press('Sign out');
    await heading('Sign in');
    expect(document.body).not.toHaveTextContent('Dia Example');
    cleanup();
    open(browser);
    await heading('Sign in');
  });

  it('changes the password, which signs every other browser out and this one not', async () => {
    const other = server.browserAt(window.location.origin);
    open(other, '/account');
    await heading('Sign in');
    signIn(PASSWORD);
    await heading('Your account');
    cleanup();
    open(browser, '/account');
    await heading('Sign in');
    signIn(PASSWORD);
    await heading('Your account');
    for (const [from, to] of [
      [PASSWORD, NEXT],
      // With what came with the new session, the next change works as well.
      [NEXT, PASSWORD],
    ] as const) {
      press('Change your password');
      type('The password that you have now', from);
      type('The new password', to);
      press('Change the password');
      await screen.findByText(/You are signed out everywhere else/, {}, { timeout: 10_000 });
    }
    cleanup();
    open(other, '/account');
    await heading('Sign in');
    cleanup();
    open(browser, '/account');
    await heading('Your account');
    press('Sign out');
    await heading('Sign in');
    cleanup();
  });

  it('refuses a wrong password, and leads back to the page after the right one', async () => {
    open(browser, '/people/some-id?next=https://elsewhere.example.org/');
    await heading('Sign in');
    signIn('marker-wrong-password');
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The email address or the password is wrong',
    );
    signIn(PASSWORD);
    // Nobody has a person with this id, and the page says no more than that.
    await heading('This page does not exist');
    expect(window.location.pathname).toBe('/people/some-id');
  });

  it('says that the address is the wrong one', async () => {
    open(server.browserAt('http://127.0.0.1:3000'));
    await heading('Sign in');
    signIn(PASSWORD);
    expect(await screen.findByRole('alert')).toHaveTextContent('ADDRESS-01');
  });

  it('says how long to wait after too many tries', async () => {
    const stranger = server.browserAt(window.location.origin);
    for (let index = 0; index < 5; index += 1) {
      await stranger('/api/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'eve@example.org', password: 'marker-wrong-password' }),
      });
    }
    open(stranger);
    await heading('Sign in');
    type('Email address', 'eve@example.org');
    type('Password', 'marker-wrong-password');
    press('Sign in');
    expect(await screen.findByRole('alert')).toHaveTextContent(/Wait \d+ minutes?, then try again/);
  });

  it('has written no password and no code to the log', () => {
    expect(server.log()).toContain('Unlisted server started');
    expect(server.log()).not.toMatch(/marker-/);
    expect(server.log()).not.toContain(server.setupCode);
  });
});
