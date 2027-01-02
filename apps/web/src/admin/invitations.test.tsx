import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, type PretendInvitation, type World } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

const PAGE = '/admin/invitations';
/** All data is synthetic. Zoe is signed in, and an admin. */
const invitation = (
  email: string,
  endsAt: string,
  more: Partial<PretendInvitation> = {},
): PretendInvitation => ({
  ...{ id: `id of ${email}`, email, endsAt, isOpen: true, token: `token of ${email}` },
  ...more,
});
const KIM = invitation('kim@example.org', '2027-01-06T09:30:00.000Z');
const LEE = invitation('lee@example.org', '2026-12-29T09:30:00.000Z', { isOpen: false });
/** Whoever made it is no admin any more. */
const MAX = invitation('max@example.org', '2027-01-05T09:30:00.000Z', { isOpen: false });

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'clipboard');
});

const open = (...changes: readonly ((world: World) => void)[]) => {
  const pretend = new PretendServer();
  for (const each of changes) each(pretend.world);
  return openApp(PAGE, pretend);
};
const three = (world: World) => {
  world.invitations = [KIM, LEE, MAX];
};
const page = () => screen.getByRole('main');
const title = () => screen.getByRole('heading', { level: 1 });
const press = async (name: string | RegExp, within_ = page()) => {
  fireEvent.click(within(within_).getByRole('button', { name }));
  await settled();
};
const question = () => screen.getByRole('dialog');
const rows = () =>
  within(screen.getByRole('list', { name: 'Invitations' }))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const invite = async (email: string) => {
  fireEvent.change(screen.getByLabelText('Email address'), { target: { value: email } });
  await press('Make a link');
};

describe('[invitation] an admin invites somebody', () => {
  it('from the page with the accounts, and both belong together', async () => {
    await openApp('/admin/accounts');
    fireEvent.click(within(page()).getByRole('link', { name: 'Invite somebody' }));
    await settled();
    expect(title()).toHaveTextContent('Invite somebody');
    expect(title()).toHaveFocus();
    const [menu] = screen.getAllByRole('navigation');
    if (menu === undefined) throw new Error('Expected a menu');
    expect(within(menu).getByRole('link', { name: 'Accounts' })).toHaveAttribute('aria-current');
    fireEvent.click(within(page()).getByRole('link', { name: /All accounts/ }));
    await settled();
    expect(title()).toHaveTextContent('Accounts');
  });

  it('gets the link once, with what it does and how to pass it on', async () => {
    const { changes, pretend, unmount } = await open();
    await invite(' kim@example.org ');
    expect(changes()).toEqual([
      { method: 'POST', url: '/api/admin/invitations', body: { email: 'kim@example.org' } },
    ]);
    const made = screen.getByRole('region', { name: 'The link for kim@example.org' });
    expect(made).toHaveFocus();
    const link = 'https://unlisted.example.org/link#made-up-token-new-1';
    expect(made).toHaveTextContent(link);
    for (const words of [
      'Unlisted sends nothing',
      'You see it only now',
      'It works once, until 7 January, 9:30 am',
      'Whoever has it can make the account',
      'no admin',
    ]) {
      expect(made).toHaveTextContent(words);
    }
    expect(screen.getByLabelText('Email address')).toHaveValue('');
    expect(rows()).toEqual([
      expect.stringMatching(/kim@example\.org.*7 days left, until 7 January, 9:30 am/),
    ]);
    unmount();
    await openApp(PAGE, pretend);
    expect(rows()).toHaveLength(1);
    expect(document.body).not.toHaveTextContent('made-up-token');
  });

  it('copies it with one press', async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: (text: string) => Promise.resolve(copied.push(text)) },
    });
    await open();
    await invite('kim@example.org');
    await press(/^Copy/);
    expect(copied).toEqual(['https://unlisted.example.org/link#made-up-token-new-1']);
    expect(page()).toHaveTextContent('Copied');
  });

  it('can copy it by hand where the browser has no clipboard, as without https', async () => {
    await open();
    await invite('kim@example.org');
    await press(/^Copy/);
    // On a phone there are no keys to copy it with.
    expect(page()).toHaveTextContent(
      'This browser did not copy it. It is selected now, so copy it yourself.',
    );
    expect(window.getSelection()?.toString()).toBe(
      'https://unlisted.example.org/link#made-up-token-new-1',
    );
  });

  it('says what is wrong with the address, beside the field', async () => {
    const { changes } = await open();
    await press('Make a link');
    const field = screen.getByLabelText('Email address');
    expect(field).toHaveAccessibleDescription(/Enter the email address/);
    expect(field).toHaveFocus();
    expect(changes()).toEqual([]);
    await invite('not an address');
    expect(field).toHaveAccessibleDescription(/not complete/);
    await invite('Nadia@example.org');
    expect(field).toHaveAccessibleDescription(/There is an account with this address already/);
    expect(field).toHaveValue('Nadia@example.org');
    expect(screen.queryByRole('region', { name: /The link for/ })).toBeNull();
  });

  it('makes a new one for the same address, which ends the one before', async () => {
    await open(three);
    await invite('KIM@example.org');
    expect(rows().filter((row) => /kim/i.test(row))).toHaveLength(1);
    expect(page()).toHaveTextContent('An earlier link for this address does not work any more');
  });

  it('sees in the list that there is one when only the answer got lost', async () => {
    const { pretend } = await open();
    pretend.behave({ kind: 'loses-answer' }, 'invite');
    await invite('kim@example.org');
    expect(screen.getByRole('alert')).toBeVisible();
    expect(rows()).toHaveLength(1);
    expect(page()).toHaveTextContent('If it is in the list below, make a new one');
    expect(screen.getByLabelText('Email address')).toHaveValue('kim@example.org');
  });
});

describe('[invitation] the list of invitations', () => {
  it('says how long each still works, and which ones do not any more', async () => {
    await open(three);
    expect(rows()).toEqual([
      expect.stringMatching(/kim@example\.org.*6 days left, until 6 January, 9:30 am/),
      expect.stringMatching(/lee@example\.org.*Ran out on 29 December/),
      expect.stringMatching(/max@example\.org.*Does not work any more/),
    ]);
  });

  it('says how to get a new link', async () => {
    await open(three);
    expect(page()).toHaveTextContent('For a new link, enter the address once more.');
  });

  it('says it in words on the last two days', async () => {
    await open((world) => {
      world.invitations = [
        invitation('today@example.org', '2026-12-31T18:00:00.000Z'),
        invitation('tomorrow@example.org', '2027-01-01T08:15:00.000Z'),
        invitation('yesterday@example.org', '2026-12-30T08:15:00.000Z', { isOpen: false }),
      ];
    });
    expect(rows()).toEqual([
      expect.stringContaining('Ends today, 6:00 pm'),
      expect.stringContaining('Ends tomorrow, 8:15 am'),
      expect.stringContaining('Ran out yesterday'),
    ]);
  });

  it('says so if there is none', async () => {
    await open();
    expect(page()).toHaveTextContent('Nobody is invited at the moment');
  });

  it('withdraws one after a question', async () => {
    const { changes, pretend } = await open(three);
    await press('Withdraw the invitation for kim@example.org');
    expect(question()).toHaveTextContent('Withdraw the invitation for kim@example.org?');
    expect(question()).toHaveTextContent('The link stops working at once');
    expect(question()).toHaveTextContent('Unlisted does not tell');
    await press('Cancel', question());
    expect(changes()).toEqual([]);
    await press('Withdraw the invitation for kim@example.org');
    await press('Withdraw', question());
    expect(pretend.world.invitations).toEqual([LEE, MAX]);
    expect(page()).toHaveTextContent('The invitation for kim@example.org is withdrawn.');
    expect(document.activeElement).toHaveTextContent('is withdrawn');
  });

  it('removes one that is over without a question, or makes a new link for the address', async () => {
    const { pretend } = await open(three);
    await press('Remove lee@example.org from the list');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pretend.world.invitations).toEqual([KIM, MAX]);
    await invite('max@example.org');
    expect(screen.getByRole('region', { name: 'The link for max@example.org' })).toHaveFocus();
    expect(rows()).toHaveLength(2);
  });

  it('says that somebody has used it or withdrawn it when it is gone already', async () => {
    const { pretend } = await open(three);
    pretend.world.invitations = [LEE];
    await press('Withdraw the invitation for kim@example.org');
    await press('Withdraw', question());
    expect(page()).toHaveTextContent('The invitation for kim@example.org was gone already');
    expect(page()).toHaveTextContent('look whether there is an account with this address');
    expect(rows()).toHaveLength(1);
  });

  it('hides the link that was just made once it is withdrawn', async () => {
    await open();
    await invite('kim@example.org');
    await press('Withdraw the invitation for kim@example.org');
    await press('Withdraw', question());
    expect(document.body).not.toHaveTextContent('made-up-token');
  });

  it('shows one that cannot be read, which works for nobody and can go', async () => {
    const { pretend } = await open((world) => {
      world.damagedLinks = [{ id: 'damaged-1' }, {}];
    });
    expect(rows()).toEqual([
      expect.stringContaining('A link that cannot be read'),
      expect.stringContaining('A link that cannot be read'),
    ]);
    // Without an id nobody can say which one is meant.
    await press('Remove a link that cannot be read from the list');
    expect(pretend.world.damagedLinks).toEqual([{}]);
  });
});

describe('[invitation] who can invite', () => {
  it('is no user, and nothing is asked', async () => {
    const { asked } = await open((world) => {
      world.role = 'user';
    });
    expect(title()).toHaveTextContent('This page does not exist');
    expect(asked.filter(({ url }) => url.includes('/admin/'))).toEqual([]);
  });

  it('is nobody who lost the right a moment ago, and the menu knows it then', async () => {
    const { pretend } = await open(three);
    pretend.world.role = 'user';
    await invite('kim@example.org');
    expect(pretend.world.invitations).toEqual([KIM, LEE, MAX]);
    expect(screen.queryByRole('link', { name: 'Accounts' })).toBeNull();
  });

  it('is nobody while nobody signs in with a password', async () => {
    const off = (world: World) => {
      world.takesPasswords = false;
      world.service = { name: 'Our home' };
      world.connectedWith = { email: 'zoe@example.org' };
    };
    const { unmount } = await open(off, three);
    expect(page()).toHaveTextContent('Signing in with a password is switched off');
    expect(screen.queryByLabelText('Email address')).toBeNull();
    expect(rows().join(' ')).not.toContain('left');
    expect(rows()).toHaveLength(3);
    // There is no field for that now.
    expect(page()).not.toHaveTextContent('enter the address once more');
    unmount();
    const pretend = new PretendServer();
    off(pretend.world);
    await openApp('/admin/accounts', pretend);
    expect(screen.queryByRole('link', { name: 'Invite somebody' })).toBeNull();
  });
});
