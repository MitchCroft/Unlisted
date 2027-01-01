import { act, fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ROUTES, SERVICE_OUTCOMES, type Refusal, type ServiceOutcome } from '@unlisted/core';
import { AT_THE_SERVICE, SIGN_OUT_THERE } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer, type Behaviour } from '../server/pretend/pretend-server.js';
import { BEN } from '../server/pretend/world.js';

/** All data is synthetic. */
const NAME = 'Our home';
const BUTTON = `Sign in with ${NAME}`;
/** Where the tab keeps the page that somebody was at. */
const PLACE = 'unlisted-back-to';

beforeEach(() => {
  window.sessionStorage.clear();
});

const heading = (name: string | RegExp) => screen.queryByRole('heading', { name, level: 1 });
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
/** With a service and with passwords, unless the test changes it. */
const signedOut = (change: Partial<PretendServer['world']> = {}) => {
  const pretend = new PretendServer();
  Object.assign(pretend.world, { signedIn: false, service: { name: NAME }, ...change });
  return pretend;
};
const ONLY = { takesPasswords: false };
const FIRST = { needsFirstAdmin: true, takesCode: true };
const refuses = (refusal: Refusal): Behaviour => ({ kind: 'refuses', refusal });
const answers = (status: number, more: object = {}): Behaviour => ({
  kind: 'answers',
  status,
  body: { statusCode: status, error: 'Error', message: 'No', ...more },
});

describe('[oidc-login] the page to sign in', () => {
  it('has no button without a service', async () => {
    await openApp('/', signedOut({ service: undefined }));
    expect(screen.getAllByRole('button').map(({ textContent }) => textContent)).toEqual([
      'Sign in',
    ]);
    expect(document.body).not.toHaveTextContent(/service|\bor\b/);
  });

  it('has the fields and the button, and the button sends nothing that was typed', async () => {
    const { changes, left } = await openApp('/', signedOut());
    expect(heading('Sign in')).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'marker-password' } });
    // Apart from the form, so that Enter in a field never presses it.
    expect(screen.getByLabelText('Password').closest('form')).not.toContainElement(button(BUTTON));
    expect(button(BUTTON)).toHaveAttribute('type', 'button');
    await press(BUTTON);
    expect(changes()).toEqual([
      { method: 'POST', url: ROUTES.beginAtService.url, body: undefined },
    ]);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it('has only the button when passwords are off', async () => {
    const { left } = await openApp('/', signedOut(ONLY));
    expect(heading('Sign in')).toHaveFocus();
    expect(document.body).toHaveTextContent(`Use your ${NAME} account.`);
    expect(document.querySelector('input')).toBeNull();
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it.each([{}, ONLY])('names no product when the service has no name: %o', async (ways) => {
    await openApp('/', signedOut({ service: {}, ...ways }));
    expect(button('Use the sign-in service')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/undefined|Authentik|OpenID|OIDC/i);
  });

  it('begins one login, however often somebody presses', async () => {
    const { changes } = await openApp('/', signedOut());
    await press(BUTTON);
    // The browser is on its way. Another login would take the place of the first.
    fireEvent.click(screen.getByRole('button', { name: `Going to ${NAME}...` }));
    await settled();
    expect(changes()).toHaveLength(1);
  });

  it('can be pressed again when the service never came, such as after somebody has stopped it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { left } = await openApp('/', signedOut());
    await press(BUTTON);
    expect(button(BUTTON)).toBeNull();
    // Nothing tells a page that the browser stays. So it waits for a while.
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE, AT_THE_SERVICE]);
  });

  it.each<[string, Behaviour, RegExp]>([
    [
      'the service is not there',
      {
        kind: 'answers',
        status: 503,
        body: {
          ...{ statusCode: 503, error: 'Error', message: 'No', problemCode: 'APP-01' },
          ...{ reason: 'service-not-ready', details: {} },
        },
      },
      /Our home does not work at the moment \(APP-01\).*Try again in a few minutes.*ask your admin and give them the code/,
    ],
    [
      'too many tries',
      refuses({ reason: 'wait', details: { seconds: 170 } }),
      /Too many tries.*Wait 3 minutes, then try again/,
    ],
    [
      'another address',
      answers(403, { problemCode: 'ADDRESS-01' }),
      /does not work at this address \(ADDRESS-01\)/,
    ],
    ['no server', { kind: 'no-connection' }, /Unlisted does not answer/],
  ])('says in plain words why it did not begin: %s', async (_, behaviour, says) => {
    const pretend = signedOut();
    pretend.behave(behaviour, 'beginAtService');
    const { left } = await openApp('/', pretend);
    await press(BUTTON);
    expect(screen.getByRole('alert')).toHaveTextContent(says);
    expect(screen.getByRole('alert')).not.toHaveTextContent(/password/);
    expect(left).toEqual([]);
    expect(window.sessionStorage).toHaveLength(0);
    // Passwords go on all the same, and so does another try.
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
    pretend.behave({ kind: 'works' }, 'beginAtService');
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it('says so when the service was taken out, or passwords were switched off, in between', async () => {
    const without = signedOut();
    const first = await openApp('/', without);
    without.world.service = undefined;
    await press(BUTTON);
    expect(screen.getByRole('status')).toHaveTextContent(
      'The sign-in service was taken out of the settings',
    );
    expect(button(BUTTON)).toBeNull();
    first.unmount();

    const pretend = signedOut();
    await openApp('/', pretend);
    pretend.world.takesPasswords = false;
    fireEvent.change(screen.getByLabelText('Email address'), {
      target: { value: 'zoe@example.org' },
    });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a long password' } });
    await press('Sign in');
    expect(screen.getByRole('status')).toHaveTextContent(
      'Signing in with a password is switched off',
    );
    expect(button(BUTTON)).toBeInTheDocument();
  });

  it('leads nobody to the service from a page that others could read', async () => {
    const { jsdom } = globalThis as unknown as {
      readonly jsdom: { readonly reconfigure: (to: { readonly url: string }) => void };
    };
    const before = window.location.href;
    jsdom.reconfigure({ url: 'http://unlisted.example.org' });
    onTestFinished(() => {
      jsdom.reconfigure({ url: before });
    });
    await openApp('/', signedOut({ ...ONLY, needsHttps: true }));
    expect(heading('This address is not safe for signing in')).toHaveFocus();
    expect(document.body).not.toHaveTextContent(/password|what you type/);
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('[first-start] the first page before there is an admin', () => {
  it('has the code and the service, and says whom the service makes an admin', async () => {
    const { left } = await openApp('/', signedOut(FIRST));
    expect(heading('Welcome to Unlisted')).toHaveFocus();
    expect(screen.getByLabelText('Code')).toBeInTheDocument();
    expect(document.body).toHaveTextContent(
      `With ${NAME}, you become an admin only if a group for admins is set for Unlisted and you are in it.`,
    );
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it('asks for the code alone without a service', async () => {
    await openApp('/', signedOut({ ...FIRST, service: undefined }));
    expect(button('Go on')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /service|Our home/ })).toBeNull();
    expect(document.body).not.toHaveTextContent(/group|service/);
  });

  it('does not name the code when passwords are off', async () => {
    await openApp('/', signedOut(ONLY));
    expect(heading('Sign in')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/code|log|admin/);
  });

  it('offers the code in small letters when all admins come from the service', async () => {
    await openApp('/', signedOut({ takesCode: true }));
    expect(heading('Sign in')).toHaveFocus();
    expect(document.body).not.toHaveTextContent(/admin/);
    await press('I have the code from the log');
    expect(heading('Welcome to Unlisted')).toHaveFocus();
    expect(button(BUTTON)).toBeNull();
    await press('Back to signing in');
    expect(heading('Sign in')).toHaveFocus();
    expect(button(BUTTON)).toBeInTheDocument();
  });

  it('leads somebody whom the service did not let in to the code', async () => {
    await openApp('/?service=no-account', signedOut(FIRST));
    expect(document.body).toHaveTextContent(
      'There is no admin yet. If you run this Unlisted, make the first one with the code from its log.',
    );
    await press('Enter the code');
    expect(screen.getByLabelText('Code')).toBeInTheDocument();
  });
});

describe('[oidc-login] coming back from the service', () => {
  const said = (): string => document.querySelector('main')?.textContent ?? '';

  it.each<[ServiceOutcome, string, RegExp]>([
    [
      'again',
      'Signing in was not finished',
      /took too long, or began in another browser \(SIGNIN-13\).*Sign in again.*cookies/,
    ],
    [
      'denied',
      `${NAME} did not let you in`,
      /refused the sign-in \(SIGNIN-12\).*pressed Cancel there.*ask your admin/,
    ],
    ['wait', 'Too many tries', /Try again in an hour/],
    ['no-access', 'You do not have access', /Your sign-in worked.*Ask your admin/],
    ['no-account', 'There is no account for you yet', /\(SIGNIN-06\).*Ask your admin/],
    [
      'address-taken',
      'Your email address is taken already',
      /cannot tell whether it is yours \(SIGNIN-03\).*Ask your admin/,
    ],
    [
      'not-possible',
      'Signing in did not work',
      /Our home does not work at the moment \(APP-01\).*ask your admin/,
    ],
  ])('says what happened and what to do: %s', async (outcome, title, says) => {
    const { changes } = await openApp(`/?service=${outcome}`, signedOut());
    expect(heading(title)).toHaveFocus();
    expect(document.title).toBe(`${title} - Unlisted`);
    expect(said()).toMatch(says);
    expect(changes()).toEqual([]);
    // Otherwise it would be there again after the page is loaded anew.
    expect(window.location.href).toBe(`${window.location.origin}/`);
    await press('Sign in another way');
    expect(heading('Sign in')).toHaveFocus();
    expect(screen.getByLabelText('Password')).toBeInTheDocument();
  });

  it('has a page for each word that the server can send', async () => {
    for (const outcome of SERVICE_OUTCOMES) {
      const { unmount } = await openApp(`/?service=${outcome}`, signedOut(ONLY));
      expect(heading('Sign in')).toBeNull();
      expect(heading(/./)).toBeInTheDocument();
      // There is no other way here.
      expect(screen.getAllByRole('button')).toHaveLength(1);
      unmount();
    }
  });

  it('does not say why somebody has no access, nor whose the address is or how that one signs in', async () => {
    const first = await openApp('/?service=no-access', signedOut());
    expect(said()).not.toMatch(/SIGNIN|group|disabled|switched off/);
    expect(button('Sign in with another account')).toBeInTheDocument();
    expect(said()).toContain(`sign out of ${NAME} first`);
    first.unmount();
    await openApp('/?service=address-taken', signedOut());
    expect(said()).not.toMatch(/password|somebody|belongs/);
    expect(button('Sign in with another account')).toBeInTheDocument();
  });

  it.each(['', 'made-up', 'no-access%20', 'https://elsewhere.example.org'])(
    'shows nothing that the server did not write: %s',
    async (word) => {
      await openApp(`/?service=${word}&error_description=marker-text`, signedOut());
      expect(heading('Sign in')).toBeInTheDocument();
      expect(said()).not.toContain('marker-');
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('takes the word out of the address for somebody who is signed in', async () => {
    await openApp('/?service=denied');
    expect(heading('6 things to do')).toBeInTheDocument();
    expect(window.location.search).toBe('');
  });

  it.each(['//', '//elsewhere.example.org/'])(
    'has a page also where the path alone would lead elsewhere: %s',
    async (path) => {
      const { origin } = window.location;
      await openApp(`${origin}${path}?service=denied`, signedOut());
      expect(heading(`${NAME} did not let you in`)).toBeInTheDocument();
      expect(window.location.href).toBe(`${origin}${path}`);
    },
  );

  it('leads back to the page that was asked for, and tells the other tabs', async () => {
    const pretend = signedOut();
    const before = await openApp(
      `/people/${BEN}/set-up?next=https://elsewhere.example.org/`,
      pretend,
    );
    await press(BUTTON);
    // Only the path, and it is in no address that goes out.
    expect(window.sessionStorage.getItem(PLACE)).toBe(`/people/${BEN}/set-up`);
    expect(JSON.stringify(before.asked)).not.toContain(BEN);
    before.unmount();
    pretend.world.signedIn = true;
    const { tabs } = await openApp('/', pretend);
    expect(window.location.pathname).toBe(`/people/${BEN}/set-up`);
    expect(heading(/Ben Example/)).toBeInTheDocument();
    expect(tabs.told).toEqual(['signed-in']);
    // Once.
    expect(window.sessionStorage).toHaveLength(0);
  });

  it('keeps that page also when the first try did not work', async () => {
    const pretend = signedOut();
    const before = await openApp(`/people/${BEN}/set-up`, pretend);
    await press(BUTTON);
    before.unmount();
    const { left } = await openApp('/?service=again', pretend);
    expect(heading('Signing in was not finished')).toBeInTheDocument();
    expect(window.location.pathname).toBe(`/people/${BEN}/set-up`);
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE]);
    expect(window.sessionStorage.getItem(PLACE)).toBe(`/people/${BEN}/set-up`);
  });

  it('forgets that page when somebody gives up at the service and opens the first page', async () => {
    const pretend = signedOut();
    const before = await openApp(`/people/${BEN}/set-up`, pretend);
    await press(BUTTON);
    before.unmount();
    const { tabs } = await openApp('/', pretend);
    expect(heading('Sign in')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    pretend.world.signedIn = true;
    act(() => {
      tabs.say('signed-in');
    });
    await settled();
    expect(heading('6 things to do')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('forgets that page when somebody comes back and signs in another way', async () => {
    const pretend = signedOut();
    const before = await openApp(`/people/${BEN}/set-up`, pretend);
    await press(BUTTON);
    pretend.world.signedIn = true;
    act(() => {
      before.tabs.say('signed-in');
    });
    await settled();
    expect(heading(/Ben Example/)).toBeInTheDocument();
    expect(window.sessionStorage).toHaveLength(0);
  });

  it('leads back also when the server does not answer at first', async () => {
    window.sessionStorage.setItem(PLACE, `/people/${BEN}/set-up`);
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'whoIsSignedIn');
    await openApp('/', pretend);
    pretend.behave({ kind: 'works' }, 'whoIsSignedIn');
    await press('Try again');
    expect(window.location.pathname).toBe(`/people/${BEN}/set-up`);
    expect(heading(/Ben Example/)).toBeInTheDocument();
  });

  it('tells the other tabs nothing after a refusal, when somebody is still signed in', async () => {
    window.sessionStorage.setItem(PLACE, `/people/${BEN}/set-up`);
    const { tabs } = await openApp('/?service=denied');
    expect(heading(/Ben Example/)).toBeInTheDocument();
    expect(tabs.told).toEqual([]);
  });

  it('leads a new admin to the check, whatever was asked for before', async () => {
    window.sessionStorage.setItem(PLACE, `/people/${BEN}/set-up`);
    await openApp('/admin/start-check');
    expect(heading('Everything is ready')).toBeInTheDocument();
    expect(window.sessionStorage).toHaveLength(0);
  });

  it.each([
    'https://elsewhere.example.org/',
    '//elsewhere.example.org/',
    '/\\elsewhere.example.org/',
    'javascript:alert(1)',
    'people/one',
  ])('goes only to a page of this app, whatever is stored: %s', async (stored) => {
    window.sessionStorage.setItem(PLACE, stored);
    await openApp('/');
    expect(window.location.href).toBe(`${window.location.origin}/`);
    expect(heading('6 things to do')).toBeInTheDocument();
  });

  it('works in a browser that stores nothing', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('No', 'SecurityError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('No', 'SecurityError');
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const { left } = await openApp(`/people/${BEN}`, signedOut());
    await press(BUTTON);
    expect(left).toEqual([AT_THE_SERVICE]);
  });

  it('begins anew when the browser brings the page back from its memory', async () => {
    await openApp('/', signedOut());
    await press(BUTTON);
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await settled();
    // Somebody has changed their mind at the service, and can press again.
    expect(button(BUTTON)).toBeInTheDocument();
  });

  it('does not say again that it did not work when the browser brings the page back', async () => {
    await openApp('/?service=denied', signedOut());
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await settled();
    expect(heading('Sign in')).toBeInTheDocument();
  });
});

describe('[oidc-login] the own account', () => {
  const signedInWith = (way: 'local' | 'service', service?: { readonly name?: string }) => {
    const pretend = new PretendServer();
    Object.assign(pretend.world, { signedInWith: way, service });
    return pretend;
  };
  const way = () => screen.getByRole('region', { name: 'How you sign in' });

  it('says how somebody signs in, and offers no password to an account without one', async () => {
    const first = await openApp('/account', signedInWith('service', { name: NAME }));
    expect(way()).toHaveTextContent(
      `You sign in with ${NAME}. Your password is changed there, and not here.`,
    );
    expect(within(way()).queryByRole('button')).toBeNull();
    first.unmount();
    const second = await openApp('/account', signedInWith('service', {}));
    expect(way()).toHaveTextContent('You sign in with the sign-in service.');
    second.unmount();
    await openApp('/account', signedInWith('local', { name: NAME }));
    expect(way()).toHaveTextContent('You sign in with your email address and a password.');
    expect(way()).not.toHaveTextContent(NAME);
  });
});

describe('[oidc-sign-out] signing out at the service too', () => {
  const EXPECTED = 'unlisted-signed-out-with';
  const MAY_STILL = `If you signed in with ${NAME}, you may still be signed in there. On a computer that others use, sign out there too.`;
  const SAYS_SO = `${NAME} says that it signed you out too. Depending on how it is set up, that can be for Unlisted alone. On a computer that others use, look there to be sure.`;
  const note = () => screen.getByRole('status');
  /** Somebody who came through the service, which then names an address for signing out. */
  const byService = (change: Partial<PretendServer['world']> = {}) => {
    const pretend = new PretendServer();
    Object.assign(pretend.world, {
      ...{ signedInWith: 'service', service: { name: NAME }, signOutAtService: SIGN_OUT_THERE },
      ...change,
    });
    return pretend;
  };
  /** Signs out, and loads the page again where the browser comes back to. */
  const comeBackTo = async (address: string, pretend = byService()) => {
    const before = await openApp('/account', pretend);
    await press('Sign out');
    before.unmount();
    return openApp(address, pretend);
  };
  const RIGHT = `/signed-out?state=${SIGN_OUT_THERE.sentBackWith}`;

  it('is over here in every tab before the browser goes there, and no page says more', async () => {
    const { changes, left, tabs } = await openApp('/account', byService());
    await press('Sign out');
    expect(changes().map(({ method, url }) => [method, url])).toEqual([
      ['DELETE', ROUTES.signOut.url],
    ]);
    expect(left).toEqual([SIGN_OUT_THERE.goTo]);
    expect(tabs.told).toEqual(['signed-out']);
    // What stays if the browser never gets there.
    expect(note()).toHaveTextContent('You are signed out');
    expect(note()).toHaveTextContent(MAY_STILL);
    expect(document.documentElement.innerHTML).not.toMatch(/Zoe|zoe@/);
    expect(window.location.pathname).toBe('/');
  });

  it('says that the service has answered when it sent the browser back with the same text', async () => {
    const { changes, left, tabs } = await comeBackTo(RIGHT);
    expect(heading('Sign in')).toHaveFocus();
    expect(note()).toHaveTextContent('You are signed out');
    expect(note()).toHaveTextContent(SAYS_SO);
    expect(note()).not.toHaveTextContent('may still');
    // It starts nothing by itself, and nothing of it stays.
    expect([changes(), left, tabs.told]).toEqual([[], [], []]);
    expect(window.location.href).toBe(`${window.location.origin}/`);
    expect(window.sessionStorage).toHaveLength(0);
  });

  it('says it once', async () => {
    const pretend = byService();
    const back = await comeBackTo(RIGHT, pretend);
    back.unmount();
    await openApp(RIGHT, pretend);
    expect(heading('Sign in')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it.each([
    ['another text', '/signed-out?state=other'],
    ['none', '/signed-out'],
    ['two', `${RIGHT}&state=other`],
    ['the right one at another page', `/?state=${SIGN_OUT_THERE.sentBackWith}`],
    ['nothing, because somebody went back from an error there', '/'],
  ])('says that they may still be signed in there when it came with %s', async (_, address) => {
    await comeBackTo(address);
    expect(note()).toHaveTextContent('You are signed out');
    expect(note()).toHaveTextContent(MAY_STILL);
  });

  it('believes nothing when the app had asked for no way back', async () => {
    const pretend = byService({ signOutAtService: { goTo: SIGN_OUT_THERE.goTo } });
    await comeBackTo('/signed-out?state=', pretend);
    expect(note()).toHaveTextContent(MAY_STILL);
  });

  it('shows nothing to somebody who opens the address with a link', async () => {
    const first = await openApp(RIGHT, signedOut());
    expect(heading('Sign in')).toBeInTheDocument();
    expect(screen.queryByRole('status')).toBeNull();
    expect(window.location.search).toBe('');
    first.unmount();
    // And signs nobody out.
    const { changes } = await openApp(RIGHT, byService());
    expect(heading('6 things to do')).toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
    expect(changes()).toEqual([]);
  });

  it('says so too when the browser brings the page back from its memory', async () => {
    await openApp('/account', byService());
    await press('Sign out');
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await settled();
    expect(note()).toHaveTextContent(MAY_STILL);
    expect(window.sessionStorage.getItem(EXPECTED)).toBeNull();
  });

  it('does not say so to whoever signed in again in between', async () => {
    const pretend = byService();
    const before = await openApp('/account', pretend);
    await press('Sign out');
    before.unmount();
    pretend.world.signedIn = true;
    const { tabs } = await openApp(RIGHT, pretend);
    expect(heading('6 things to do')).toBeInTheDocument();
    act(() => {
      tabs.say('signed-out');
    });
    await settled();
    expect(note()).toHaveTextContent(MAY_STILL);
  });

  it('works in a browser that stores nothing, and then the page claims nothing', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('No', 'SecurityError');
    });
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const pretend = byService();
    const { left, unmount } = await openApp('/account', pretend);
    await press('Sign out');
    expect(left).toEqual([SIGN_OUT_THERE.goTo]);
    unmount();
    await openApp(RIGHT, pretend);
    expect(document.body).not.toHaveTextContent('says that it signed you out');
  });

  it('goes nowhere when the service has no address for it, or did not answer', async () => {
    const { left } = await openApp('/account', byService({ signOutAtService: undefined }));
    await press('Sign out');
    expect(left).toEqual([]);
    expect(note()).toHaveTextContent(MAY_STILL);
    expect(window.sessionStorage).toHaveLength(0);
  });

  it('goes nowhere when the session here did not end', async () => {
    const pretend = byService();
    pretend.behave({ kind: 'no-connection' }, 'signOut');
    const { left, tabs } = await openApp('/account', pretend);
    await press('Sign out');
    expect(screen.getByRole('alert')).toHaveTextContent('You are not signed out yet');
    expect([left, tabs.told]).toEqual([[], []]);
  });

  it('changes nothing for somebody with a password, or without a service', async () => {
    const first = await openApp('/account', byService({ signedInWith: 'local' }));
    await press('Sign out');
    expect(first.left).toEqual([]);
    expect(note()).toHaveTextContent(MAY_STILL);
    first.unmount();
    const { left } = await openApp('/account');
    await press('Sign out');
    expect(left).toEqual([]);
    expect(note()).toHaveTextContent('That goes for every tab of this browser.');
    expect(note()).not.toHaveTextContent('still');
  });
});
