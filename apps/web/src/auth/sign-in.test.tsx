import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { LONGEST_SETUP_CODE, PAGE_HEADER, ROUTES, type Refusal } from '@unlisted/core';
import { WRONG } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer, type Behaviour } from '../server/pretend/pretend-server.js';
import { BEN, ZOE } from '../server/pretend/world.js';

/** All data is synthetic. */
const EMAIL = 'zoe@example.org';
const PASSWORD = 'marker-a-long-password';

const heading = (name: string | RegExp) => screen.queryByRole('heading', { name, level: 1 });
const field = (label: string) => screen.getByLabelText(label);
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const signIn = async (password = PASSWORD) => {
  type('Email address', EMAIL);
  type('Password', password);
  await press('Sign in');
};
const signedOut = () => {
  const pretend = new PretendServer();
  pretend.world.signedIn = false;
  return pretend;
};
const refuses = (refusal: Refusal): Behaviour => ({ kind: 'refuses', refusal });
const answers = (status: number, more: object = {}): Behaviour => ({
  kind: 'answers',
  status,
  body: { statusCode: status, error: 'Error', message: 'No', ...more },
});

/** What stands in the address bar. The browser of the tests lets no script change it to another host. */
const openAt = (address: string) => {
  const { jsdom } = globalThis as unknown as {
    readonly jsdom: { readonly reconfigure: (to: { readonly url: string }) => void };
  };
  const before = window.location.href;
  jsdom.reconfigure({ url: address });
  onTestFinished(() => {
    jsdom.reconfigure({ url: before });
  });
};

describe('[sessions] the page to sign in', () => {
  it('sends what was typed, once, and goes on at the page that was asked for', async () => {
    const { changes, tabs } = await openApp(`/people/${BEN}/set-up`, signedOut());
    expect(heading('Sign in')).toHaveFocus();
    expect(document.title).toBe('Sign in - Unlisted');
    type('Email address', EMAIL);
    type('Password', PASSWORD);
    const button = screen.getByRole('button', { name: 'Sign in' });
    fireEvent.click(button);
    fireEvent.click(button);
    await settled();
    expect(changes()).toEqual([
      { method: 'POST', url: ROUTES.signIn.url, body: { email: EMAIL, password: PASSWORD } },
    ]);
    expect(window.location.pathname).toBe(`/people/${BEN}/set-up`);
    expect(heading(/Ben Example/)).toHaveFocus();
    expect(tabs.told).toEqual(['signed-in']);
  });

  it('[accessibility] works with a password manager, the keyboard and a screen reader', async () => {
    const { changes } = await openApp('/', signedOut());
    expect(field('Email address')).toHaveAttribute('autocomplete', 'username');
    expect(field('Email address')).toHaveAttribute('type', 'email');
    expect(field('Password')).toHaveAttribute('autocomplete', 'current-password');
    expect(field('Password')).toHaveAttribute('type', 'password');
    // Both in one form, with a button that Enter presses.
    const form = field('Password').closest('form');
    expect(form).toContainElement(field('Email address'));
    expect(form).toContainElement(screen.getByRole('button', { name: 'Sign in' }));
    expect(screen.getByRole('button', { name: 'Sign in' })).toHaveAttribute('type', 'submit');
    // If the browser sent the form itself, nothing that was typed could get into the address.
    expect(form).toHaveAttribute('method', 'post');
    expect(form?.querySelector('[name]')).toBeNull();
    await press('Sign in');
    expect(changes()).toEqual([]);
    expect(field('Email address')).toHaveFocus();
    expect(field('Email address')).toHaveAccessibleDescription('Enter your email address.');
    expect(field('Password')).toHaveAccessibleDescription('Enter your password.');
  });

  it('never says which part was wrong, and takes the password off the page', async () => {
    const { tabs } = await openApp('/', signedOut());
    await signIn(WRONG);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The email address or the password is wrong');
    expect(field('Email address')).toHaveValue(EMAIL);
    expect(field('Password')).toHaveValue('');
    expect(field('Password')).toHaveFocus();
    expect(tabs.told).toEqual([]);
    await signIn();
    expect(heading('6 things to do')).toBeInTheDocument();
  });

  it.each<[string, Behaviour, RegExp]>([
    [
      'too many tries',
      refuses({ reason: 'wait', details: { seconds: 170 } }),
      /Too many tries.*Wait 3 minutes, then try again/,
    ],
    [
      'too many tries, for a moment',
      refuses({ reason: 'wait', details: { seconds: 5 } }),
      /Wait a minute, then try again/,
    ],
    ['too many tries, says a proxy', answers(429), /Wait a few minutes, then try again/],
    [
      'something that cannot be right',
      answers(400, { problems: [{ field: 'password', message: 'Too long' }] }),
      /The email address or the password is wrong/,
    ],
    [
      'another address',
      answers(403, { problemCode: 'ADDRESS-01' }),
      /does not work at this address \(ADDRESS-01\).*You are at http:\/\/localhost:3000/,
    ],
    ['a browser that says not from where', answers(403), /Load this page again/],
    [
      'a failure',
      { kind: 'fails', problemCode: 'DATABASE-02' },
      /Something went wrong \(DATABASE-02\)/,
    ],
    ['no server', { kind: 'no-connection' }, /Unlisted does not answer/],
    ['a proxy with a page of its own', { kind: 'answers', status: 502, body: '' }, /went wrong/],
  ])('says in plain words what is the matter: %s', async (_, behaviour, says) => {
    const pretend = signedOut();
    pretend.behave(behaviour, 'signIn');
    await openApp('/', pretend);
    await signIn();
    expect(screen.getByRole('alert')).toHaveTextContent(says);
    expect(document.body).not.toHaveTextContent('marker-');
    pretend.behave({ kind: 'works' }, 'signIn');
    await signIn();
    expect(heading('6 things to do')).toBeInTheDocument();
  });

  it('says that nobody signs in with a password, also when that is new', async () => {
    const pretend = signedOut();
    await openApp('/', pretend);
    pretend.world.takesPasswords = false;
    await signIn();
    expect(heading('Signing in with a password is switched off')).toHaveFocus();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('takes no password where others could read it', async () => {
    openAt('http://unlisted.example.org');
    const pretend = signedOut();
    pretend.world.needsHttps = true;
    pretend.world.needsFirstAdmin = true;
    await openApp('/', pretend);
    expect(heading('This address is not safe for a password')).toHaveFocus();
    expect(document.body).toHaveTextContent('http://unlisted.example.org');
    expect(document.body).toHaveTextContent('others in the network could read what you type');
    expect(document.querySelector('input')).toBeNull();
  });

  it.each(['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'])(
    'takes none at %s either, and does not blame a network that it never goes through',
    async (address) => {
      openAt(address);
      const pretend = signedOut();
      pretend.world.needsHttps = true;
      await openApp('/', pretend);
      expect(heading('Signing in does not work at this address')).toHaveFocus();
      expect(document.body).toHaveTextContent(address);
      expect(document.body).toHaveTextContent('begins with https://');
      expect(document.body).not.toHaveTextContent(/network|not safe/);
      expect(document.querySelector('input')).toBeNull();
    },
  );

  it('says so when the server is away, and tries again', async () => {
    const pretend = signedOut();
    pretend.behave({ kind: 'no-connection' }, 'door');
    await openApp('/', pretend);
    expect(screen.getByRole('alert')).toHaveTextContent('Unlisted does not answer');
    expect(heading('Unlisted')).toBeInTheDocument();
    pretend.behave({ kind: 'works' }, 'door');
    await press('Try again');
    expect(heading('Sign in')).toHaveFocus();
  });

  it('says so when the browser does not keep the session', async () => {
    const pretend = signedOut();
    await openApp('/', pretend);
    pretend.behave(answers(401), 'whoIsSignedIn');
    await signIn();
    expect(heading('Sign in')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your browser did not keep the sign-in');
  });

  it('shows somebody who may not use the app one page, and the way out', async () => {
    const pretend = new PretendServer();
    pretend.behave(answers(403), 'whoIsSignedIn');
    await openApp('/', pretend);
    expect(heading('You do not have access')).toHaveFocus();
    expect(document.body).toHaveTextContent('Ask your admin');
  });

  it('lets somebody sign out when the server does not say which people there are', async () => {
    const pretend = new PretendServer();
    pretend.behave(answers(404), 'people');
    await openApp('/', pretend);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    pretend.behave({ kind: 'works' }, 'people');
    await press('Sign out');
    expect(heading('Sign in')).toHaveFocus();
  });
});

describe('[sessions] what was typed', () => {
  it('goes to the server and nowhere else', async () => {
    const kept = [
      vi.spyOn(Storage.prototype, 'setItem'),
      vi.spyOn(window.history, 'pushState'),
      vi.spyOn(window.history, 'replaceState'),
      ...(['log', 'info', 'warn', 'error', 'debug'] as const).map((name) =>
        vi.spyOn(console, name),
      ),
    ];
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const pretend = signedOut();
    pretend.world.needsFirstAdmin = true;
    const { asked, tabs } = await openApp('/', pretend);
    type('Code', 'marker-code');
    await press('Go on');
    type('Your name', 'Zoe Example');
    type('Email address', EMAIL);
    type('Password', PASSWORD);
    await press('Make my account');
    fireEvent.click(screen.getByRole('link', { name: 'Go to the requests' }));
    await settled();
    await openAccount();
    await press('Sign out');
    await signIn();
    const everywhere = JSON.stringify([
      kept.map(({ mock }) => mock.calls),
      asked.map(({ url }) => url),
      tabs.told,
      window.location.href,
      document.title,
      document.cookie,
    ]);
    expect(everywhere).not.toContain('marker-');
    expect(asked.filter(({ body }) => JSON.stringify([body]).includes('marker-'))).toHaveLength(3);
  });
});

/** Without a new start of the app, as a person does it. */
const openAccount = async () => {
  const [link] = screen.getAllByRole('link', { name: 'Your account' });
  if (link === undefined) throw new Error('No link to the account');
  fireEvent.click(link);
  await settled();
};

describe('[first-run] the page to make the first admin', () => {
  const fresh = () => {
    const pretend = signedOut();
    pretend.world.needsFirstAdmin = true;
    pretend.world.people.clear();
    return pretend;
  };
  const enterCode = async (code: string) => {
    type('Code', code);
    await press('Go on');
  };
  const makeAccount = async (password = PASSWORD) => {
    type('Your name', 'Dia Example');
    type('Email address', EMAIL);
    type('Password', password);
    await press('Make my account');
  };

  it('asks for the code and the account, makes it, signs in, and leads through the check into the set-up', async () => {
    const { changes } = await openApp('/', fresh());
    expect(heading('Welcome to Unlisted')).toHaveFocus();
    expect(screen.getByText('The code').closest('[aria-current]')).not.toBeNull();
    expect(field('Code')).toHaveAttribute('autocomplete', 'off');
    expect(field('Code')).toHaveAttribute('autocapitalize', 'none');
    expect(field('Code')).toHaveAttribute('spellcheck', 'false');
    await enterCode('the-code');
    expect(changes()).toEqual([]);
    expect(heading('Your account')).toHaveFocus();
    expect(screen.getAllByText('Your account')[0]?.closest('[aria-current]')).not.toBeNull();
    expect(field('Email address')).toHaveAttribute('autocomplete', 'username');
    expect(field('Password')).toHaveAttribute('autocomplete', 'new-password');
    expect(field('Password')).toHaveAccessibleDescription(
      'At least 12 characters. A few random words work well.',
    );
    await makeAccount();
    const login = { email: EMAIL, password: PASSWORD };
    expect(changes().map(({ url, body }) => [url, body])).toEqual([
      [ROUTES.makeFirstAdmin.url, { code: 'the-code', displayName: 'Dia Example', ...login }],
      [ROUTES.signIn.url, login],
    ]);
    // The check comes first, and is there again after a reload.
    expect(heading('Everything is ready')).toHaveFocus();
    expect(window.location.pathname).toBe('/admin/start-check');
    fireEvent.click(screen.getByRole('link', { name: 'Set up my requests' }));
    await settled();
    expect(heading('Set up your requests')).toHaveFocus();
    // Whoever has nobody yet can get to their account from here too.
    await openAccount();
    expect(heading('Your account')).toHaveFocus();
  });

  it('takes no code from the address', async () => {
    await openApp('/?code=from-a-link&setupCode=from-a-link#from-a-link', fresh());
    expect(field('Code')).toHaveValue('');
  });

  it('says what is wrong in each field before it asks the server', async () => {
    const { changes } = await openApp('/', fresh());
    await press('Go on');
    expect(field('Code')).toHaveFocus();
    expect(field('Code')).toHaveAccessibleDescription('Enter the code from the log.');
    await enterCode('the-code');
    await press('Make my account');
    expect(field('Your name')).toHaveFocus();
    await makeAccount('eleven-char');
    expect(field('Password')).toHaveFocus();
    expect(field('Password')).toHaveAccessibleDescription(/Use at least 12 characters/);
    expect(changes()).toEqual([]);
    // Length is the only rule.
    await makeAccount('aaaaaaaaaaaa');
    expect(changes()).toHaveLength(2);
  });

  it('goes back to the code when it is wrong, and keeps the rest', async () => {
    const { changes } = await openApp('/', fresh());
    await enterCode(WRONG);
    await makeAccount();
    expect(heading('Welcome to Unlisted')).toBeInTheDocument();
    expect(field('Code')).toHaveFocus();
    expect(field('Code')).toHaveAccessibleDescription(/This is not the code/);
    expect(screen.getByText('Where to find it').closest('details')).toHaveAttribute('open');
    await enterCode('the-code');
    expect(field('Your name')).toHaveValue('Dia Example');
    await press('Make my account');
    expect(changes()).toHaveLength(3);
    expect(heading('Everything is ready')).toBeInTheDocument();
  });

  it('says at once that something too long is not the code, such as the whole line of the log', async () => {
    const { changes } = await openApp('/', fresh());
    await enterCode(`{"setupCode":"${'x'.repeat(LONGEST_SETUP_CODE)}"}`);
    expect(heading('Welcome to Unlisted')).toBeInTheDocument();
    expect(field('Code')).toHaveFocus();
    expect(field('Code')).toHaveAccessibleDescription(/This is not the code/);
    expect(screen.getByText('Where to find it').closest('details')).toHaveAttribute('open');
    expect(changes()).toEqual([]);
    // As the server counts: without the spaces around it, and each sign as one.
    await enterCode(` ${'\u{1F511}'.repeat(LONGEST_SETUP_CODE)}\n`);
    expect(heading('Your account')).toHaveFocus();
  });

  it.each<[string, object]>([
    ['none', {}],
    ['one that it does not know', { problems: [{ field: 'nickname', message: 'Nickname: No.' }] }],
  ])('says that it did not work when the server names no field: %s', async (_, more) => {
    const pretend = fresh();
    pretend.behave(answers(400, more), 'makeFirstAdmin');
    await openApp('/', pretend);
    await enterCode('the-code');
    await makeAccount();
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong');
    // Nobody has an account yet that this could be about.
    expect(document.body).not.toHaveTextContent('password is wrong');
  });

  it('says so when the browser does not keep the first sign-in', async () => {
    const pretend = fresh();
    await openApp('/', pretend);
    pretend.behave(answers(401), 'whoIsSignedIn');
    await enterCode('the-code');
    await makeAccount();
    expect(heading('Sign in')).toHaveFocus();
    expect(screen.getByRole('alert')).toHaveTextContent('Your browser did not keep the sign-in');
    expect(field('Email address')).toHaveValue(EMAIL);
  });

  it('says nothing that is wrong for an old Unlisted, whose sign-in service is broken', async () => {
    await openApp('/', fresh());
    expect(document.body).not.toHaveTextContent(/just installed/);
    expect(screen.queryByRole('list', { name: 'First start' })).toBeNull();
    await enterCode('the-code');
    expect(document.body).not.toHaveTextContent(/first one/);
  });

  it('says how long to wait after too many wrong codes', async () => {
    const pretend = fresh();
    pretend.behave(refuses({ reason: 'wait', details: { seconds: 180 } }), 'makeFirstAdmin');
    await openApp('/', pretend);
    await enterCode('the-code');
    await makeAccount();
    expect(screen.getByRole('alert')).toHaveTextContent('Wait 3 minutes, then try again');
  });

  it('shows what the server finds wrong at its field', async () => {
    const pretend = fresh();
    const problems = [{ field: 'email', message: 'Email address: Taken already.' }];
    pretend.behave(answers(400, { problems }), 'makeFirstAdmin');
    await openApp('/', pretend);
    await enterCode('the-code');
    await makeAccount();
    expect(field('Email address')).toHaveFocus();
    expect(field('Email address')).toHaveAccessibleDescription('Taken already.');
  });

  describe('[first-start] with the address of an account from the sign-in service', () => {
    const SECOND = 'This will be a second account';
    const start = async () => {
      const pretend = fresh();
      pretend.world.addressFromService = EMAIL;
      const app = await openApp('/', pretend);
      await enterCode('the-code');
      await makeAccount();
      return app;
    };
    const sent = ({ changes }: Awaited<ReturnType<typeof start>>) =>
      changes()
        .filter(({ url }) => url === ROUTES.makeFirstAdmin.url)
        .map(({ body }) => body);
    const typed = {
      ...{ code: 'the-code', displayName: 'Dia Example', email: EMAIL, password: PASSWORD },
    };

    it('says that it will be a second account, and makes it only with one more press', async () => {
      const app = await start();
      expect(screen.getByRole('alert')).toHaveTextContent(SECOND);
      expect(heading('Your account')).toBeInTheDocument();
      expect(field('Password')).toHaveValue(PASSWORD);
      expect(screen.queryByRole('button', { name: 'Make my account' })).toBeNull();
      expect(sent(app)).toEqual([typed]);
      await press('Make a second account');
      expect(sent(app)).toEqual([typed, { ...typed, evenIfSecond: true }]);
      expect(heading('Everything is ready')).toHaveFocus();
    });

    it('asks no more, and sends no yes, with another address', async () => {
      const app = await start();
      type('Email address', 'dia@example.org');
      expect(document.body).not.toHaveTextContent(SECOND);
      await press('Make my account');
      expect(sent(app)).toEqual([typed, { ...typed, email: 'dia@example.org' }]);
      expect(heading('Everything is ready')).toHaveFocus();
    });
  });

  it('leads to signing in when the code is used up', async () => {
    const pretend = fresh();
    await openApp('/', pretend);
    pretend.world.needsFirstAdmin = false;
    await enterCode('the-code');
    await makeAccount();
    expect(heading('Sign in')).toHaveFocus();
    expect(document.body).toHaveTextContent('The first account is there already');
  });

  it('says that the account is there when only the signing in did not work', async () => {
    const pretend = fresh();
    pretend.behave({ kind: 'no-connection' }, 'signIn');
    await openApp('/', pretend);
    await enterCode('the-code');
    await makeAccount();
    expect(heading('Sign in')).toHaveFocus();
    expect(document.body).toHaveTextContent('Your account is made');
    expect(field('Email address')).toHaveValue(EMAIL);
    expect(field('Password')).toHaveValue('');
  });

  it('shows the password to whoever wants to see it', async () => {
    await openApp('/', fresh());
    await enterCode('the-code');
    fireEvent.click(field('Show the password'));
    expect(field('Password')).toHaveAttribute('type', 'text');
    // A spelling checker can send it to somebody.
    expect(field('Password')).toHaveAttribute('spellcheck', 'false');
  });
});

describe('[sessions] signing out', () => {
  it('ends the session, tells the other tabs, and takes everything off the page', async () => {
    const { changes, tabs } = await openApp(`/people/${ZOE}`);
    await openAccount();
    expect(document.body).toHaveTextContent(EMAIL);
    await press('Sign out');
    expect(changes().map(({ method, url }) => [method, url])).toEqual([
      ['DELETE', ROUTES.signOut.url],
    ]);
    expect(tabs.told).toEqual(['signed-out']);
    expect(heading('Sign in')).toHaveFocus();
    expect(document.body).toHaveTextContent('You are signed out');
    expect(document.documentElement.innerHTML).not.toMatch(/Zoe|zoe@/);
    // So nobody who signs in next begins at the page of somebody else.
    expect(window.location.pathname).toBe('/');
  });

  it('takes everything off the page at once when it was in another tab', async () => {
    const { pretend, tabs } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    // Nothing can be asked now, and it still goes.
    pretend.behave({ kind: 'no-connection' });
    act(() => {
      tabs.say('signed-out');
    });
    expect(document.documentElement.innerHTML).not.toMatch(/Zoe|Leeds/);
    expect(window.location.pathname).toBe('/');
    // Otherwise the tabs would tell each other for ever.
    expect(tabs.told).toEqual([]);
    // The browser asks nothing when somebody closes this tab.
    expect(window.onbeforeunload).toBeNull();
  });

  it('is not undone by an answer that was on its way', async () => {
    const waiting: (() => void)[] = [];
    const pretend = new PretendServer(() => new Promise((resolve) => waiting.push(resolve)));
    const { tabs } = await openApp('/', pretend);
    pretend.behave({ kind: 'slow', ms: 1 }, 'whoIsSignedIn');
    act(() => {
      tabs.say('signed-in');
    });
    act(() => {
      tabs.say('signed-out');
    });
    for (const answer of waiting) answer();
    await settled();
    expect(waiting).toHaveLength(1);
    expect(heading('Sign in')).toBeInTheDocument();
  });

  it.each<[string, Behaviour]>([
    ['no server', { kind: 'no-connection' }],
    ['a failure', { kind: 'fails', problemCode: 'DATABASE-02' }],
  ])('never says that it worked when it did not: %s', async (_, behaviour) => {
    const pretend = new PretendServer();
    pretend.behave(behaviour, 'signOut');
    const { tabs } = await openApp('/account', pretend);
    await press('Sign out');
    expect(screen.getByRole('alert')).toHaveTextContent('You are not signed out yet');
    expect(tabs.told).toEqual([]);
    pretend.behave({ kind: 'works' }, 'signOut');
    await press('Sign out');
    expect(heading('Sign in')).toBeInTheDocument();
  });

  it('is done as well when the session was over already', async () => {
    const { pretend, tabs } = await openApp('/account');
    pretend.world.signedIn = false;
    await press('Sign out');
    expect(document.body).toHaveTextContent('You are signed out');
    expect(tabs.told).toEqual(['signed-out']);
  });

  it('forgets what showed the server that a request comes from this page', async () => {
    const sent: (string | null)[] = [];
    const pretend = new PretendServer();
    const real = pretend.fetch;
    Object.assign(pretend, {
      fetch: (url: string, init: RequestInit) => {
        if (init.method !== 'GET') sent.push(new Headers(init.headers).get(PAGE_HEADER));
        return real(url, init);
      },
    });
    await openApp('/account', pretend);
    await press('Sign out');
    await signIn(WRONG);
    expect(sent).toEqual([expect.any(String), null]);
  });
});

describe('[sessions] when something changes while the app is open', () => {
  it('leads back to the page after signing in again', async () => {
    const { pretend } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    pretend.world.signedIn = false;
    await press('Save');
    expect(heading('Sign in')).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent(
      'What was not saved before that is lost. After signing in, you are back at the same page.',
    );
    await signIn();
    expect(window.location.pathname).toBe(`/people/${ZOE}/set-up`);
    expect(field('Town or city')).toHaveValue('York');
  });

  it('goes on in this tab when somebody signs in in another one', async () => {
    const pretend = signedOut();
    const { tabs } = await openApp('/', pretend);
    pretend.world.signedIn = true;
    tabs.say('signed-in');
    await settled();
    expect(heading('6 things to do')).toBeInTheDocument();
    expect(tabs.told).toEqual([]);
  });

  it('[isolation-rule-1] shows nothing of the one before when it is somebody else', async () => {
    const { pretend, tabs } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    pretend.world.accountId = 'another-account';
    tabs.say('signed-in');
    await settled();
    expect(field('Town or city')).toHaveValue('York');
  });

  it('asks again when the browser brings the page back from its memory', async () => {
    const { pretend } = await openApp(`/people/${ZOE}`);
    pretend.world.signedIn = false;
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    // At once, and not only when the answer is there.
    expect(document.body).not.toHaveTextContent('Zoe Example');
    await waitFor(() => {
      expect(heading('Sign in')).toBeInTheDocument();
    });
  });
});
