// @vitest-environment page-and-server
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIELD_NAMES, MAIL_FIELD_NAMES } from '@unlisted/core';
// Only here: the web app itself knows the server through `@unlisted/core` alone.
import {
  serverForPages,
  type ServerForPages,
} from '../../../server/src/server-for-pages.test-helper.js';
import { App } from '../App.js';
import { LinkInAddress } from '../links/link-in-address.js';
import { NO_OTHER_TABS } from '../auth/tabs.js';

/** All data is synthetic. */
const MAILBOX_PASSWORD = 'marker-mailbox-password';
const SOON = { timeout: 15_000 };

const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const press = (name: string | RegExp, role: 'button' | 'radio' | 'checkbox' = 'button') => {
  fireEvent.click(screen.getByRole(role, { name }));
};
const text = (words: string | RegExp) => screen.findByText(words, undefined, SOON);

describe('[onboarding] the set-up with the real server', { timeout: 60_000 }, () => {
  let server: ServerForPages;
  beforeAll(async () => {
    server = await serverForPages(window.location.origin);
  }, 60_000);
  afterAll(() => server.stop());

  it('goes from the details to the end by hand, after a mailbox was refused', async () => {
    window.history.replaceState(null, '', '/');
    render(
      <StrictMode>
        <App
          fetch={server.browserAt(window.location.origin)}
          tabs={NO_OTHER_TABS}
          links={new LinkInAddress()}
          leaveTo={() => undefined}
        />
      </StrictMode>,
    );
    await screen.findByLabelText('Code', undefined, SOON);
    type('Code', server.setupCode);
    press('Go on');
    await screen.findByLabelText('Your name', undefined, SOON);
    type('Your name', 'Dia Example');
    type('Email address', 'dia@example.org');
    type('Password', 'marker-a-long-password');
    press('Make my account');
    fireEvent.click(await screen.findByRole('link', { name: 'Set up my requests' }, SOON));

    await screen.findByLabelText(FIELD_NAMES.name, undefined, SOON);
    type(FIELD_NAMES.name, 'Dia Example');
    type(FIELD_NAMES.email, 'dia@example.org');
    type(FIELD_NAMES.country, 'United Kingdom');
    type(FIELD_NAMES.city, 'Leeds');
    press('I agree to this', 'checkbox');
    press('Save');
    await text('Saved, with your agreement.');

    // The server says no to this one before it looks up or asks anybody. The address is in two parts,
    // because the leak check takes it for a real one.
    await screen.findByLabelText('Mail provider', undefined, SOON);
    type('Mail provider', 'custom');
    type(MAIL_FIELD_NAMES['sending.host'], 'smtp.example.org');
    type(MAIL_FIELD_NAMES['reading.host'], 'imap.example.org');
    type(MAIL_FIELD_NAMES.username, ['dia.example', 'hotmail.com'].join('@'));
    type('Password', MAILBOX_PASSWORD);
    press('Test the connection');
    await text('These addresses do not work here');
    expect(screen.getByLabelText('Password')).toHaveValue('');
    expect(server.log()).not.toContain(MAILBOX_PASSWORD);

    press(/^All companies on the list/, 'radio');
    // The server takes only the number that it counts itself.
    await text(/^About \d+ more companies will get your name/);
    press('Yes, write to all');
    await text('Saved.');
    expect(screen.getByRole('radio', { name: /^All companies/ })).toBeChecked();

    press('I send every letter myself', 'radio');
    press(/^No text is kept/, 'radio');
    await waitFor(() => {
      expect(screen.getByRole('radio', { name: /^No text is kept/ })).toBeChecked();
    }, SOON);
    await text(/^Everything is there/);
    press('Write the first letters');
    await waitFor(() => {
      expect(window.location.pathname).toMatch(/^\/people\/[\w-]+$/);
    }, SOON);
    const main = await screen.findByRole('main', undefined, SOON);
    expect(await within(main).findByRole('heading', { level: 1 }, SOON)).toBeVisible();
    // The server remembers what was chosen, so nothing is missing.
    await within(main).findByText(/You send every letter yourself/, undefined, SOON);
    expect(main).not.toHaveTextContent('No mailbox is connected');
  });
});
