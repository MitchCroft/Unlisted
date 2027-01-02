import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import {
  NADIA,
  type PretendInvitation,
  type PretendPasswordLink,
  type World,
} from '../server/pretend/world.js';

/** All data is synthetic. */
const TOKEN = 'marker-token-of-a-link';
const LINK = `/link#${TOKEN}`;
const EMAIL = 'kim@example.org';
const PASSWORD = 'marker a long password';
const invitation: PretendInvitation = {
  ...{ id: 'link-1', email: EMAIL, endsAt: '2027-01-07T09:30:00.000Z', isOpen: true },
  token: TOKEN,
};

const open = (address = LINK, ...changes: readonly ((world: World) => void)[]) => {
  const pretend = new PretendServer();
  Object.assign(pretend.world, { signedIn: false, invitations: [invitation] });
  for (const each of changes) each(pretend.world);
  return openApp(address, pretend);
};
const signedIn = (world: World) => {
  world.signedIn = true;
};
const page = () => screen.getByRole('main');
const title = () => screen.getByRole('heading', { level: 1 });
const press = async (name: string) => {
  fireEvent.click(within(page()).getByRole('button', { name }));
  await settled();
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const fill = (name = 'Kim Example', password = PASSWORD) => {
  type('Your name', name);
  type('Password', password);
};
/** Everything that anybody could find the token in, but the memory of the page. */
const inSight = () =>
  [
    window.location.href,
    JSON.stringify(window.history.state),
    document.documentElement.outerHTML,
    ...[window.localStorage, window.sessionStorage].map((storage) => JSON.stringify(storage)),
    document.cookie,
    document.title,
  ].join('\n');

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe('[links] the token of a link', () => {
  it('leaves the address bar before anything else happens, and takes no step in the history', async () => {
    const replaced = vi.spyOn(window.history, 'replaceState');
    const pushed = vi.spyOn(window.history, 'pushState');
    const pretend = new PretendServer();
    Object.assign(pretend.world, { signedIn: false, invitations: [invitation] });
    const at: string[] = [];
    const { fetch } = pretend;
    Object.assign(pretend, {
      fetch: (...asks: Parameters<typeof fetch>) => {
        at.push(window.location.href);
        return fetch(...asks);
      },
    });
    await openApp(LINK, pretend);
    expect(at.length).toBeGreaterThan(1);
    expect(at.every((address) => address.endsWith('/link'))).toBe(true);
    // The first one is that of the test itself, which opens the page.
    expect(replaced.mock.calls.slice(1)).toEqual([[null, '', '/link']]);
    expect(pushed).not.toHaveBeenCalled();
  });

  it('is nowhere but in the body of the requests, from the first picture to the last', async () => {
    const logged = (['log', 'warn', 'error', 'info', 'debug'] as const).map((each) =>
      vi.spyOn(console, each),
    );
    const { asked } = await open();
    expect(inSight()).not.toContain(TOKEN);
    fill('');
    await press('Make my account');
    expect(inSight()).not.toContain(TOKEN);
    fill();
    await press('Make my account');
    expect(title()).toHaveTextContent('Set up your requests');
    expect(inSight()).not.toContain(TOKEN);
    expect(window.location.pathname).toBe('/');
    expect(JSON.stringify(asked.map(({ url }) => url))).not.toContain(TOKEN);
    expect(asked.filter(({ body }) => JSON.stringify([body]).includes(TOKEN))).toHaveLength(2);
    expect(JSON.stringify(logged.flatMap(({ mock }) => mock.calls))).not.toContain(TOKEN);
  });

  it('is not shown with a failure either', async () => {
    const pretend = new PretendServer();
    pretend.world.signedIn = false;
    pretend.behave({ kind: 'fails', problemCode: 'APP-01' }, 'lookAtLink');
    await openApp(LINK, pretend);
    expect(page()).toHaveTextContent('APP-01');
    expect(inSight()).not.toContain(TOKEN);
    Object.assign(pretend.world, { invitations: [invitation] });
    pretend.behave({ kind: 'works' }, 'lookAtLink');
    await press('Try again');
    expect(title()).toHaveTextContent('You are invited to Unlisted');
  });

  it('is gone after the page was loaded again, and the page says what to do', async () => {
    const { asked } = await open('/link');
    expect(title()).toHaveTextContent('Open the link once more');
    expect(page()).toHaveTextContent('It still works if you have not used it');
    expect(asked.filter(({ url }) => url.includes('/links/'))).toEqual([]);
    await press('Go to the start page');
    expect(title()).toHaveTextContent('Sign in');
    expect(window.location.pathname).toBe('/');
  });

  it('is taken as well when a second link is pasted into the same tab', async () => {
    const other = { ...invitation, id: 'link-2', email: 'lee@example.org', token: 'marker-second' };
    await open(LINK, (world) => {
      world.invitations = [invitation, other];
    });
    fill();
    window.location.hash = '#marker-second';
    await settled();
    await settled();
    expect(window.location.href).toMatch(/\/link$/);
    expect(screen.getByLabelText('Email address')).toHaveValue('lee@example.org');
    // What was typed for the other one is gone with it.
    expect(screen.getByLabelText('Your name')).toHaveValue('');
    expect(inSight()).not.toContain('marker-second');
  });

  it('means nothing on any other page', async () => {
    await open(`/#${TOKEN}`, signedIn);
    expect(title()).toHaveTextContent('6 things to do');
    expect(window.location.pathname).toBe('/');
  });
});

describe('[links] opening a link', () => {
  it('changes nothing, however often, and only the button does', async () => {
    for (const _ of [1, 2, 3]) {
      const { changes, pretend, unmount } = await open();
      expect(changes().map(({ url }) => url)).toEqual(['/api/links/look']);
      expect(pretend.world.invitations).toEqual([invitation]);
      expect(pretend.world.otherAccounts.some(({ email }) => email === EMAIL)).toBe(false);
      unmount();
    }
    const { pretend } = await open();
    fill();
    await press('Make my account');
    expect(pretend.world.invitations).toEqual([]);
  });
});

describe('[invitation] the page for somebody who was invited', () => {
  it('says who asks them, what the app is and which address the account has', async () => {
    await open();
    expect(title()).toHaveTextContent('You are invited to Unlisted');
    expect(title()).toHaveFocus();
    expect(document.title).toBe('You are invited to Unlisted - Unlisted');
    expect(page()).toHaveTextContent('Whoever looks after this Unlisted has invited you');
    expect(page()).toHaveTextContent('companies that collect and sell');
    expect(page()).toHaveTextContent('You decide');
    const address = screen.getByLabelText('Email address');
    expect(address).toHaveValue(EMAIL);
    expect(address).toHaveAttribute('readonly');
    expect(address).toHaveAttribute('autocomplete', 'username');
    expect(screen.getByLabelText('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(page()).toHaveTextContent('At least 12 characters');
    expect(page()).toHaveTextContent(
      'Nobody else knows the password, also not whoever invited you',
    );
    // Nobody learns from a link who looks after the app.
    expect(page()).not.toHaveTextContent('Zoe');
  });

  it('makes the account and signs them in, with nobody in it and no admin right', async () => {
    const { asked, pretend, tabs } = await open();
    fill();
    await press('Make my account');
    expect(asked.filter(({ method }) => method !== 'GET').map(({ url }) => url)).toEqual([
      '/api/links/look',
      '/api/links/invitation',
      '/api/session',
    ]);
    expect(title()).toHaveTextContent('Set up your requests');
    expect(title()).toHaveFocus();
    expect(pretend.world).toMatchObject({ displayName: 'Kim Example', role: 'user', email: EMAIL });
    expect(screen.queryByRole('link', { name: 'Accounts' })).toBeNull();
    expect(tabs.told).toEqual(['signed-in']);
  });

  it('says what is wrong beside each field, and asks nobody', async () => {
    const { changes } = await open();
    await press('Make my account');
    const [name, password] = [
      screen.getByLabelText('Your name'),
      screen.getByLabelText('Password'),
    ];
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveFocus();
    expect(password).toHaveAccessibleDescription(/Choose a password/);
    fill('Kim', 'too short');
    await press('Make my account');
    expect(password).toHaveAccessibleDescription(/12 characters/);
    expect(password).toHaveFocus();
    fireEvent.click(screen.getByLabelText('Show the password'));
    expect(password).toHaveAttribute('type', 'text');
    expect(changes()).toHaveLength(1);
  });

  it('shows what the server finds wrong as well, and keeps what was typed', async () => {
    const pretend = new PretendServer();
    Object.assign(pretend.world, { signedIn: false, invitations: [invitation] });
    const problems = [{ field: 'displayName', message: 'The name is not possible.' }];
    const body = { statusCode: 400, error: 'Error', message: 'No', problems };
    await openApp(LINK, pretend);
    pretend.behave({ kind: 'answers', status: 400, body }, 'acceptInvitation');
    fill();
    await press('Make my account');
    expect(screen.getByLabelText('Your name')).toHaveAccessibleDescription(/not possible/);
    expect(screen.getByLabelText('Password')).toHaveValue(PASSWORD);
  });

  it('says that the account is made when signing in does not work right after it', async () => {
    const pretend = new PretendServer();
    Object.assign(pretend.world, { signedIn: false, invitations: [invitation] });
    pretend.behave({ kind: 'no-connection' }, 'signIn');
    await openApp(LINK, pretend);
    fill();
    await press('Make my account');
    expect(title()).toHaveTextContent('Your account is made');
    expect(title()).toHaveFocus();
    expect(page()).toHaveTextContent(EMAIL);
    await press('Go to sign in');
    expect(title()).toHaveTextContent('Sign in');
    expect(window.location.pathname).toBe('/');
  });

  it('can be used by somebody who did not hear that it has worked', async () => {
    const pretend = new PretendServer();
    Object.assign(pretend.world, { signedIn: false, invitations: [invitation] });
    pretend.behave({ kind: 'loses-answer' }, 'acceptInvitation');
    await openApp(LINK, pretend);
    fill();
    await press('Make my account');
    expect(screen.getByRole('alert')).toBeVisible();
    pretend.behave({ kind: 'works' }, 'acceptInvitation');
    await press('Make my account');
    expect(title()).toHaveTextContent('This link does not work');
    expect(page()).toHaveTextContent('If you have used it already, sign in');
  });
});

describe('[invitation] a link that does nothing', () => {
  /** One that was used or withdrawn, and one that ran out. */
  const over: readonly World['invitations'][] = [[], [{ ...invitation, isOpen: false }]];

  it('gives one page for all of them, with a code and what to do', async () => {
    const said: string[] = [];
    for (const invitations of over) {
      const { unmount } = await open(LINK, (world) => {
        world.invitations = invitations;
      });
      said.push(page().textContent);
      unmount();
    }
    const { unmount } = await open(`/link#${'x'.repeat(300)}`);
    said.push(page().textContent);
    unmount();
    expect(new Set(said).size).toBe(1);
    expect(said[0]).toMatch(/This link does not work, or not any more.*SIGNIN-18/);
    expect(said[0]).toContain('Ask whoever gave it to you for a new one');
  });

  it('is found out at the end as well, when it happens while the page is open', async () => {
    const { pretend } = await open();
    fill();
    pretend.world.invitations = [];
    await press('Make my account');
    expect(title()).toHaveTextContent('This link does not work, or not any more');
    expect(title()).toHaveFocus();
    await press('Go to sign in');
    expect(title()).toHaveTextContent('Sign in');
  });

  it('changes nothing when an account got the address in between', async () => {
    const { pretend } = await open();
    pretend.world.otherAccounts = pretend.world.otherAccounts.map((its) =>
      its.id === NADIA ? { ...its, email: EMAIL } : its,
    );
    fill();
    await press('Make my account');
    expect(title()).toHaveTextContent('There is an account with this address already');
    expect(page()).toHaveTextContent('Nothing was changed');
    expect(pretend.world.invitations).toHaveLength(1);
  });

  it.each(['before', 'after'] as const)(
    'says that nobody signs in with a password here: %s the page was opened',
    async (when) => {
      const { pretend } = await open(LINK, (world) => {
        world.takesPasswords = when === 'after';
        world.service = { name: 'Our home' };
      });
      if (when === 'after') {
        fill();
        pretend.world.takesPasswords = false;
        await press('Make my account');
      }
      expect(title()).toHaveTextContent('Signing in with a password is switched off');
      expect(page()).toHaveTextContent('so this link does nothing');
      await press('Go to sign in');
      expect(page()).toHaveTextContent('Our home');
    },
  );

  it('asks to wait after too many, and can be tried again', async () => {
    const pretend = new PretendServer();
    pretend.world.signedIn = false;
    const details = { seconds: 120 };
    const body = { statusCode: 429, error: 'Error', message: 'No', reason: 'wait', details };
    pretend.behave({ kind: 'answers', status: 429, body }, 'lookAtLink');
    await openApp(LINK, pretend);
    expect(page()).toHaveTextContent('Wait 2 minutes, then try again.');
    pretend.world.invitations = [invitation];
    pretend.behave({ kind: 'works' }, 'lookAtLink');
    await press('Try again');
    expect(title()).toHaveTextContent('You are invited to Unlisted');
  });
});

describe('[invitation] somebody who is signed in already', () => {
  it('reads who that is and what happens then, and can go back without using the link', async () => {
    const { pretend } = await open(LINK, signedIn);
    expect(title()).toHaveTextContent('You are invited to Unlisted');
    expect(page()).toHaveTextContent('You are signed in as Zoe, zoe@example.org');
    expect(page()).toHaveTextContent('a second account');
    await press('Go back to Unlisted');
    expect(title()).toHaveTextContent('6 things to do');
    expect(window.location.pathname).toBe('/');
    expect(pretend.world.invitations).toEqual([invitation]);
    expect(pretend.world.signedIn).toBe(true);
  });

  it('is in the new account afterwards, and sees nothing of the one before', async () => {
    const { tabs } = await open(LINK, signedIn);
    fill();
    await press('Make my account');
    expect(title()).toHaveTextContent('Set up your requests');
    expect(document.body).not.toHaveTextContent('Ben Example');
    expect(tabs.told).toEqual(['signed-in']);
  });

  it('is told how to get into the new one when the browser stays in the one before', async () => {
    const pretend = new PretendServer();
    pretend.world.invitations = [invitation];
    pretend.behave({ kind: 'no-connection' }, 'signIn');
    await openApp(LINK, pretend);
    fill();
    await press('Make my account');
    expect(title()).toHaveTextContent('Your account is made');
    expect(page()).toHaveTextContent('Zoe is still signed in here. Sign out first');
    await press('Go back to Unlisted');
    expect(title()).toHaveTextContent('6 things to do');
  });
});

const NEW_ONE = 'marker another password';
const forNadia: PretendPasswordLink = {
  ...{ id: 'link-9', account: NADIA, endsAt: '2027-01-01T09:30:00.000Z', token: TOKEN },
};
/** The page of a link for a new password of Nadia. */
const openForNadia = (...changes: readonly ((world: World) => void)[]) =>
  open(
    LINK,
    (world) => {
      world.passwordLinks = [forNadia];
    },
    ...changes,
  );
const SAVE = 'Save the new password';

describe('[reset-link] the page for somebody who chooses a new password', () => {
  it('says whose account it is and what follows, before anything is typed', async () => {
    const { changes } = await openForNadia();
    expect(title()).toHaveTextContent('Choose a new password');
    expect(title()).toHaveFocus();
    expect(document.title).toBe('Choose a new password - Unlisted');
    const field = screen.getByLabelText('New password');
    for (const words of [
      'for the account of Nadia Example, nadia@example.org',
      'The old password stops working',
      'signed out of this account',
      'Everything in the account stays as it is',
      'If this is not your account, close this page',
      'also not whoever gave you the link',
    ]) {
      const said = within(page()).getByText((_, element) => {
        const its = element?.textContent ?? '';
        const inside = [...(element?.children ?? [])].some((each) =>
          each.textContent.includes(words),
        );
        return its.includes(words) && !inside;
      });
      expect(said.compareDocumentPosition(field)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(field).toHaveAttribute('autocomplete', 'new-password');
    // So that the browser saves it with the right name.
    expect(screen.getByLabelText('Email address')).toHaveValue('nadia@example.org');
    expect(screen.getByLabelText('Email address')).toHaveAttribute('readonly');
    expect(screen.queryByLabelText('Your name')).toBeNull();
    expect(page()).not.toHaveTextContent('Zoe');
    expect(changes().map(({ url }) => url)).toEqual(['/api/links/look']);
  });

  it('saves it, signs nobody in, and leads to the page where everybody signs in', async () => {
    const { changes, pretend, tabs } = await openForNadia();
    type('New password', NEW_ONE);
    await press(SAVE);
    expect(changes().map(({ url, body }) => [url, body])).toEqual([
      ['/api/links/look', { token: TOKEN }],
      ['/api/links/password', { token: TOKEN, password: NEW_ONE }],
    ]);
    expect(title()).toHaveTextContent('Your new password is saved');
    expect(title()).toHaveFocus();
    expect(page()).toHaveTextContent('Sign in with nadia@example.org and the new password');
    expect(pretend.world).toMatchObject({ signedIn: false, passwordLinks: [] });
    expect(tabs.told).toEqual([]);
    expect(inSight()).not.toContain(TOKEN);
    expect(inSight()).not.toContain(NEW_ONE);
    await press('Go to sign in');
    expect(title()).toHaveTextContent('Sign in');
    expect(window.location.pathname).toBe('/');
    type('Email address', 'nadia@example.org');
    type('Password', NEW_ONE);
    await press('Sign in');
    expect(pretend.world).toMatchObject({ signedIn: true, displayName: 'Nadia Example' });
  });

  it('says what is wrong beside the field, and asks nobody', async () => {
    const { changes } = await openForNadia();
    const field = screen.getByLabelText('New password');
    for (const [typed, says] of [
      ['', /Choose a password/],
      ['too short', /12 characters/],
    ] as const) {
      type('New password', typed);
      await press(SAVE);
      expect(field).toHaveAccessibleDescription(says);
      expect(field).toHaveFocus();
    }
    expect(changes()).toHaveLength(1);
  });

  it('says that the link does not work, also to somebody who did not hear that it has', async () => {
    const { pretend } = await openForNadia();
    pretend.behave({ kind: 'loses-answer' }, 'usePasswordLink');
    type('New password', NEW_ONE);
    await press(SAVE);
    expect(screen.getByRole('alert')).toBeVisible();
    pretend.behave({ kind: 'works' }, 'usePasswordLink');
    await press(SAVE);
    expect(title()).toHaveTextContent('This link does not work, or not any more');
    expect(page()).toHaveTextContent('If you have used it already, sign in');
    expect(page()).not.toHaveTextContent('Nadia');
  });

  it('tells somebody else who is signed in that nothing of theirs changes, and it does not', async () => {
    const { pretend, tabs } = await openForNadia(signedIn);
    expect(page()).toHaveTextContent('You are signed in as Zoe, zoe@example.org');
    expect(page()).toHaveTextContent('nothing in the account that you are signed in with');
    type('New password', NEW_ONE);
    await press(SAVE);
    expect(page()).toHaveTextContent('Zoe is still signed in here. Sign out first');
    await press('Go back to Unlisted');
    expect(title()).toHaveTextContent('6 things to do');
    expect(pretend.world).toMatchObject({ signedIn: true, displayName: 'Zoe' });
    expect(tabs.told).toEqual([]);
  });

  it('signs out somebody who is signed in with that account, here and in every tab', async () => {
    const { tabs } = await open(LINK, signedIn, (world) => {
      world.passwordLinks = [{ ...forNadia, account: world.accountId }];
    });
    expect(page()).toHaveTextContent('You are signed in with this account');
    type('New password', NEW_ONE);
    await press(SAVE);
    expect(title()).toHaveTextContent('Your new password is saved');
    expect(page()).not.toHaveTextContent('still signed in');
    expect(tabs.told).toEqual(['signed-out']);
    await press('Go to sign in');
    expect(title()).toHaveTextContent('Sign in');
  });
});
