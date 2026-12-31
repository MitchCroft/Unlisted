import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { ROUTES } from '@unlisted/core';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { BEN, ZOE, newPerson } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
});

const heading = (name: string | RegExp) => screen.queryByRole('heading', { name, level: 1 });
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const signIn = async () => {
  type('Email address', 'zoe@example.org');
  type('Password', 'a long password');
  await press('Sign in');
};

describe('[ui-frame] who is signed in', () => {
  it('shows nobody anything unless they are signed in, and goes on where they were', async () => {
    const pretend = new PretendServer();
    pretend.world.signedIn = false;
    await openApp(`/people/${BEN}`, pretend);
    expect(heading('Sign in')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Ben Example');
    expect(document.body).not.toHaveTextContent('lost');
    await signIn();
    expect(heading('The requests of Ben Example')).toHaveFocus();
  });

  it.each(['whoIsSignedIn', 'people'] as const)(
    'says what went wrong and tries again: %s',
    async (route) => {
      const pretend = new PretendServer();
      pretend.behave({ kind: 'no-connection' }, route);
      await openApp('/', pretend);
      expect(screen.getByRole('alert')).toHaveTextContent('could not load');
      pretend.behave({ kind: 'works' }, route);
      await press('Try again');
      expect(heading('The requests of Zoe Example')).toHaveFocus();
    },
  );

  it('takes everything off the page when nobody is signed in any more', async () => {
    const { pretend } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    pretend.world.signedIn = false;
    await press('Save');
    expect(heading('Sign in')).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain('Zoe Example');
    expect(document.body).toHaveTextContent('What was not saved before that is lost.');
    // Not for good: once somebody has signed in again, nothing is there to be lost.
    await signIn();
    expect(screen.getByLabelText('Town or city')).toHaveValue('York');
  });

  it('keeps what was typed when the same person has signed in again', async () => {
    const { pretend } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'page-out-of-date', details: {} } },
      'saveDetails',
    );
    await press('Save');
    expect(screen.getByLabelText('Town or city')).toHaveValue('Leeds');
    pretend.behave({ kind: 'works' }, 'saveDetails');
    await press('Save');
    expect(pretend.world.of(ZOE).person.details?.city).toBe('Leeds');
  });

  it('finds out who it is once more if that failed before', async () => {
    const { pretend, asked } = await openApp(`/people/${ZOE}/set-up`);
    const who = () => asked.filter(({ url }) => url === ROUTES.whoIsSignedIn.url).length;
    type('Town or city', 'Leeds');
    pretend.behave({ kind: 'no-connection' }, 'whoIsSignedIn');
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'page-out-of-date', details: {} } },
      'saveDetails',
    );
    await press('Save');
    expect(who()).toBe(2);
    pretend.behave({ kind: 'works' }, 'whoIsSignedIn');
    await press('Save');
    expect(who()).toBe(3);
    pretend.behave({ kind: 'works' }, 'saveDetails');
    await press('Save');
    expect(pretend.world.of(ZOE).person.details?.city).toBe('Leeds');
  });

  it('[isolation-rule-1] keeps nothing when it is somebody else', async () => {
    const { pretend } = await openApp(`/people/${ZOE}/set-up`);
    type('Town or city', 'Leeds');
    pretend.world.accountId = 'another-account';
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'page-out-of-date', details: {} } },
      'saveDetails',
    );
    await press('Save');
    expect(screen.getByLabelText('Town or city')).toHaveValue('York');
  });
});

describe('[ui-frame] the frame around the pages of a person', () => {
  it('says whose requests they are, and what each of the others needs', async () => {
    const pretend = new PretendServer();
    const { people } = pretend.world;
    const add = (id: string, name: string, more: object) => {
      const of = newPerson(id, name);
      Object.assign(of.person, more);
      people.set(id, of);
      return of;
    };
    add('ann', 'Ann Example', { givenFor: 'guardian', setUp: 'none', needsYou: 1 });
    add('ida', 'Ida Example', { mayDo: 'view', setUp: 'none' });
    add('tom', 'Tom Example', {}).isDamaged = true;
    await openApp(`/people/${ZOE}`, pretend);
    await press(/Zoe Example/);
    const links = screen.getAllByRole('link').map((link) => link.textContent);
    for (const says of [
      /Ann Example.*1 thing to do/,
      /Ben Example.*set-up not finished/,
      /Ida Example.*only to look at/,
      /Details cannot be read.*enter them again/,
    ]) {
      expect(links).toContainEqual(expect.stringMatching(says));
    }
  });

  it.each([
    [ZOE, 'You'],
    [BEN, 'Shared with you to help'],
    ['ann', 'You look after these requests'],
    ['ida', 'Shared with you to look at'],
  ])('names the role of the account: %s', async (id, role) => {
    const pretend = new PretendServer();
    const ann = newPerson('ann', 'Ann Example');
    ann.person.givenFor = 'guardian';
    const ida = newPerson('ida', 'Ida Example');
    ida.person.mayDo = 'view';
    pretend.world.people.set('ann', ann).set('ida', ida);
    await openApp(`/people/${id}`, pretend);
    expect(screen.getAllByText(role).length).toBeGreaterThan(0);
  });

  it('has no link that leads nowhere', async () => {
    const { unmount } = await openApp(`/people/${ZOE}`);
    await press(/Zoe Example/);
    const addresses = screen
      .getAllByRole('link')
      .map((link) => link.getAttribute('href') ?? '')
      .filter((href) => !href.startsWith('#'));
    unmount();
    expect(addresses).toContain('/people/new');
    for (const address of new Set(addresses)) {
      const shown = await openApp(address);
      expect(heading(/./), address).toBeInTheDocument();
      expect(heading('This page does not exist'), address).toBeNull();
      shown.unmount();
    }
  });

  it('leads to a new person on a phone as well', async () => {
    setNarrow(true);
    await openApp(`/people/${ZOE}`);
    const [top] = screen.getAllByRole('button', { name: /Zoe Example/ });
    if (top === undefined) throw new Error('No button');
    for (const button of screen.getAllByRole('button', { name: /Zoe Example/ })) {
      fireEvent.click(button);
    }
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Add a person' })).toHaveAttribute(
      'href',
      '/people/new',
    );
  });

  it('[isolation-rule-1] shows the same for somebody whom the account cannot see and for nobody', async () => {
    const { asked } = await openApp('/people/somebody-else/set-up');
    expect(heading('This page does not exist')).toHaveFocus();
    expect(asked.some(({ url }) => url.includes('somebody-else'))).toBe(false);
  });
});
