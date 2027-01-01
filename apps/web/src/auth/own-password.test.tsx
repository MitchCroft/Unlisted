import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROUTES } from '@unlisted/core';
import { WRONG } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';

/** All data is synthetic. */
const OLD = 'marker of a password';
const NEW = 'marker of a new one';
const OLD_FIELD = 'The password that you have now';
const NEW_FIELD = 'The new password';

beforeEach(() => {
  window.sessionStorage.clear();
});

const button = (name: string) => screen.queryByRole('button', { name });
const field = (label: string) => screen.getByLabelText(label);
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const type = (oldPassword: string, newPassword: string) => {
  fireEvent.change(field(OLD_FIELD), { target: { value: oldPassword } });
  fireEvent.change(field(NEW_FIELD), { target: { value: newPassword } });
};
const there = () => screen.getByRole('region', { name: 'Your password' });
const world = (change: Partial<PretendServer['world']> = {}) => {
  const pretend = new PretendServer();
  Object.assign(pretend.world, change);
  return pretend;
};
const openForm = async (pretend = world()) => {
  const opened = await openApp('/account', pretend);
  await press('Change your password');
  return opened;
};

describe('[own-password] changing the password under "Your account"', () => {
  it('asks for the old one and a new one, and says that every other browser is signed out', async () => {
    const { changes, tabs } = await openForm();
    expect(field(OLD_FIELD)).toHaveFocus();
    expect(there()).toHaveTextContent(
      'After that, you are signed out everywhere else. In this browser, you stay signed in.',
    );
    type(OLD, NEW);
    await press('Change the password');
    expect(changes()).toEqual([
      {
        ...{ method: 'POST', url: ROUTES.changePassword.url },
        body: { oldPassword: OLD, newPassword: NEW },
      },
    ]);
    expect(within(there()).getByRole('status')).toHaveTextContent(
      'Your password is changed. You are signed out everywhere else.',
    );
    expect(screen.queryByLabelText(OLD_FIELD)).toBeNull();
    // The keys go on here, and not at the top of the page.
    expect(there()).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
    // The other tabs have the same new session, and ask for what they have to bring along with a change.
    expect(tabs.told).toEqual(['signed-in']);
    await press('Change your password');
    expect(field(OLD_FIELD)).toHaveValue('');
    expect(there()).not.toHaveTextContent('Your password is changed');
  });

  it('tells a password manager what each field is, and whose password it is', async () => {
    await openForm();
    expect(field(OLD_FIELD)).toHaveAttribute('autocomplete', 'current-password');
    expect(field(NEW_FIELD)).toHaveAttribute('autocomplete', 'new-password');
    const name = there().querySelector('[autocomplete="username"]');
    expect(name).toHaveValue('zoe@example.org');
    expect(name).not.toBeVisible();
    for (const label of [OLD_FIELD, NEW_FIELD]) {
      expect(field(label)).toHaveAttribute('type', 'password');
      expect(field(label)).toHaveAttribute('autocapitalize', 'none');
    }
    fireEvent.click(screen.getByLabelText('Show both passwords'));
    expect(field(OLD_FIELD)).toHaveAttribute('type', 'text');
    expect(field(NEW_FIELD)).toHaveAttribute('type', 'text');
  });

  it('says the only rule beside the field, and before it asks the server', async () => {
    const { changes } = await openForm();
    expect(field(NEW_FIELD)).toHaveAccessibleDescription(
      'At least 12 characters. A few random words work well.',
    );
    await press('Change the password');
    expect(field(OLD_FIELD)).toHaveFocus();
    expect(field(OLD_FIELD)).toHaveAccessibleDescription('Enter the password that you have now.');
    expect(field(NEW_FIELD)).toHaveAccessibleDescription(/Enter a new password/);
    type(OLD, 'eleven-char');
    await press('Change the password');
    expect(field(NEW_FIELD)).toHaveFocus();
    expect(field(NEW_FIELD)).toHaveAccessibleDescription(/Use at least 12 characters/);
    expect(changes()).toEqual([]);
    type(OLD, 'aaaaaaaaaaaa');
    await press('Change the password');
    expect(changes()).toHaveLength(1);
  });

  it('asks for the old one again when it is wrong, and keeps the new one', async () => {
    const { changes } = await openForm();
    type(WRONG, NEW);
    await press('Change the password');
    expect(screen.getByRole('alert')).toHaveTextContent(
      /This is not the password of the account.*If you do not know it, ask your admin/,
    );
    expect(field(OLD_FIELD)).toHaveValue('');
    expect(field(OLD_FIELD)).toHaveFocus();
    expect(field(NEW_FIELD)).toHaveValue(NEW);
    fireEvent.change(field(OLD_FIELD), { target: { value: OLD } });
    await press('Change the password');
    expect(changes()).toHaveLength(2);
    expect(within(there()).getByRole('status')).toHaveTextContent('Your password is changed');
  });

  it.each([
    [{ reason: 'wait', details: { seconds: 540 } }, /Too many tries.*Wait 9 minutes/],
    [{ reason: 'no-password', details: {} }, /This account has no password.*Nothing was changed/],
    [{ reason: 'passwords-off', details: {} }, /switched off.*Nothing was changed/],
  ] as const)('says why it did not work: %j', async (refusal, says) => {
    const pretend = world();
    pretend.behave({ kind: 'refuses', refusal }, 'changePassword');
    await openForm(pretend);
    type(OLD, NEW);
    await press('Change the password');
    expect(screen.getByRole('alert')).toHaveTextContent(says);
  });

  it('shows what the server says about the new one beside its field', async () => {
    const pretend = world();
    const problems = [{ field: 'newPassword', message: 'Password: Use at least 12 characters' }];
    const body = { statusCode: 400, error: 'Bad Request', message: 'No', problems };
    pretend.behave({ kind: 'answers', status: 400, body }, 'changePassword');
    await openForm(pretend);
    type(OLD, NEW);
    await press('Change the password');
    expect(field(NEW_FIELD)).toHaveAccessibleDescription(/^Use at least 12 characters/);
    expect(field(OLD_FIELD)).toHaveValue(OLD);
  });

  it('goes away with Cancel, and nothing is sent', async () => {
    const { changes } = await openForm();
    type(OLD, NEW);
    await press('Cancel');
    expect(screen.queryByLabelText(OLD_FIELD)).toBeNull();
    expect(there()).toContainElement(document.activeElement as HTMLElement);
    await press('Change your password');
    expect(field(OLD_FIELD)).toHaveValue('');
    expect(field(NEW_FIELD)).toHaveValue('');
    expect(changes()).toEqual([]);
  });

  it.each([{ canDisconnect: false, signedInWith: 'service' }, { takesPasswords: false }] as const)(
    'is not offered where there is none to change: %j',
    async (change) => {
      await openApp('/account', world(change));
      expect(screen.getByRole('heading', { name: 'Your account' })).toBeInTheDocument();
      expect(button('Change your password')).toBeNull();
      expect(screen.queryByRole('region', { name: 'Your password' })).toBeNull();
    },
  );
});
