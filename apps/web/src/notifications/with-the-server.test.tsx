// @vitest-environment page-and-server
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FakeNtfyServer } from '@unlisted/testing';
import { StrictMode } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// Only here: the web app itself knows the server through `@unlisted/core` alone.
import {
  serverForPages,
  type ServerForPages,
} from '../../../server/src/server-for-pages.test-helper.js';
import { App } from '../App.js';
import { NO_OTHER_TABS } from '../auth/tabs.js';
import { LinkInAddress } from '../links/link-in-address.js';
import type { Fetch } from '../server/send.js';
import { texts } from './outside-texts.js';

/** All data is synthetic, and the ntfy server is one on this machine. */
const ADMIN = { email: 'dia@example.org', password: 'marker-a-long-password' };
const TOKEN = 'marker-of-a-token';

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

describe('[notify-settings] the pages with the real server', { timeout: 60_000 }, () => {
  let ntfy: FakeNtfyServer;
  let server: ServerForPages;
  let browser: Fetch;
  let topic = '';
  beforeAll(async () => {
    ntfy = await FakeNtfyServer.start();
    server = await serverForPages(window.location.origin, { OUTBOUND_ALLOW: ntfy.address });
    browser = server.browserAt(window.location.origin);
    const made = await browser('/api/first-admin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: server.setupCode, displayName: 'Dia Example', ...ADMIN }),
    });
    expect(made.ok).toBe(true);
    open(browser, '/');
    await heading('Sign in');
    type('Email address', ADMIN.email);
    type('Password', ADMIN.password);
    press('Sign in');
    await waitFor(() => screen.getAllByRole('navigation'), { timeout: 10_000 }).catch(
      () => undefined,
    );
  }, 60_000);
  afterAll(async () => {
    await server.stop();
    await ntfy.stop();
  });

  // In this order: each goes on from what the one before has left in the server.
  it('adds a channel with a topic that the app makes up, and sends a test message there', async () => {
    open(browser, '/account/messages');
    await screen.findByLabelText(texts.server);
    type(texts.server, ntfy.address);
    type(texts.token, TOKEN);
    press('Add');
    const made = await screen.findByRole('region', { name: 'Copy the topic now' });
    topic = within(made).getByText(/^[\w-]{43}$/).textContent;
    fireEvent.click(await screen.findByRole('button', { name: /^Send a test message/ }));
    await screen.findByText(texts.arrived);
    expect(ntfy.messages).toMatchObject([{ topic, title: 'Unlisted' }]);
    expect(ntfy.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('shows the topic no more, and the message centre is empty', async () => {
    open(browser, '/account/messages');
    await screen.findByRole('group', { name: ntfy.address });
    expect(document.body).not.toHaveTextContent(topic);
    open(browser, '/messages');
    await screen.findByText('No messages yet');
  });

  it('removes the channel, and has written no secret into the log', async () => {
    open(browser, '/account/messages');
    fireEvent.click(await screen.findByRole('button', { name: /^Remove/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await screen.findByText(texts.none);
    for (const secret of [topic, TOKEN]) expect(server.log()).not.toContain(secret);
  });
});
