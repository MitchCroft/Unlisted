import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { SignInSettingsAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
});

/** All data is synthetic. */
const PAGE = '/admin/sign-in';
type Service = NonNullable<SignInSettingsAnswer['service']>;
const SERVICE: Service = {
  accountsOfOthers: 0,
  name: 'Our home',
  address: 'https://auth.example.org/application/o/unlisted/',
  clientId: 'unlisted-client',
  returnAddress: 'https://unlisted.example.org/api/oidc/callback',
  signedOutAddress: 'https://unlisted.example.org/signed-out',
  scopes: ['openid', 'profile', 'email', 'offline_access'],
  fields: { email: 'email', emailVerified: 'email_verified', name: 'name', groups: 'groups' },
  adminGroup: 'unlisted-admins',
  userGroup: 'unlisted-users',
  makesAccounts: true,
  allowsHttp: false,
  allowsPrivateAddress: false,
  askAgainMinutes: 15,
};
const open = async (service: Partial<Service> | undefined, takesPasswords = true) => {
  const pretend = new PretendServer();
  pretend.world.signInSettings = {
    takesPasswords,
    service: service && { ...SERVICE, ...service },
  };
  return openApp(PAGE, pretend);
};
const part = (name: string) => screen.getByRole('region', { name });
const whoGetsIn = () => part('Who gets in');

describe('[oidc-admin] the page "Signing in" of an admin', () => {
  it('says how many accounts belong to another service, and that an address is not enough', async () => {
    const first = await open({ accountsOfOthers: 3 });
    const note = () => screen.getByText(/\(START-37\)|START-37/).closest('.ui-note');
    expect(note()).toHaveTextContent(/3 accounts belong to another sign-in service/);
    expect(note()).toHaveTextContent(
      /The same email address is not enough.*still there.*sign in with it, or connect the account with Our home.*set the old one again/,
    );
    first.unmount();
    const second = await open({ accountsOfOthers: 1 }, false);
    expect(note()).toHaveTextContent(/One account belongs/);
    expect(note()).not.toHaveTextContent('sign in with it');
    second.unmount();
    await open({});
    expect(document.body).not.toHaveTextContent('START-37');
  });

  it('is in the menu, shows what is set, and has nothing to change it with', async () => {
    const pretend = new PretendServer();
    pretend.world.signInSettings = { takesPasswords: true, service: SERVICE };
    await openApp('/', pretend);
    const [menu] = screen.getAllByRole('navigation');
    if (menu === undefined) throw new Error('Expected a menu');
    fireEvent.click(within(menu).getByRole('link', { name: 'Signing in' }));
    await settled();
    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { level: 1 })).toHaveTextContent('Signing in');
    for (const shown of [
      SERVICE.address,
      SERVICE.clientId,
      SERVICE.returnAddress,
      SERVICE.signedOutAddress,
      'openid, profile, email, offline_access',
      'unlisted-admins',
      'unlisted-users',
    ]) {
      expect(main).toHaveTextContent(shown);
    }
    expect(main).toHaveTextContent(/Client secret.*It is set, and never shown/);
    // Only the hint.
    expect(
      within(main)
        .getAllByRole('button')
        .map((one) => one.ariaLabel),
    ).toEqual(['More about: Return address', 'More about: Address after signing out']);
    expect(within(main).queryByRole('textbox')).toBeNull();
    expect(
      within(main).getByRole('link', { name: 'See whether the service answers' }),
    ).toHaveAttribute('href', '/admin/start-check');
  });

  it.each<[string, Partial<Service>, boolean, RegExp]>([
    [
      'both groups',
      {},
      true,
      /Whoever is in unlisted-admins or unlisted-users gets an account at the first sign-in with Our home\./,
    ],
    [
      'a list of domains',
      { userGroup: undefined, allowedDomains: ['example.org', 'mail.example.org'] },
      true,
      /Everybody whom Our home signs in with a verified address at example\.org or mail\.example\.org gets an account/,
    ],
    [
      'groups and a list of domains',
      { allowedDomains: ['example.org'] },
      true,
      /Whoever is in unlisted-admins or unlisted-users with a verified address at example\.org gets an account/,
    ],
    [
      'no limit at all',
      { adminGroup: undefined, userGroup: undefined },
      true,
      /No group for users and no domains are set, so everybody whom Our home signs in gets an account/,
    ],
    [
      'no accounts by themselves',
      { makesAccounts: false },
      true,
      /Nobody gets an account by themselves/,
    ],
    ['no passwords', {}, false, /Our home alone decides\. Whoever is in/],
  ])('says in one sentence who gets in: %s', async (_, service, takesPasswords, says) => {
    await open(service, takesPasswords);
    expect(whoGetsIn()).toHaveTextContent(says);
  });

  it('says when a change of the groups reaches somebody who is signed in', async () => {
    const first = await open({});
    expect(whoGetsIn()).toHaveTextContent(
      /looks at the groups when somebody signs in, and again every 15 minutes while they use it\. Whoever is in none of them any more is signed out/,
    );
    expect(part('Who is an admin')).toHaveTextContent(
      /decides, also while somebody is signed in\./,
    );
    // Nobody asks the service about a session that began with a password.
    const notFor =
      /only about people who came in with Our home\. Whoever signed in with a password stays signed in, also when their account is connected/;
    expect(whoGetsIn()).toHaveTextContent(notFor);
    first.unmount();
    await open({ askAgainMinutes: 1 }, false);
    expect(whoGetsIn()).toHaveTextContent(/and again every minute while they use it/);
    expect(whoGetsIn()).not.toHaveTextContent(notFor);
  });

  it('says who is an admin, and how to get back in', async () => {
    const first = await open({});
    expect(part('Who is an admin')).toHaveTextContent(
      /group unlisted-admins of Our home decides.*Whoever signs in with a password keeps the right/,
    );
    expect(part('If Our home does not work')).toHaveTextContent(/log.*code/);
    first.unmount();
    await open({ adminGroup: undefined });
    expect(part('Who is an admin')).toHaveTextContent('Our home makes nobody an admin.');
  });

  it('shows what makes the connection weaker, only where it is set', async () => {
    const first = await open({});
    expect(document.body).not.toHaveTextContent(/encryption|private network/);
    first.unmount();
    await open({ allowsHttp: true, allowsPrivateAddress: true });
    expect(part('The sign-in service')).toHaveTextContent(/encryption.*\(START-35\)/);
    expect(part('The sign-in service')).toHaveTextContent(/private network/);
  });

  it('says so when there is no service', async () => {
    await open(undefined);
    expect(screen.getByRole('main')).toHaveTextContent('Everybody signs in with a password.');
    expect(screen.queryByRole('region', { name: 'Who is an admin' })).toBeNull();
  });

  it('is there for admins only', async () => {
    const pretend = new PretendServer();
    pretend.world.role = 'user';
    const { asked } = await openApp(PAGE, pretend);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('This page does not exist');
    expect(asked.map(({ url }) => url)).not.toContain('/api/admin/sign-in');
  });
});
