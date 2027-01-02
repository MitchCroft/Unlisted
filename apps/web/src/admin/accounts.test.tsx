import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NADIA, TOM, type OtherAccount, type World } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
});

/** All data is synthetic. Zoe is signed in, and an admin. */
const LIST = '/admin/accounts';
const OWN = `${LIST}/account-1`;
const pageOf = (id: string) => `${LIST}/${id}`;
const change = (id: string, to: Partial<OtherAccount>) => (world: World) => {
  world.otherAccounts = world.otherAccounts.map((its) => (its.id === id ? { ...its, ...to } : its));
};
const nadiaIsAdmin = change(NADIA, { role: 'admin' });
const open = (address: string, ...changes: readonly ((world: World) => void)[]) => {
  const pretend = new PretendServer();
  for (const each of changes) each(pretend.world);
  return openApp(address, pretend);
};
const withService = (world: World) => {
  world.service = { name: 'Our home' };
  world.adminGroup = 'unlisted-admins';
};

const page = () => screen.getByRole('main');
const title = () => screen.getByRole('heading', { level: 1 });
const button = (name: string) => within(page()).getByRole('button', { name });
const press = async (name: string) => {
  fireEvent.click(button(name));
  await settled();
};
const question = () => screen.getByRole('dialog');
const answer = async (name: string) => {
  fireEvent.click(within(question()).getByRole('button', { name }));
  await settled();
};

describe('[admin-role] the list of accounts', () => {
  it('is in the menu of an admin, with the own account first, and leads to each', async () => {
    await open('/', nadiaIsAdmin);
    const [menu] = screen.getAllByRole('navigation');
    if (menu === undefined) throw new Error('Expected a menu');
    fireEvent.click(within(menu).getByRole('link', { name: 'Accounts' }));
    await settled();
    expect(title()).toHaveTextContent('Accounts');
    const rows = within(page()).getAllByRole('link', { name: /@example\.org/ });
    expect(rows.map(({ textContent }) => textContent)).toEqual([
      expect.stringMatching(/Zoe.*zoe@example\.org.*Admin, you$/),
      expect.stringMatching(/Nadia Example.*nadia@example\.org.*Admin$/),
      expect.stringMatching(/Tom Example.*tom@example\.org.*Switched off$/),
    ]);
    fireEvent.click(rows[1] ?? page());
    await settled();
    expect(title()).toHaveTextContent('Nadia Example');
    expect(page()).toHaveTextContent('nadia@example.org');
  });

  it('says who cannot sign in, and why on their page', async () => {
    const without = (world: World) => {
      withService(world);
      world.takesPasswords = false;
      world.connectedWith = { email: 'zoe@example.org' };
    };
    const { unmount } = await open(LIST, without, change(TOM, { has: ['service'] }));
    expect(screen.getByRole('link', { name: /Nadia/ })).toHaveTextContent(/Cannot sign in$/);
    unmount();
    const other = change(NADIA, { has: ['password', 'another-service'] });
    await open(pageOf(NADIA), without, other);
    expect(page()).toHaveTextContent(
      'Cannot sign in, because signing in with a password is off here, and the sign-in service of this account is not set here any more',
    );
  });

  it.each([LIST, pageOf(NADIA), OWN])(
    'is there for no user, and nothing is asked: %s',
    async (at) => {
      const { asked } = await open(at, (world) => {
        world.role = 'user';
      });
      expect(title()).toHaveTextContent('This page does not exist');
      expect(asked.filter(({ url }) => url.includes('/admin/'))).toEqual([]);
      expect(screen.queryByRole('link', { name: 'Accounts' })).toBeNull();
    },
  );

  it('offers nothing that is not there yet, and says nothing about people', async () => {
    for (const at of [LIST, pageOf(NADIA)]) {
      const { unmount } = await open(at);
      expect(page()).not.toHaveTextContent(/reset|new password|link/i);
      // Inviting has a page of its own.
      const invite = within(page()).queryAllByText(/invit/i);
      expect(invite.map(({ textContent }) => textContent)).toEqual(
        at === LIST ? ['Invite somebody'] : [],
      );
      expect(page()).not.toHaveTextContent(/Ben Example|\d+ (people|person|compan)/);
      unmount();
    }
  });

  it('says that there is no such account for another address', async () => {
    await open(pageOf('ffffffff-0000-4000-8000-000000000001'));
    expect(title()).toHaveTextContent('There is no such account');
  });
});

describe('[admin-role] the page of an account', () => {
  it.each([
    {
      ...{ name: 'Switch this account off', yes: 'Switch off', url: 'disable', body: undefined },
      says: [
        ...['signed out at once, in every browser', 'Nothing is deleted'],
        ...['The people in this account stay, with their requests and consents'],
        ...[
          'starts nothing in the name of this account any more',
          'Work that has begun goes on to its end, but of the letters, only those still go that are being sent right now.',
        ],
        ...['switched on again'],
      ],
      then: 'The account of Nadia Example is switched off.',
      next: 'Switch this account on',
    },
    {
      ...{ name: 'Make Nadia Example an admin', yes: 'Make an admin', url: 'role' },
      body: { role: 'admin' },
      says: ['counts at once', 'also from you', 'still sees no letters and no replies of others'],
      then: 'Nadia Example is an admin now.',
      next: 'Take the admin right back',
    },
  ])('asks first, and does it then: $name', async ({ name, yes, url, body, says, then, next }) => {
    const { changes } = await open(pageOf(NADIA));
    await press(name);
    for (const words of says) expect(question()).toHaveTextContent(words);
    expect(changes()).toEqual([]);
    await answer('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(changes()).toEqual([]);

    await press(name);
    await answer(yes);
    expect(changes()).toEqual([{ method: 'POST', url: `/api${pageOf(NADIA)}/${url}`, body }]);
    const said = within(page()).getByRole('status');
    expect(said).toHaveTextContent(then);
    expect(said.parentElement).toHaveFocus();
    expect(button(next)).toBeEnabled();
  });

  it('takes the right back, and can give it again', async () => {
    const { pretend } = await open(pageOf(NADIA), nadiaIsAdmin);
    await press('Take the admin right back');
    expect(question()).toHaveTextContent('Take the admin right from Nadia Example?');
    expect(question()).toHaveTextContent('keeps the account and everything in it');
    await answer('Take it back');
    expect(page()).toHaveTextContent('Nadia Example is no admin any more.');
    expect(button('Make Nadia Example an admin')).toBeEnabled();
    expect(pretend.world.otherAccounts.every(({ role }) => role === 'user')).toBe(true);
  });

  it('switches an account on again, and says what comes back with it', async () => {
    await open(pageOf(TOM));
    expect(page()).toHaveTextContent('Switch the account on first.');
    expect(within(page()).queryByRole('button', { name: /an admin/ })).toBeNull();
    await press('Switch this account on');
    expect(question()).toHaveTextContent('can sign in again, in the same way as before');
    expect(question()).toHaveTextContent('does not begin again by itself');
    expect(question()).not.toHaveTextContent('is an admin');
    await answer('Switch on');
    expect(page()).toHaveTextContent('The account of Tom Example is switched on.');
    expect(button('Switch this account off')).toBeEnabled();
  });

  it('says that a former admin comes back as one, and lets the right be taken before', async () => {
    await open(pageOf(TOM), change(TOM, { role: 'admin' }));
    await press('Switch this account on');
    expect(question()).toHaveTextContent('Tom Example is an admin again.');
    await answer('Cancel');
    await press('Take the admin right back');
    await answer('Take it back');
    expect(page()).toHaveTextContent('Switch the account on first.');
  });

  it('says when somebody still cannot sign in once the account is on', async () => {
    await open(pageOf(TOM), change(TOM, { has: ['another-service'] }));
    await press('Switch this account on');
    expect(question()).toHaveTextContent('still cannot sign in, because the sign-in service');
  });

  it('keeps the question open and sends once, however often somebody presses', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'slow', ms: 30 }, 'disableAccount');
    const { changes } = await openApp(pageOf(NADIA), pretend);
    await press('Switch this account off');
    const yes = within(question()).getByRole('button', { name: 'Switch off' });
    for (let times = 0; times < 3; times += 1) fireEvent.click(yes);
    await settled();
    expect(changes()).toHaveLength(1);
  });

  it('says it when the server cannot do it', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'disableAccount');
    await openApp(pageOf(NADIA), pretend);
    await press('Switch this account off');
    await answer('Switch off');
    const problem = within(page()).getByRole('alert');
    expect(problem).toHaveTextContent(/./);
    expect(page()).not.toHaveTextContent('The account of Nadia Example is switched off.');
    expect(button('Switch this account off')).toBeEnabled();
  });

  it('shows how it is now when the answer got lost on the way', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'loses-answer' }, 'disableAccount');
    await openApp(pageOf(NADIA), pretend);
    await press('Switch this account off');
    await answer('Switch off');
    expect(within(page()).getByRole('alert')).toBeInTheDocument();
    expect(button('Switch this account on')).toBeEnabled();
  });
});

describe('[admin-role] the last admin who can sign in', () => {
  it('reads why they stay one before they press, and a press changes nothing', async () => {
    const { changes } = await open(OWN);
    expect(page()).toHaveTextContent(
      'You are the last admin who can sign in. Make somebody else an admin first',
    );
    expect(page()).toHaveTextContent('so this account stays on');
    for (const name of ['Give up your admin right', 'Switch this account off']) {
      const off = button(name);
      expect(off).toHaveAttribute('aria-disabled', 'true');
      expect(off).toHaveAccessibleDescription(/You are the last admin who can sign in/);
      await press(name);
      expect(screen.queryByRole('dialog')).toBeNull();
    }
    expect(changes()).toEqual([]);
  });

  it('is named on the page of somebody else too, who has no way in themselves', async () => {
    // Zoe is still signed in, and nobody could sign in to her account any more.
    await open(pageOf(NADIA), nadiaIsAdmin, (world) => {
      world.canDisconnect = false;
    });
    expect(page()).toHaveTextContent('This is the last admin who can sign in.');
    expect(button('Take the admin right back')).toHaveAttribute('aria-disabled', 'true');
  });

  it('is found out by the server when it happens while the page is open', async () => {
    const { pretend } = await open(OWN, nadiaIsAdmin);
    nadiaLosesIt(pretend.world);
    await press('Give up your admin right');
    await answer('Give it up');
    expect(within(page()).getByRole('alert')).toHaveTextContent(
      'Nothing was changedIn the meantime, this has become the last admin who can sign in.',
    );
    expect(button('Give up your admin right')).toHaveAttribute('aria-disabled', 'true');
  });
  const nadiaLosesIt = change(NADIA, { role: 'user' });
});

describe('[admin-role] what an admin does to themselves', () => {
  it('giving up the right is told as what it is, and the menu knows it at once', async () => {
    const { tabs, pretend } = await open(OWN, nadiaIsAdmin);
    await press('Give up your admin right');
    expect(question()).toHaveTextContent('Give up your admin right?');
    expect(question()).toHaveTextContent('You cannot give it back to yourself');
    expect(question()).toHaveTextContent('Only another admin can.');
    await answer('Give it up');
    expect(pretend.world.role).toBe('user');
    expect(title()).toHaveTextContent('You are no admin any more');
    expect(title()).toHaveFocus();
    expect(screen.queryByRole('link', { name: 'Accounts' })).toBeNull();
    // Another tab asks again who is signed in.
    expect(tabs.told).toContain('signed-in');
  });

  it('switching off the own account signs them out here and in every tab', async () => {
    const { tabs, pretend } = await open(OWN, nadiaIsAdmin);
    await press('Switch this account off');
    expect(question()).toHaveTextContent('Switch off your own account?');
    expect(question()).toHaveTextContent('You cannot switch it on again yourself');
    await answer('Switch off');
    expect(pretend.world.signedIn).toBe(false);
    expect(title()).toHaveTextContent('Sign in');
    expect(document.body).toHaveTextContent('You are signed out');
    expect(tabs.told).toContain('signed-out');
  });

  it('has lost the right when somebody took it a moment ago, and is told so', async () => {
    const { pretend, changes } = await open(pageOf(TOM), nadiaIsAdmin);
    pretend.world.role = 'user';
    await press('Switch this account on');
    await answer('Switch on');
    expect(changes()).toHaveLength(1);
    expect(title()).toHaveTextContent('You are no admin any more');
    expect(pretend.world.otherAccounts.find(({ id }) => id === TOM)?.status).toBe('disabled');
  });
});

describe('[admin-role] an account whose right the group of the service decides', () => {
  const ofService = change(NADIA, { has: ['service'] });

  it.each(['admin', 'user'] as const)(
    'shows who decides and has no button for it: %s',
    async (role) => {
      await open(pageOf(NADIA), withService, ofService, change(NADIA, { role }));
      expect(page()).toHaveTextContent(
        'This is decided at Our home, and not here: whoever is in its group unlisted-admins is an admin.',
      );
      expect(page()).toHaveTextContent('Signs in withOur home');
      const names = within(page())
        .getAllByRole('button')
        .map(({ textContent }) => textContent);
      expect(names).toEqual(['Switch this account off']);
    },
  );

  it('is asked about again while somebody is signed in, and the page says so', async () => {
    await open(pageOf(NADIA), withService, ofService);
    expect(page()).toHaveTextContent(
      'Unlisted looks at it each time somebody signs in there, and also while they use Unlisted, usually every 15 minutes.',
    );
  });

  it('is no right that a new admin could take, and the question says so', async () => {
    const { unmount } = await open(pageOf(NADIA), withService);
    await press('Make Nadia Example an admin');
    expect(question()).toHaveTextContent(
      'can switch them off, also yours. Nadia Example can also take the admin right from others, unless the group unlisted-admins at Our home decides about it.',
    );
    expect(question()).not.toHaveTextContent('also from you');
    unmount();
    // Without a group, nobody is an exception.
    await open(pageOf(NADIA), withService, (world) => {
      world.adminGroup = undefined;
    });
    await press('Make Nadia Example an admin');
    expect(question()).toHaveTextContent('also from you');
    expect(question()).not.toHaveTextContent('unless');
  });

  it('is why the last admin reads that the next one can also come from the group', async () => {
    const { unmount } = await open(OWN, withService);
    const how =
      'Somebody else has to become an admin first, here or in the group unlisted-admins at Our home';
    for (const name of ['Give up your admin right', 'Switch this account off']) {
      expect(button(name)).toHaveAccessibleDescription(
        new RegExp(`^You are the last admin who can sign in.*${how}`),
      );
    }
    expect(page()).not.toHaveTextContent('Make somebody else an admin first');
    unmount();
    await open(OWN, withService, (world) => {
      world.adminGroup = undefined;
    });
    expect(button('Switch this account off')).toHaveAccessibleDescription(
      /Make somebody else an admin first/,
    );
  });

  it('can be switched off all the same, unless it is the last one', async () => {
    const { unmount } = await open(pageOf(NADIA), withService, ofService);
    await press('Switch this account off');
    await answer('Switch off');
    expect(page()).toHaveTextContent('The account of Nadia Example is switched off.');
    unmount();
    await open(pageOf(NADIA), withService, ofService, nadiaIsAdmin, (world) => {
      world.canDisconnect = false;
    });
    expect(button('Switch this account off')).toHaveAccessibleDescription(
      /This is the last admin who can sign in, so this account stays on/,
    );
  });

  it('is an admin again only as long as the group says so, and the question says it', async () => {
    const admin = change(NADIA, { role: 'admin', status: 'disabled' });
    await open(pageOf(NADIA), withService, ofService, admin);
    await press('Switch this account on');
    expect(question()).toHaveTextContent(
      'is an admin again. At the next sign-in with Our home, its group unlisted-admins decides.',
    );
    expect(question()).not.toHaveTextContent('take the right back first');
  });

  it('is changed like every other one where no group decides', async () => {
    await open(pageOf(NADIA), withService, ofService, (world) => {
      world.adminGroup = undefined;
    });
    expect(button('Make Nadia Example an admin')).toBeEnabled();
  });
});
