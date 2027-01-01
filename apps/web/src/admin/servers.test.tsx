import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AllowedServerAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { texts } from './servers-texts.js';

beforeEach(() => {
  setNarrow(false);
});

/** All data is synthetic. */
const PAGE = '/admin/servers';
const SEND: AllowedServerAnswer = {
  number: 1,
  host: 'mail.example.org',
  port: 587,
  use: 'sending',
  mailboxes: 0,
};
const READ: AllowedServerAnswer = { ...SEND, number: 2, port: 993, use: 'reading', mailboxes: 2 };

const allowing = (servers: readonly AllowedServerAnswer[], unreadable: readonly number[] = []) => {
  const pretend = new PretendServer();
  pretend.world.allowedServers = { servers, unreadable };
  return pretend;
};
const page = () => screen.getByRole('main');
const press = async (name: string | RegExp, where: HTMLElement = document.body) => {
  fireEvent.click(within(where).getByRole('button', { name }));
  await settled();
};
const field = (name: string) => within(page()).getByLabelText(name);
const fill = (host: string, port: string, use = '') => {
  fireEvent.change(field(texts.name), { target: { value: host } });
  fireEvent.change(field(texts.port), { target: { value: port } });
  fireEvent.change(field(texts.use), { target: { value: use } });
};
const rows = () => within(page()).queryAllByRole('listitem');
const question = () => screen.getByRole('dialog');
const ON_THE_INTERNET =
  'But if this server is on the internet, its mailboxes go on as before, because it needs no permission at this port.';

describe('[access] the page "Servers" of an admin', () => {
  it('is in the menu, and says what is allowed', async () => {
    await openApp('/');
    const [menu] = screen.getAllByRole('navigation');
    if (menu === undefined) throw new Error('Expected a menu');
    fireEvent.click(within(menu).getByRole('link', { name: 'Servers' }));
    await settled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Servers');
    expect(page()).toHaveTextContent('None is allowed.');
  });

  it('is no page for anybody else, who sees no name and no way there', async () => {
    const pretend = allowing([SEND]);
    pretend.world.role = 'user';
    await openApp(PAGE, pretend);
    expect(document.body).not.toHaveTextContent(SEND.host);
    expect(document.body).not.toHaveTextContent('Allow this server');
    expect(screen.queryByRole('link', { name: 'Servers' })).toBeNull();
  });
});

describe('[outbound-urls] allowing a mail server on the page', () => {
  it('shows it in the list, and keeps the name for the other use', async () => {
    const pretend = allowing([]);
    await openApp(PAGE, pretend);
    fill(' Mail.example.ORG ', '587', 'sending');
    await press('Allow this server');
    expect(pretend.world.allowedServers.servers).toEqual([SEND]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toHaveTextContent('mail.example.org Sending, port 587. No mailbox uses it.');
    expect(page()).toHaveTextContent('mail.example.org is allowed for sending, at port 587.');
    expect(field(texts.name)).toHaveValue('mail.example.org');
    expect(
      [field(texts.port), field(texts.use)].map((its) => (its as HTMLInputElement).value),
    ).toEqual(['', '']);
  });

  it.each([
    ['443', 'Ports 80 and 443 are for websites'],
    ['80', 'Ports 80 and 443 are for websites'],
    ['', 'Enter a whole number from 1 to 65535'],
    ['587, 993', 'Enter a whole number from 1 to 65535'],
  ])('refuses the port %j at its field, and says why', async (port, words) => {
    const pretend = allowing([]);
    await openApp(PAGE, pretend);
    fill('mail.example.org', port, 'sending');
    await press('Allow this server');
    expect(field(texts.port)).toHaveAttribute('aria-invalid', 'true');
    expect(field(texts.port)).toHaveFocus();
    expect(field(texts.port)).toHaveAccessibleDescription(expect.stringContaining(words) as string);
    expect(pretend.world.allowedServers.servers).toEqual([]);
  });

  it('asks for all that is missing at once', async () => {
    await openApp(PAGE, allowing([]));
    await press('Allow this server');
    for (const name of [texts.name, texts.port, texts.use]) {
      expect(field(name)).toHaveAttribute('aria-invalid', 'true');
    }
    expect(field(texts.name)).toHaveFocus();
  });

  it('shows at the field what only the server knows', async () => {
    await openApp(PAGE, allowing([]));
    fill('mail.example.org', '3000', 'sending');
    await press('Allow this server');
    expect(field(texts.port)).toHaveAccessibleDescription(
      expect.stringContaining('uses this port itself') as string,
    );
  });
});

describe('[outbound-urls] taking a mail server back on the page', () => {
  it('says first how many mailboxes use it and what stops, and does nothing without a yes', async () => {
    const pretend = allowing([SEND, READ]);
    await openApp(PAGE, pretend);
    expect(rows()[1]).toHaveTextContent('Reading, port 993. 2 mailboxes use it.');
    await press(/Take back mail.example.org, Reading, port 993/);
    expect(question()).toHaveTextContent('Take back mail.example.org?');
    expect(question()).toHaveTextContent(
      '2 mailboxes use it. Unlisted then sends nothing from there and reads no replies there',
    );
    expect(question()).toHaveTextContent(ON_THE_INTERNET);
    await press('Keep it', question());
    expect(pretend.world.allowedServers.servers).toEqual([SEND, READ]);

    await press(/Take back mail.example.org, Reading/);
    await press('Take back', question());
    expect(pretend.world.allowedServers.servers).toEqual([SEND]);
    expect(rows()).toHaveLength(1);
    expect(page()).toHaveTextContent('mail.example.org is not on the list any more.');
    // The button that was pressed is gone.
    expect(document.activeElement).toHaveTextContent('is not on the list any more');
  });

  it.each<[what: string, more: Partial<AllowedServerAnswer>, goesOn: boolean]>([
    ['a usual port for sending', { port: 465, use: 'sending' }, true],
    ['the usual port for reading', { port: 993, use: 'reading' }, true],
    ['an unusual port', { port: 2525, use: 'sending' }, false],
    ['a port that is usual only for the other use', { port: 993, use: 'sending' }, false],
  ])('says for %s whether a public server goes on', async (_what, more, goesOn) => {
    await openApp(PAGE, allowing([{ ...SEND, mailboxes: 2, ...more }]));
    await press(/Take back/);
    expect(question()).toHaveTextContent('2 mailboxes use it. Unlisted then sends nothing');
    expect(question().textContent.includes(ON_THE_INTERNET)).toBe(goesOn);
  });

  it('says that nothing stops when nobody uses it', async () => {
    await openApp(PAGE, allowing([SEND]));
    await press(/Take back/);
    expect(question()).toHaveTextContent('No mailbox uses it, so nothing stops.');
    expect(question()).not.toHaveTextContent(ON_THE_INTERNET);
  });

  it('asks again with the new number when that has changed', async () => {
    const pretend = allowing([SEND]);
    await openApp(PAGE, pretend);
    await press(/Take back/);
    pretend.world.allowedServers = { servers: [{ ...SEND, mailboxes: 1 }], unreadable: [] };
    await press('Take back', question());
    expect(pretend.world.allowedServers.servers).toHaveLength(1);
    expect(question()).toHaveTextContent('This number has just changed');
    expect(question()).toHaveTextContent('1 mailbox uses it. Unlisted then sends nothing');
    await press('Take back', question());
    expect(pretend.world.allowedServers.servers).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says so when another admin was faster', async () => {
    const pretend = allowing([SEND]);
    await openApp(PAGE, pretend);
    await press(/Take back/);
    pretend.world.allowedServers = { servers: [], unreadable: [] };
    await press('Take back', question());
    expect(page()).toHaveTextContent('Somebody had taken it back already.');
    expect(page()).toHaveTextContent('None is allowed.');
  });

  it('works for one that cannot be read', async () => {
    const pretend = allowing([SEND], [7]);
    await openApp(PAGE, pretend);
    expect(rows()[1]).toHaveTextContent('A server that cannot be read It allows nothing.');
    await press(/Take back what cannot be read/);
    expect(question()).toHaveTextContent('It allows nothing, so nothing stops.');
    await press('Take back', question());
    expect(pretend.world.allowedServers).toEqual({ servers: [SEND], unreadable: [] });
  });
});
