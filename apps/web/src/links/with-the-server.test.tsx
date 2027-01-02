// @vitest-environment page-and-server
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Only here: the web app itself knows the server through `@unlisted/core` alone.
import {
  serverForPages,
  type ServerForPages,
} from '../../../server/src/server-for-pages.test-helper.js';
import { App } from '../App.js';
import { NO_OTHER_TABS } from '../auth/tabs.js';
import type { Fetch } from '../server/send.js';
import { LinkInAddress } from './link-in-address.js';

/** All data is synthetic. */
const ADMIN = { email: 'dia@example.org', password: 'marker-a-long-password' };
const KIM = { email: 'kim@example.org', password: 'marker-of-kim-and-long' };

const heading = (name: string | RegExp) =>
  waitFor(() => screen.getByRole('heading', { name, level: 1 }), { timeout: 10_000 });
const press = (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const open = (fetch: Fetch, address: string) => {
  cleanup();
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
const signIn = async (fetch: Fetch, { email, password }: typeof ADMIN, at = '/') => {
  open(fetch, at);
  await heading('Sign in');
  type('Email address', email);
  type('Password', password);
  press('Sign in');
};
const invite = async (email: string): Promise<string> => {
  type('Email address', email);
  press('Make a link');
  const made = await screen.findByRole('region', { name: `The link for ${email}` });
  const link = within(made).getByText(/^http/).textContent;
  expect(link).toMatch(/\/link#[\w-]{43}$/);
  return link;
};

describe('[invitation] the pages with the real server', { timeout: 60_000 }, () => {
  let server: ServerForPages;
  let admin: Fetch;
  const links: string[] = [];
  const browser = () => server.browserAt(window.location.origin);
  beforeAll(async () => {
    server = await serverForPages(window.location.origin);
    admin = browser();
    const code = { code: server.setupCode, displayName: 'Dia Example', ...ADMIN };
    const made = await admin('/api/first-admin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(code),
    });
    expect(made.ok).toBe(true);
  }, 60_000);
  afterAll(() => server.stop());

  // In this order: each goes on from what the one before has left in the server.
  it('lets somebody in who has no account, with an empty one of their own', async () => {
    await signIn(admin, ADMIN, '/admin/invitations');
    await heading('Invite somebody');
    await screen.findByLabelText('Email address');
    links.push(await invite(KIM.email));
    const kim = browser();
    open(kim, links[0] ?? '');
    await heading('You are invited to Unlisted');
    expect(screen.getByLabelText('Email address')).toHaveValue(KIM.email);
    expect(window.location.href).toBe(`${window.location.origin}/link`);
    type('Your name', 'Kim Example');
    type('Password', KIM.password);
    press('Make my account');
    await heading('Set up your requests');
    open(kim, '/account');
    await heading('Your account');
    expect(document.body).toHaveTextContent('Kim Example');
    expect(screen.queryByRole('link', { name: 'Accounts' })).toBeNull();
  });

  it('says that the same link does nothing any more, and the admin sees the account', async () => {
    open(browser(), links[0] ?? '');
    await heading('This link does not work, or not any more');
    open(browser(), `/link#${'x'.repeat(300)}`);
    await heading('This link does not work, or not any more');
    open(admin, '/admin/invitations');
    await screen.findByText('Nobody is invited at the moment.');
    open(admin, '/admin/accounts');
    expect(await screen.findByRole('link', { name: /Kim Example/ })).not.toHaveTextContent('Admin');
  });

  it('ends the session of whoever was signed in, and goes on with the new account', async () => {
    open(admin, '/admin/invitations');
    await screen.findByLabelText('Email address');
    const link = await invite('lee@example.org');
    links.push(link);
    const kim = browser();
    await signIn(kim, KIM);
    await heading('Set up your requests');
    open(kim, link);
    await heading('You are invited to Unlisted');
    expect(document.body).toHaveTextContent('You are signed in as Kim Example, kim@example.org');
    type('Your name', 'Lee Example');
    type('Password', 'marker-of-lee-and-long');
    press('Make my account');
    await heading('Set up your requests');
    open(kim, '/account');
    await heading('Your account');
    expect(document.body).toHaveTextContent('Lee Example');
  });

  it('withdraws one, and refuses an address that has an account', async () => {
    open(admin, '/admin/invitations');
    await screen.findByLabelText('Email address');
    type('Email address', 'KIM@example.org');
    press('Make a link');
    await screen.findByText(/There is an account with this address already/);
    const link = await invite('max@example.org');
    links.push(link);
    await screen.findByRole('button', { name: 'Withdraw the invitation for max@example.org' });
    press('Withdraw the invitation for max@example.org');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Withdraw' }));
    await screen.findByText('The invitation for max@example.org is withdrawn.');
    open(browser(), link);
    await heading('This link does not work, or not any more');
  });

  it('[reset-link] gives somebody a new password, signs them out everywhere, and says who did it', async () => {
    const before = browser();
    await signIn(before, KIM);
    await heading('Set up your requests');
    open(admin, '/admin/accounts');
    fireEvent.click(await screen.findByRole('link', { name: /Kim Example/ }));
    await heading('Kim Example');
    press('Make a link for a new password');
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Make the link' }),
    );
    const made = await screen.findByRole('region', { name: 'The link for Kim Example' });
    const link = within(made).getByText(/^http/).textContent;
    links.push(link);
    expect(await screen.findByText(/^A link is open until/)).toBeVisible();

    const kim = browser();
    open(kim, link);
    await heading('Choose a new password');
    expect(document.body).toHaveTextContent('the account of Kim Example, kim@example.org');
    const password = 'marker-of-kim-the-second';
    type('New password', password);
    press('Save the new password');
    await heading('Your new password is saved');
    press('Go to sign in');
    await heading('Sign in');
    type('Email address', KIM.email);
    type('Password', KIM.password);
    press('Sign in');
    await screen.findByText(/do not fit together|wrong/i);
    type('Password', password);
    press('Sign in');
    await heading('Set up your requests');
    open(kim, '/account/sign-ins');
    await heading('Your sign-ins');
    await screen.findByText(/An admin made a link for a new password of your account/);

    open(before, '/');
    await heading('Sign in');
    open(browser(), link);
    await heading('This link does not work, or not any more');
  });

  it('has written no token into the log', () => {
    expect(links).toHaveLength(4);
    for (const link of links) expect(server.log()).not.toContain(link.split('#')[1]);
  });
});
