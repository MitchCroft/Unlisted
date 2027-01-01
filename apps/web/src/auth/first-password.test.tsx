import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest';
import { ROUTES } from '@unlisted/core';
import { AT_THE_SERVICE } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import frame from '../ui/frame.css?raw';

/** All data is synthetic. */
const NAME = 'Our home';
const TYPED = 'marker horse battery staple';
const CHOOSE = { method: 'POST', url: ROUTES.chooseFirstPassword.url, body: { password: TYPED } };

beforeEach(() => {
  window.sessionStorage.clear();
});

/** Somebody whose account the service made. */
const world = (change: Partial<PretendServer['world']> = {}) => {
  const pretend = new PretendServer();
  Object.assign(pretend.world, {
    ...{ service: { name: NAME }, connectedWith: { email: 'zoe@example.org' } },
    ...{ signedInWith: 'service', canDisconnect: false },
    ...change,
  });
  return pretend;
};
const justSignedIn = () => world({ hasSignedInAnew: true });

const region = (name: string) => screen.queryByRole('region', { name });
const yours = () => screen.getByRole('region', { name: 'Your password' });
const field = () => screen.queryByLabelText('New password for Unlisted');
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const type = (password = TYPED) => {
  fireEvent.change(screen.getByLabelText('New password for Unlisted'), {
    target: { value: password },
  });
};

describe('[own-password] the first password, for an account from the service', () => {
  it('sends somebody to the service first, and says why', async () => {
    const { changes, left } = await openApp('/account', world());
    expect(yours()).toHaveTextContent(/has none.*when Our home does not work/);
    expect(yours()).toHaveTextContent(/sign in at Our home once more.*found this page open/);
    expect(field()).toBeNull();
    expect(screen.queryByText(/password is changed there/)).toBeNull();
    // The way out of the only way is next to it.
    expect(region(`Your account at ${NAME}`)).toHaveTextContent(
      'It cannot be disconnected, because Our home is the only way to sign in to this account. ' +
        'Choose a password first.',
    );
    await press('Choose a password');
    expect(changes()).toEqual([
      { method: 'POST', url: ROUTES.beginFirstPassword.url, body: undefined },
    ]);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it('takes it right after that, and then the account has both ways', async () => {
    const { changes, pretend, tabs } = await openApp('/account', justSignedIn());
    expect(yours()).toHaveTextContent(/signed out everywhere else/);
    expect(field()).toHaveAttribute('autocomplete', 'new-password');
    expect(field()).toHaveAttribute('type', 'password');
    // So that a password manager knows whose it is.
    expect(document.querySelector('input[autocomplete="username"]')).toHaveValue('zoe@example.org');
    fireEvent.click(screen.getByLabelText('Show the password'));
    expect(field()).toHaveAttribute('type', 'text');
    type();
    await press('Save the password');
    expect(changes()).toEqual([CHOOSE]);
    const how = screen.getByRole('region', { name: 'How you sign in' });
    expect(within(how).getByRole('status')).toHaveTextContent(
      'Your password is saved. You are signed out everywhere else.',
    );
    expect(how).toHaveTextContent(`You sign in with ${NAME}, or with your email address and a`);
    expect(how).toContainElement(document.activeElement as HTMLElement);
    expect(field()).toBeNull();
    // From now on it can be changed, and the service can go.
    expect(button('Change your password')).toBeInTheDocument();
    expect(button(`Disconnect from ${NAME}`)).toBeInTheDocument();
    expect(pretend.world.signedInWith).toBe('local');
    expect(tabs.told).toEqual(['signed-in']);
    expect(screen.queryByDisplayValue(TYPED)).toBeNull();
  });

  it('says what is wrong with one before it asks the server', async () => {
    const { changes } = await openApp('/account', justSignedIn());
    await press('Save the password');
    expect(field()).toBeInvalid();
    expect(field()).toHaveFocus();
    expect(yours()).toHaveTextContent('Enter a new password.');
    type('eleven-char');
    await press('Save the password');
    expect(field()).toBeInvalid();
    expect(yours()).toHaveTextContent(/at least 12 characters/i);
    expect(changes()).toEqual([]);
  });

  it('shows what the server finds wrong with one', async () => {
    const pretend = justSignedIn();
    const problems = [{ field: 'password', message: 'Password: Use something else.' }];
    const body = { statusCode: 400, error: 'Bad Request', message: 'No', problems };
    pretend.behave({ kind: 'answers', status: 400, body }, 'chooseFirstPassword');
    await openApp('/account', pretend);
    type();
    await press('Save the password');
    expect(field()).toBeInvalid();
    expect(field()).toHaveFocus();
    expect(yours()).toHaveTextContent('Use something else.');
  });

  it('leads to the service again when it took too long', async () => {
    const pretend = justSignedIn();
    await openApp('/account', pretend);
    pretend.world.hasSignedInAnew = false;
    type();
    await press('Save the password');
    expect(yours()).toHaveTextContent(/took too long.*\(SIGNIN-13\).*Nothing was changed/);
    expect(field()).toBeNull();
    expect(button('Choose a password')).toBeInTheDocument();
    expect(yours()).toContainElement(document.activeElement as HTMLElement);
  });

  it('says that another account has the address, and who can help', async () => {
    const pretend = justSignedIn();
    const refusal = { reason: 'address-taken', details: {}, problemCode: 'SIGNIN-17' } as const;
    const body = { statusCode: 409, error: 'Conflict', message: 'No', ...refusal };
    pretend.behave({ kind: 'answers', status: 409, body }, 'chooseFirstPassword');
    await openApp('/account', pretend);
    type();
    await press('Save the password');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /Another account signs in with your address \(SIGNIN-17\).*Ask your admin/,
    );
  });

  it('asks to wait when too many others do the same', async () => {
    const pretend = justSignedIn();
    const refusal = { reason: 'wait', details: { seconds: 5 } } as const;
    pretend.behave({ kind: 'refuses', refusal }, 'chooseFirstPassword');
    await openApp('/account', pretend);
    type();
    await press('Save the password');
    expect(screen.getByRole('alert')).toHaveTextContent(/Wait a minute/);
    // What was typed stays, because nothing is wrong with it.
    expect(field()).toHaveValue(TYPED);
  });

  it.each([
    ['time-unknown', /Our home does not say when you signed in \(SIGNIN-17\).*Ask your admin/],
    ['not-anew', /let you through without a new sign-in \(SIGNIN-17\).*Wait a minute/],
    [
      'another-person',
      /Somebody else signed in at Our home \(SIGNIN-17\).*belongs to this account/,
    ],
    ['again', /took too long, or began in another browser \(SIGNIN-13\).*Nothing was changed/],
    ['denied', /Our home refused the sign-in \(SIGNIN-12\)/],
    ['not-possible', /does not work at the moment \(APP-01\)/],
  ])('says why it did not work at the service: %s', async (outcome, says) => {
    window.sessionStorage.setItem('unlisted-back-to', '/account');
    await openApp(`/?service=${outcome}`, world());
    expect(window.location.pathname).toBe('/account');
    expect(yours()).toHaveTextContent(says);
    expect(region(`Your account at ${NAME}`)).not.toHaveTextContent(/SIGNIN|APP-01/);
    expect(button('Choose a password')).toBeInTheDocument();
    expect(yours()).not.toHaveTextContent('connected');
  });

  it('keeps each message on the page away from what is below it', async () => {
    const style = document.createElement('style');
    style.textContent = frame;
    document.head.append(style);
    onTestFinished(() => {
      style.remove();
    });
    const space = (role: 'status' | 'alert') => {
      const [shown] = screen.getAllByRole(role).filter((one) => one.textContent !== '');
      if (shown === undefined) throw new Error('There is no message');
      return getComputedStyle(shown).marginBottom;
    };
    window.sessionStorage.setItem('unlisted-back-to', '/account');
    const refused = await openApp('/?service=not-anew', world());
    expect(space('status')).toBe('12px');
    refused.unmount();
    const pretend = justSignedIn();
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'wait', details: { seconds: 5 } } },
      'chooseFirstPassword',
    );
    const waits = await openApp('/account', pretend);
    type();
    await press('Save the password');
    expect(space('alert')).toBe('12px');
    waits.unmount();
    await openApp('/account', justSignedIn());
    type();
    await press('Save the password');
    expect(space('status')).toBe('12px');
  });

  it.each([
    ['time-unknown', /does not say when you signed in \(SIGNIN-17\)/],
    ['not-anew', /without a new sign-in \(SIGNIN-17\)/],
    ['another-person', /Somebody else signed in at Our home \(SIGNIN-17\)/],
  ])('says it also to somebody whose session is over by then: %s', async (outcome, says) => {
    await openApp(`/?service=${outcome}`, world({ signedIn: false }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('No password was saved');
    expect(document.querySelector('main')).toHaveTextContent(says);
    expect(button(`Sign in with ${NAME}`)).toBeInTheDocument();
  });

  it.each([
    ['there are no passwords to sign in with', { takesPasswords: false }],
    ['the account has one', { canDisconnect: true }],
    ['the account is not connected', { connectedWith: undefined, canDisconnect: true }],
  ])('is not offered when %s', async (_what, change) => {
    await openApp('/account', world({ hasSignedInAnew: true, ...change }));
    expect(field()).toBeNull();
    expect(button('Choose a password')).toBeNull();
    expect(screen.queryByText(/Choose a password first/)).toBeNull();
  });

  it.each(['has-password', 'passwords-off', 'not-connected'] as const)(
    'shows the page as it is now when somebody else was faster: %s',
    async (reason) => {
      for (const route of ['beginFirstPassword', 'chooseFirstPassword'] as const) {
        const pretend = route === 'beginFirstPassword' ? world() : justSignedIn();
        const { unmount } = await openApp('/account', pretend);
        pretend.behave({ kind: 'refuses', refusal: { reason, details: {} } }, route);
        pretend.world[reason === 'passwords-off' ? 'takesPasswords' : 'canDisconnect'] =
          reason !== 'passwords-off';
        if (route === 'chooseFirstPassword') type();
        await press(route === 'beginFirstPassword' ? 'Choose a password' : 'Save the password');
        const how = screen.getByRole('region', { name: 'How you sign in' });
        expect(within(how).getByRole('status')).toHaveTextContent(
          'No password was saved. This page was out of date, and is up to date now.',
        );
        expect(field()).toBeNull();
        expect(button('Choose a password')).toBeNull();
        expect(how).toContainElement(document.activeElement as HTMLElement);
        unmount();
      }
    },
  );
});
