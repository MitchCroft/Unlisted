import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ROUTES, type StartCheckAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';

const PAGE = '/admin/start-check';
const checking = (...checks: PretendServer['world']['checks']) => {
  const pretend = new PretendServer();
  pretend.world.checks = checks;
  return pretend;
};
const title = () => screen.getByRole('heading', { level: 1 });
const main = () => screen.getByRole('main');
const rows = () =>
  within(screen.getByRole('list', { name: 'The check' }))
    .getAllByRole('listitem')
    .map(({ textContent }) => textContent);
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};

describe('[start-check] the check after the first start', () => {
  it('names what is right, with the address, and leads on', async () => {
    const { asked } = await openApp(PAGE);
    expect(title()).toHaveTextContent('Everything is ready');
    expect(title()).toHaveFocus();
    const here = window.location.origin;
    expect(rows()).toEqual([
      `The address${here}. Links and sign-in use it.`,
      'The place for the dataUnlisted may write there, and nobody else may.',
      'The key for passwordsIt is set. Keep a copy of it apart from your backups.',
    ]);
    expect(asked.map(({ url }) => url)).toContain(
      `${ROUTES.startCheck.url}?openedAt=${encodeURIComponent(here)}`,
    );
    expect(screen.queryByRole('button', { name: 'Look again' })).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Go to the requests' }));
    await settled();
    expect(window.location.pathname).toBe('/');
  });

  it('is the last of the steps', async () => {
    await openApp(PAGE);
    const steps = within(screen.getByRole('list', { name: 'Making an admin' }));
    const all = steps.getAllByRole('listitem');
    expect(all.map((step) => step.getAttribute('aria-current'))).toEqual([null, null, 'step']);
    expect(all[2]).toHaveTextContent('The check');
  });

  it('says that the key opens the mailboxes only where there are some', async () => {
    const answer: StartCheckAnswer = {
      ...{ address: 'https://unlisted.example.org', hasMailboxes: true },
      points: [{ what: 'key', state: 'right' }],
    };
    const pretend = new PretendServer();
    pretend.behave({ kind: 'answers', status: 200, body: answer }, 'startCheck');
    await openApp(PAGE, pretend);
    expect(rows()[0]).toContain('It opens every saved mailbox password.');
  });

  it('says what a look at the sign-in service can tell, and what not', async () => {
    const answer: StartCheckAnswer = {
      ...{ address: 'https://unlisted.example.org', hasMailboxes: false },
      points: [{ what: 'service', state: 'right' }],
    };
    const pretend = new PretendServer();
    pretend.behave({ kind: 'answers', status: 200, body: answer }, 'startCheck');
    await openApp(PAGE, pretend);
    expect(rows()).toEqual([
      expect.stringMatching(/^The sign-in serviceIt answers, and is the one/),
    ]);
  });

  it('shows the code of what is wrong, and really looks again', async () => {
    const { asked } = await openApp(PAGE, checking({ data: ['wrong', 'DISK-02'] }, {}));
    expect(title()).toHaveTextContent('One thing is not right yet');
    expect(rows()[1]).toMatch(
      /^The folders of the people are not there, or cannot be trusted \(DISK-02\)Made-up words/,
    );
    expect(main()).toHaveTextContent('The troubleshooting page has more about each code.');
    const looks = () => asked.filter(({ url }) => url.startsWith(ROUTES.startCheck.url)).length;
    expect(looks()).toBe(1);
    await press('Look again');
    expect(looks()).toBe(2);
    expect(title()).toHaveTextContent('Everything is ready');
    expect(title()).toHaveFocus();
    expect(main()).toHaveTextContent('Looked again just now.');
  });

  it('lets somebody go on while something is wrong', async () => {
    const pretend = checking({ data: ['wrong', 'DISK-02'], key: ['wrong', 'KEY-01'] });
    pretend.world.people.clear();
    await openApp(PAGE, pretend);
    expect(title()).toHaveTextContent('2 things are not right yet');
    fireEvent.click(screen.getByRole('link', { name: 'Set up my requests' }));
    await settled();
    expect(title()).toHaveTextContent('Set up your requests');
  });

  it('says that it works where something is only weaker', async () => {
    await openApp(PAGE, checking({ limits: ['weaker', 'JOB-03'] }));
    expect(title()).toHaveTextContent('Unlisted is ready');
    expect(main()).toHaveTextContent('one thing could be better');
    expect(rows()[3]).toContain('Jobs run with weaker protection (JOB-03)');
    expect(screen.getByRole('button', { name: 'Look again' })).toBeEnabled();
  });

  it('shows the removal tool only when something is wrong with it', async () => {
    await openApp(PAGE, checking({ tool: ['wrong', 'JOB-05'] }));
    expect(title()).toHaveTextContent('One thing is not right yet');
    expect(rows()).toHaveLength(4);
    expect(rows()[3]).toContain('missing, damaged or of another version (JOB-05)');
  });

  it.each([
    ['service', 'The sign-in service could not be looked at (APP-01)'],
    ['data', 'The place for the data could not be looked at (APP-01)'],
    ['key', 'The key for passwords could not be looked at (APP-01)'],
    ['limits', 'The limits for the work in the background could not be looked at (APP-01)'],
    ['tool', 'The program that writes the letters could not be looked at (APP-01)'],
  ] as const)('does not say that everything is ready without a look at: %s', async (what, says) => {
    await openApp(PAGE, checking({ [what]: ['not-known', 'APP-01'] }, {}));
    expect(title()).toHaveTextContent('Not everything could be looked at');
    expect(main()).not.toHaveTextContent(/ready/);
    expect(rows().filter((row) => row.includes(says))).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Go to the requests' })).toBeInTheDocument();
    await press('Look again');
    expect(title()).toHaveTextContent('Everything is ready');
  });

  it('counts only what is wrong, where something else could not be looked at', async () => {
    await openApp(PAGE, checking({ data: ['not-known', 'APP-01'], key: ['wrong', 'KEY-01'] }));
    expect(title()).toHaveTextContent('One thing is not right yet');
    expect(rows()[1]).toContain('could not be looked at');
  });

  it.each<[string, Parameters<PretendServer['behave']>[0]]>([
    ['while it waits', { kind: 'slow', ms: 60_000 }],
    ['without a connection', { kind: 'no-connection' }],
    ['after a proxy gave up', { kind: 'answers', status: 504, body: 'made up' }],
    ['after an answer', { kind: 'works' }],
  ])('lets somebody go on %s', async (_when, behaviour) => {
    // Nobody waits for the slow answer, so that no timer is left.
    const pretend = new PretendServer(() => new Promise(() => undefined));
    pretend.world.people.clear();
    pretend.behave(behaviour, 'startCheck');
    await openApp(PAGE, pretend);
    fireEvent.click(screen.getByRole('link', { name: 'Set up my requests' }));
    await settled();
    expect(title()).toHaveTextContent('Set up your requests');
  });

  it('says so when it could not look again, and that the rest is from before', async () => {
    const { pretend } = await openApp(PAGE, checking({ data: ['wrong', 'DISK-02'] }));
    pretend.behave({ kind: 'no-connection' }, 'startCheck');
    await press('Look again');
    expect(screen.getByRole('alert')).toHaveTextContent(/could not look again.*from before/);
    expect(main()).not.toHaveTextContent('Looked again just now.');
    expect(rows()).toHaveLength(3);
  });

  it('claims nothing before the first answer, or without one', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'startCheck');
    await openApp(PAGE, pretend);
    expect(title()).toHaveTextContent('The check');
    expect(main()).not.toHaveTextContent(/ready|looking/);
    pretend.behave({ kind: 'works' }, 'startCheck');
    await press('Try again');
    expect(title()).toHaveTextContent('Everything is ready');
  });

  it('is no page for anybody else, and asks the server nothing', async () => {
    const pretend = new PretendServer();
    pretend.world.role = 'user';
    const { asked } = await openApp(PAGE, pretend);
    expect(title()).toHaveTextContent('This page does not exist');
    expect(asked.filter(({ url }) => url.startsWith(ROUTES.startCheck.url))).toEqual([]);
  });
});
