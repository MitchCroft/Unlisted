import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROUTES } from '@unlisted/core';
import { AT_THE_SERVICE, WRONG } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';

/** All data is synthetic. */
const NAME = 'Our home';
const WAITS = { email: 'zoe@example.org', isVerified: true, displayName: 'Zoe Example' };
const TYPED = 'marker of a password';

beforeEach(() => {
  window.sessionStorage.clear();
});

const heading = (name: string | RegExp) => screen.queryByRole('heading', { name, level: 1 });
const button = (name: string) => screen.queryByRole('button', { name });
const field = () => screen.queryByLabelText('Your password for Unlisted');
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const type = (password = TYPED) => {
  fireEvent.change(screen.getByLabelText('Your password for Unlisted'), {
    target: { value: password },
  });
};
const said = (): string => document.querySelector('main')?.textContent ?? '';
const world = (change: Partial<PretendServer['world']> = {}) => {
  const pretend = new PretendServer();
  Object.assign(pretend.world, { service: { name: NAME }, ...change });
  return pretend;
};

describe('[account-link] somebody from the service whose address has an account', () => {
  const comesBack = (change: Partial<PretendServer['world']> = {}) =>
    world({ signedIn: false, waits: WAITS, ...change });

  it('enters its password once, and is signed in at the page that they wanted', async () => {
    window.sessionStorage.setItem('unlisted-back-to', '/account');
    const { changes, pretend } = await openApp('/?service=address-taken', comesBack());
    expect(heading('There is already an account with your address')).toHaveFocus();
    expect(said()).toContain(`At ${NAME}, you are signed in as Zoe Example, zoe@example.org.`);
    expect(said()).not.toContain('only if that is you');
    type();
    await press('Connect and sign in');
    expect(heading('Your account')).toBeInTheDocument();
    expect(changes()).toEqual([
      { method: 'POST', url: ROUTES.connectAndSignIn.url, body: { password: TYPED } },
    ]);
    expect(pretend.world.connectedWith).toEqual({ email: WAITS.email });
    expect(window.location.href).toBe(`${window.location.origin}/account`);
  });

  it('is the same page whatever account that is, and says what to do without a password', async () => {
    await openApp('/?service=address-taken', comesBack());
    // It may be the account of somebody else, so the page does not know anything about it.
    expect(said()).not.toMatch(/has a password|belongs|created|admin account/);
    expect(said()).toMatch(/never had one, ask your admin and give them the code SIGNIN-03/);
    expect(button('Sign in with another account')).toBeInTheDocument();
    expect(said()).toContain(`sign out of ${NAME} first`);
    await press('Sign in another way');
    expect(heading('Sign in')).toHaveFocus();
  });

  it('is asked to look twice when the service does not vouch for the address', async () => {
    const waits = { ...WAITS, isVerified: false };
    await openApp('/?service=address-taken', comesBack({ waits }));
    expect(said()).toMatch(
      /Go on only if that is you.*Our home does not say whether this address is confirmed/,
    );
    // Some services say so of every address.
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that the password is not right, and takes another one', async () => {
    const { changes } = await openApp('/?service=address-taken', comesBack());
    await press('Connect and sign in');
    expect(field()).toBeInvalid();
    expect(field()).toHaveFocus();
    expect(changes()).toEqual([]);
    type(WRONG);
    await press('Connect and sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(/This is not the password of the account/);
    expect(field()).toHaveValue('');
    expect(field()).toHaveFocus();
    type();
    await press('Connect and sign in');
    expect(heading('6 things to do')).toBeInTheDocument();
  });

  it('is asked first when the account would be no admin any more', async () => {
    const pretend = comesBack({ role: 'admin', losesAdminRight: true });
    const { changes } = await openApp('/?service=address-taken', pretend);
    type();
    await press('Connect and sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /You would not be an admin any more.*not in the group for admins.*Everything else stays/,
    );
    expect(pretend.world.signedIn).toBe(false);
    // What was typed is still there, and counts for the answer.
    await press('Connect, and be no admin');
    expect(pretend.world).toMatchObject({ signedIn: true, role: 'user' });
    expect(changes().map(({ body }) => body)).toEqual([
      { password: TYPED },
      { password: TYPED, withoutAdminRight: true },
    ]);
  });

  it.each([
    ['person-has-account', /You have another account here with Our home.*Nothing was changed/],
    ['account-has-service', /connected with somebody else at Our home already.*ask your admin/],
    ['not-let-in', /You may not use Unlisted with this account at Our home.*Ask your admin/],
  ] as const)('is told that nothing was changed: %s', async (reason, says) => {
    const pretend = comesBack();
    pretend.behave({ kind: 'refuses', refusal: { reason, details: {} } }, 'connectAndSignIn');
    await openApp('/?service=address-taken', pretend);
    type();
    await press('Connect and sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(says);
  });

  it('has to wait after too many tries', async () => {
    const pretend = comesBack();
    const refusal = { reason: 'wait', details: { seconds: 540 } } as const;
    pretend.behave({ kind: 'refuses', refusal }, 'connectAndSignIn');
    await openApp('/?service=address-taken', pretend);
    type();
    await press('Connect and sign in');
    expect(screen.getByRole('alert')).toHaveTextContent(/Too many tries.*Wait 9 minutes/);
  });

  it('goes to the service again when it took too long', async () => {
    const pretend = comesBack();
    const first = await openApp('/?service=address-taken', pretend);
    pretend.world.waits = undefined;
    type();
    await press('Connect and sign in');
    expect(heading('Signing in was not finished')).toHaveFocus();
    expect(field()).toBeNull();
    first.unmount();
    // The same for a browser that has kept no cookie.
    await openApp('/?service=address-taken', pretend);
    expect(heading('Signing in was not finished')).toBeInTheDocument();
    expect(button(`Sign in with ${NAME}`)).toBeInTheDocument();
  });

  it('can connect it again after they have disconnected it', async () => {
    const waits = { ...WAITS, email: 'zoe.private@example.org', isVerified: false };
    const { pretend } = await openApp('/?service=disconnected', comesBack({ waits }));
    expect(heading(`Your account is not connected with ${NAME} any more`)).toHaveFocus();
    expect(said()).toContain('Enter its password to connect it again.');
    // The address is not what leads to the account here.
    expect(said()).not.toContain('only if that is you');
    type();
    await press('Connect and sign in');
    expect(pretend.world.signedIn).toBe(true);
  });

  it('works without passwords to sign in with', async () => {
    await openApp('/?service=address-taken', comesBack({ takesPasswords: false }));
    expect(field()).toBeInTheDocument();
    expect(button('Sign in another way')).toBeNull();
  });
});

describe('[account-link] connecting the own account', () => {
  const ways = () => screen.getByRole('region', { name: 'How you sign in' });
  const there = () => screen.getByRole('region', { name: `Your account at ${NAME}` });

  it('is not offered without a service', async () => {
    await openApp('/account', world({ service: undefined }));
    expect(ways()).toHaveTextContent('You sign in with your email address and a password.');
    expect(screen.queryByRole('region', { name: /Your account at/ })).toBeNull();
  });

  it('leads to the service, and nothing is connected before the password', async () => {
    const pretend = world();
    const first = await openApp('/account', pretend);
    expect(there()).toHaveTextContent(/not connected with this one.*stay as they are/);
    await press(`Connect with ${NAME}`);
    expect(first.changes()).toEqual([
      { method: 'POST', url: ROUTES.beginToConnect.url, body: undefined },
    ]);
    expect(first.left).toEqual([AT_THE_SERVICE]);
    first.unmount();

    pretend.world.waits = { ...WAITS, email: 'zoe.private@example.org' };
    const { changes } = await openApp('/account', pretend);
    expect(there()).toHaveTextContent(
      `At ${NAME}, you are signed in as Zoe Example, zoe.private@example.org.`,
    );
    expect(there()).toHaveTextContent('The address may be another one than here.');
    expect(pretend.world.connectedWith).toBeUndefined();
    type();
    await press('Connect');
    expect(changes()).toEqual([
      { method: 'POST', url: ROUTES.connectOwn.url, body: { password: TYPED } },
    ]);
    expect(within(there()).getByRole('status')).toHaveTextContent('Your account is connected.');
    expect(there()).toHaveTextContent('It is connected, as zoe.private@example.org.');
    expect(ways()).toHaveTextContent(
      `You sign in with ${NAME}, or with your email address and a password.`,
    );
    expect(there()).toContainElement(document.activeElement as HTMLElement);
  });

  it('can be done with another account there', async () => {
    const { left } = await openApp('/account', world({ waits: WAITS }));
    expect(there()).not.toHaveTextContent('another one than here');
    await press('Use another account there');
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it.each([
    ['again', /took too long, or began in another browser \(SIGNIN-13\).*Nothing was connected/],
    ['denied', /Our home refused the sign-in \(SIGNIN-12\).*pressed Cancel there/],
    ['not-possible', /does not work at the moment \(APP-01\)/],
    [
      'not-anew-to-connect',
      /Our home let you through without a new sign-in \(SIGNIN-16\).*nothing was connected\. Wait a minute and try again\./,
    ],
  ])('says on this page that it did not work: %s', async (outcome, says) => {
    window.sessionStorage.setItem('unlisted-back-to', '/account');
    await openApp(`/?service=${outcome}`, world());
    expect(window.location.pathname).toBe('/account');
    expect(window.location.search).toBe('');
    expect(there()).toHaveTextContent(says);
    // Once: whoever comes here again later has not just come from the service.
    fireEvent.click(screen.getByRole('link', { name: 'Go to the start page' }));
    await settled();
    window.history.back();
    await settled();
    await settled();
    expect(heading('Your account')).toBeInTheDocument();
    expect(there()).not.toHaveTextContent(says);
  });

  it('says it also to somebody whose session is over by then', async () => {
    await openApp('/?service=not-anew-to-connect', world({ signedIn: false }));
    expect(heading('Nothing was connected')).toBeInTheDocument();
    expect(said()).toMatch(/without a new sign-in \(SIGNIN-16\)/);
    expect(said()).not.toContain('password was saved');
    expect(button(`Sign in with ${NAME}`)).toBeInTheDocument();
  });

  it('says it nowhere else, also not later', async () => {
    await openApp('/?service=denied', world());
    expect(heading('6 things to do')).toBeInTheDocument();
    expect(said()).not.toContain('refused');
  });

  it('says that it took too long, and offers the way there again', async () => {
    const pretend = world({ waits: WAITS });
    await openApp('/account', pretend);
    pretend.world.waits = undefined;
    type();
    await press('Connect');
    expect(there()).toHaveTextContent(/took too long.*Nothing was connected/);
    expect(button(`Connect with ${NAME}`)).toBeInTheDocument();
  });
});

describe('[account-link] disconnecting the own account', () => {
  const there = () => screen.getByRole('region', { name: `Your account at ${NAME}` });
  const connected = { connectedWith: { email: WAITS.email }, signedInWith: 'service' } as const;

  it('asks for the password, keeps somebody signed in, and says what stays', async () => {
    const { changes, pretend, tabs } = await openApp('/account', world(connected));
    await press(`Disconnect from ${NAME}`);
    expect(field()).toHaveFocus();
    expect(there()).toHaveTextContent(
      /only with your email address and your password\. Everything in your account stays as it is/,
    );
    expect(changes()).toEqual([]);
    await press('Cancel');
    expect(field()).toBeNull();
    await press(`Disconnect from ${NAME}`);
    type(WRONG);
    await press('Disconnect');
    expect(screen.getByRole('alert')).toHaveTextContent('This is not the password');
    expect(pretend.world.connectedWith).toEqual({ email: WAITS.email });
    type();
    await press('Disconnect');
    expect(changes().at(-1)).toEqual({
      ...{ method: 'POST', url: ROUTES.disconnectOwn.url },
      body: { password: TYPED },
    });
    expect(within(there()).getByRole('status')).toHaveTextContent(
      `Your account is not connected with ${NAME} any more.`,
    );
    expect(button(`Connect with ${NAME}`)).toBeInTheDocument();
    expect(heading('Your account')).toBeInTheDocument();
    // The other tabs have the same new session, and ask for what they have to bring along with a change.
    expect(tabs.told).toEqual(['signed-in']);
  });

  it.each([{ canDisconnect: false }, { takesPasswords: false }])(
    'is not offered when it is the only way to sign in: %j',
    async (change) => {
      await openApp('/account', world({ ...connected, ...change }));
      expect(there()).toHaveTextContent(
        `It cannot be disconnected, because ${NAME} is the only way to sign in to this account.`,
      );
      expect(button(`Disconnect from ${NAME}`)).toBeNull();
      expect(field()).toBeNull();
    },
  );

  it('is not offered any more when passwords were switched off since the page was opened', async () => {
    const { pretend } = await openApp('/account', world(connected));
    await press(`Disconnect from ${NAME}`);
    pretend.world.takesPasswords = false;
    type();
    await press('Disconnect');
    expect(there()).toHaveTextContent('It cannot be disconnected');
    expect(field()).toBeNull();
  });
});
