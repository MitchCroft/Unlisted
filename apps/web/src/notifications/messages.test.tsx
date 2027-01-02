import { fireEvent, screen, within } from '@testing-library/react';
import type { MessageAnswer } from '@unlisted/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, day } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { texts } from './messages-texts.js';

beforeEach(() => {
  setNarrow(false);
});

/** All data is synthetic. */
const message = (number: number, more: Partial<MessageAnswer> = {}): MessageAnswer => ({
  ...{ id: `made-up-${String(number)}`, personId: BEN, personName: 'Ben Example' },
  ...{ kind: 'credentials_failed', severity: 'critical', at: day(20), isRead: false },
  ...{ requests: [], unnamed: 0, why: undefined },
  ...more,
});
const having = (messages: readonly MessageAnswer[]) => {
  const pretend = new PretendServer();
  pretend.world.messages = messages;
  return pretend;
};
const page = () => screen.getByRole('main');
const pane = () => screen.getByRole('region', { name: texts.chosen });
const press = async (name: string | RegExp, where = page()) => {
  fireEvent.click(within(where).getByRole('button', { name }));
  await settled();
};
const rows = () => page().querySelectorAll('.ui-list .ui-row');
const inMenu = (name: string) => {
  const [menu] = screen.getAllByRole('navigation');
  if (menu === undefined) throw new Error('Expected a menu');
  return within(menu).getByRole('link', { name });
};

describe('[notify-inbox] the page "Messages"', () => {
  it('is in the menu with the number of unread ones, and lists them by day', async () => {
    await openApp('/');
    fireEvent.click(inMenu('Messages 2 unread'));
    await settled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Messages');
    expect(screen.getByRole('heading', { name: '20 December' })).toBeInTheDocument();
    expect(rows()).toHaveLength(3);
    expect(rows()[0]).toHaveTextContent(
      /^A company needs something from you\. Zoe Example · .+Unread$/,
    );
    expect(rows()[2]).not.toHaveTextContent('Unread');
    expect(page()).toHaveTextContent('What you have to do stays on the overview until it is done');
  });

  it('marks a message as read by opening it, and it can be unread again', async () => {
    const { changes } = await openApp('/messages');
    fireEvent.click(within(page()).getByRole('link', { name: /^A company needs something/ }));
    await settled();
    expect(
      within(pane()).getByRole('heading', { level: 2, name: /^A company needs/ }),
    ).toBeVisible();
    expect(rows()[0]).not.toHaveTextContent('Unread');
    expect(inMenu('Messages 1 unread')).toBeInTheDocument();
    expect(pane()).toHaveTextContent('Reading a message finishes nothing.');
    await press('Mark as unread', pane());
    expect(rows()[0]).toHaveTextContent('Unread');
    expect(inMenu('Messages 2 unread')).toBeInTheDocument();
    expect(changes().map(({ method, url }) => `${method} ${url}`)).toEqual([
      'POST /api/messages/message-1/open',
      'PUT /api/messages/message-1',
    ]);
  });

  it('opens from the link in a message outside the app, and leads to the company', async () => {
    await openApp('/messages/message-1');
    const company = within(pane()).getByRole('listitem');
    expect(company).toHaveTextContent('To do');
    fireEvent.click(within(company).getByRole('link'));
    await settled();
    expect(window.location.pathname).toMatch(/^\/people\/.+\/companies\/req-/);
  });

  it('says why a job failed, and how many companies nobody can name', async () => {
    const why = 'The disk is full. Ask whoever runs Unlisted.';
    const pretend = having([
      message(1, { kind: 'job_failed', why }),
      message(2, { kind: 'action_needed', unnamed: 2 }),
    ]);
    const { unmount } = await openApp('/messages/made-up-1', pretend);
    expect(pane()).toHaveTextContent(why);
    unmount();
    await openApp('/messages/made-up-2', pretend);
    expect(pane()).toHaveTextContent('2 companies need something from you.');
    expect(pane()).toHaveTextContent('2 more companies cannot be named at the moment.');
  });

  it.each([
    ['letters_ready', 'Check and send', `/people/${BEN}/letters`],
    ['batch_sent', 'See the sent letters', `/people/${BEN}/sent`],
    ['credentials_failed', 'Go to the mailbox', `/people/${BEN}/set-up#your-mailbox`],
    ['work_on_hold', 'See what is on hold', `/admin/on-hold/${BEN}`],
    ['job_failed', 'Go to the overview', `/people/${BEN}`],
  ] as const)('leads on from %s', async (kind, name, href) => {
    await openApp('/messages/made-up-1', having([message(1, { kind })]));
    expect(within(pane()).getByRole('link', { name })).toHaveAttribute('href', href);
  });

  it('shows only the unread ones, and marks all of them as read', async () => {
    const { pretend, changes } = await openApp('/messages');
    fireEvent.click(screen.getByRole('radio', { name: 'Unread' }));
    await settled();
    expect(rows()).toHaveLength(2);
    await press('Mark all as read');
    expect(changes()).toEqual([
      {
        method: 'PUT',
        url: '/api/messages',
        body: { as: 'read', newest: { id: 'message-1', at: day(20) } },
      },
    ]);
    expect(pretend.world.messages.every(({ isRead }) => isRead)).toBe(true);
    expect(page()).toHaveTextContent('You have read every message.');
    expect(inMenu('Messages')).toBeInTheDocument();
  });

  it('comes 20 at a time, and begins again when the list has changed', async () => {
    const pretend = having(Array.from({ length: 45 }, (_, index) => message(index)));
    const { asked } = await openApp('/messages', pretend);
    await press('Show older');
    expect(rows()).toHaveLength(40);
    expect(asked.at(-1)?.url).toBe(
      `/api/messages?after=made-up-19&afterTime=${encodeURIComponent(day(20))}`,
    );
    pretend.world.messages = pretend.world.messages.slice(0, 30);
    await press('Show older');
    expect(page()).toHaveTextContent('Unlisted could not load older messages');
    await press('Start from the newest');
    expect(rows()).toHaveLength(20);
  });

  it('says what is missing: nothing yet, one that is gone, and some that cannot be read', async () => {
    const pretend = having([]);
    pretend.world.damagedMessages = 2;
    await openApp('/messages/never-was', pretend);
    expect(pane()).toHaveTextContent('This message is not here');
    expect(page()).toHaveTextContent('No messages yet');
    expect(page()).toHaveTextContent('2 messages cannot be read');
  });

  it('shows one of the two on a phone', async () => {
    setNarrow(true);
    await openApp('/messages/message-1');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'A company needs something',
    );
    fireEvent.click(screen.getByRole('link', { name: /Messages$/, current: false }));
    await settled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Messages');
  });
});
