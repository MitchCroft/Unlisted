import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NADIA, NOW, TOM, type OtherAccount, type World } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

/** All data is synthetic. Zoe is signed in, and an admin. */
const LIST = '/admin/accounts';
const PAGE = `${LIST}/${NADIA}`;
const ENDS = '2027-01-01T09:30:00.000Z';
const MAKE = 'Make a link for a new password';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const open = (at: string, ...changes: readonly ((world: World) => void)[]) => {
  const pretend = new PretendServer();
  for (const each of changes) each(pretend.world);
  return openApp(at, pretend);
};
const change = (id: string, to: Partial<OtherAccount>) => (world: World) => {
  world.otherAccounts = world.otherAccounts.map((its) => (its.id === id ? { ...its, ...to } : its));
};
const withLink = (world: World) => {
  world.passwordLinks = [{ id: 'link-1', account: NADIA, endsAt: ENDS, token: 'marker-before' }];
};
const page = () => screen.getByRole('main');
const part = () => within(page()).queryByRole('region', { name: 'New password' });
const question = () => screen.getByRole('dialog');
const press = async (name: string, where = page()) => {
  fireEvent.click(within(where).getByRole('button', { name }));
  await settled();
};
const card = () => screen.queryByRole('region', { name: 'The link for Nadia Example' });
const make = async (button = MAKE) => {
  await press(button);
  await press('Make the link', question());
};

describe('[reset-link] an admin makes a link for a new password', () => {
  it('after reading that whoever has it gets into the account, and that it is recorded', async () => {
    const { changes } = await open(PAGE);
    await press(MAKE);
    for (const words of [
      'Make a link for a new password of Nadia Example?',
      'Whoever has this link gets into the account',
      'with everything in it',
      'works once, for 24 hours',
      'signed out everywhere',
      'The audit trail records that you made it',
    ]) {
      expect(question()).toHaveTextContent(words);
    }
    expect(question()).not.toHaveTextContent('is an admin');
    expect(changes()).toEqual([]);
    await press('Cancel', question());
    expect(changes()).toEqual([]);
    expect(card()).toBeNull();
    await make();
    expect(changes()).toEqual([
      { method: 'POST', url: `/api/admin/accounts/${NADIA}/password-link`, body: undefined },
    ]);
  });

  it('gets it once, with how to pass it on, and then sees only that it is open', async () => {
    const { pretend, unmount } = await open(PAGE);
    await make();
    expect(card()).toHaveFocus();
    for (const words of [
      'https://unlisted.example.org/link#made-up-token-new-1',
      'You see it only now',
      'Unlisted sends nothing',
      'It works once, until 1 January, 9:30 am',
      'Whoever has it gets into the account',
    ]) {
      expect(card()).toHaveTextContent(words);
    }
    expect(part()).toHaveTextContent('A link is open until 1 January, 9:30 am');
    unmount();
    await openApp(PAGE, pretend);
    expect(document.body).not.toHaveTextContent('made-up-token');
    expect(part()).toHaveTextContent('A link is open until 1 January, 9:30 am');
  });

  it('for another admin too, and the question says what that means', async () => {
    await open(PAGE, change(NADIA, { role: 'admin' }));
    await press(MAKE);
    expect(question()).toHaveTextContent('Nadia Example is an admin, so whoever has it is one too');
    await press('Make the link', question());
    expect(card()).not.toBeNull();
  });

  it('a second time, which ends the one before', async () => {
    const { pretend } = await open(PAGE, withLink);
    await press('Make a new link');
    expect(question()).toHaveTextContent('The link that is open now stops working');
    await press('Make the link', question());
    expect(pretend.world.passwordLinks).toHaveLength(1);
    expect(card()).toHaveTextContent('An earlier link for this account does not work any more');
  });

  it('sees that one is open when only the answer got lost', async () => {
    const { pretend } = await open(PAGE);
    pretend.behave({ kind: 'loses-answer' }, 'makePasswordLink');
    await make();
    expect(page()).toHaveTextContent('nobody can look up the link');
    expect(part()).toHaveTextContent('A link is open until');
    expect(card()).toBeNull();
  });

  it('reads that nothing was made when the account has changed in the meantime', async () => {
    const { pretend } = await open(PAGE);
    change(NADIA, { status: 'disabled' })(pretend.world);
    await make();
    expect(page()).toHaveTextContent('No link was made');
    expect(part()).toHaveTextContent('Switch the account on first');
    expect(part()).toHaveTextContent('New password');
    expect(pretend.world.passwordLinks).toEqual([]);
  });
});

describe('[reset-link] an open link', () => {
  it('stands in the list, without which one it is', async () => {
    await open(LIST, withLink);
    const row = (name: RegExp) => screen.getByRole('link', { name });
    expect(row(/Nadia/)).toHaveTextContent(/Link for a new password$/);
    expect(row(/Tom/)).not.toHaveTextContent('Link');
  });

  it('is withdrawn after a question, and the one that was just made goes with it', async () => {
    const { pretend } = await open(PAGE);
    await make();
    await press('Withdraw the link');
    expect(question()).toHaveTextContent('Withdraw the link for Nadia Example?');
    expect(question()).toHaveTextContent('The password of now stays');
    await press('Withdraw', question());
    expect(pretend.world.passwordLinks).toEqual([]);
    expect(page()).toHaveTextContent('The link for Nadia Example is withdrawn.');
    expect(document.activeElement).toHaveTextContent('is withdrawn');
    expect(document.body).not.toHaveTextContent('made-up-token');
    expect(within(page()).getByRole('button', { name: MAKE })).toBeEnabled();
  });

  it('goes from the page with the account that is switched off', async () => {
    await open(PAGE);
    await make();
    await press('Switch this account off');
    await press('Switch off', question());
    expect(document.body).not.toHaveTextContent('made-up-token');
    expect(part()).toHaveTextContent('Switch the account on first');
  });

  it('stays on the page when that cannot be loaded again right after it was made', async () => {
    const { pretend } = await open(PAGE);
    pretend.behave({ kind: 'no-connection' }, 'accounts');
    await make();
    expect(card()).toHaveTextContent('made-up-token-new-1');
  });

  it('was used or ended already when it is gone, and the page says so', async () => {
    const { pretend } = await open(PAGE, withLink);
    pretend.world.passwordLinks = [];
    await press('Withdraw the link');
    await press('Withdraw', question());
    expect(page()).toHaveTextContent('The link for Nadia Example was gone already');
  });
});

describe('[reset-link] where there is no link to make', () => {
  it.each<[string, string, (world: World) => void, string]>([
    ['switched off', TOM, () => undefined, 'Switch the account on first'],
    ['only with the service', NADIA, change(NADIA, { has: ['service'] }), 'has no password'],
  ])('says why: %s', async (_, id, changed, words) => {
    await open(`${LIST}/${id}`, changed);
    expect(part()).toHaveTextContent(words);
    expect(within(page()).queryByRole('button', { name: MAKE })).toBeNull();
  });

  it('leads to the own account for the own password', async () => {
    await open(`${LIST}/account-1`);
    expect(within(page()).queryByRole('button', { name: MAKE })).toBeNull();
    expect(part()).toHaveTextContent('you need the old one');
    // The only admin has nobody else to ask.
    expect(part()).toHaveTextContent('a command on the computer that runs Unlisted');
    fireEvent.click(within(page()).getByRole('link', { name: 'Your account' }));
    await settled();
    expect(window.location.pathname).toBe('/account');
  });

  it('says nothing about it while nobody signs in with a password', async () => {
    await open(PAGE, withLink, (world) => {
      world.takesPasswords = false;
      world.service = { name: 'Our home' };
      world.connectedWith = { email: 'zoe@example.org' };
    });
    expect(part()).toBeNull();
  });

  it('is not for somebody who lost the admin right a moment ago', async () => {
    const { pretend } = await open(PAGE);
    pretend.world.role = 'user';
    await make();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'You are no admin any more',
    );
    expect(pretend.world.passwordLinks).toEqual([]);
  });
});
