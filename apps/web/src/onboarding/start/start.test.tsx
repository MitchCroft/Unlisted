import { fireEvent, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { FIELD_NAMES as DETAILS, type MailboxAnswer } from '@unlisted/core';
import { openApp, type OpenedApp } from '../../server/pretend/open-app.js';
import { PretendServer } from '../../server/pretend/pretend-server.js';
import { NOW, ZOE } from '../../server/pretend/world.js';
import { setNarrow } from '../../ui/narrow.test-helper.js';
import {
  atTheMailbox,
  failed,
  openSetUp,
  part,
  press,
  step,
  type,
} from '../../server/pretend/open-set-up.js';

const WRITE = 'Write the first letters';
const start = () => part('Start');
const button = (name = WRITE) => within(start()).getByRole('button', { name });
/** What a screen reader says about the button after its name: why it is off. */
const reason = () =>
  document.getElementById(button().getAttribute('aria-describedby') ?? '')?.textContent;
/** What is read out by itself, without going there. */
const readOut = () =>
  within(start())
    .queryAllByRole('status')
    .map(({ textContent }) => textContent)
    .join('');
const isOff = () => button().getAttribute('aria-disabled') === 'true';
const missing = () =>
  within(start())
    .queryAllByRole('link')
    .map((link) => [link.textContent, link.getAttribute('href')]);
const ends = ({ changes }: OpenedApp) =>
  changes()
    .filter(({ method, url }) => method === 'POST' && url.endsWith('/set-up'))
    .map(({ body }) => body);
const connected = (test: MailboxAnswer['test'] = { state: 'passed', at: NOW }): MailboxAnswer => ({
  state: 'saved',
  settings: {
    username: 'zoe@example.org',
    sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
    reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
  },
  test,
});

beforeEach(() => {
  setNarrow(false);
});

describe('[onboarding] the end of the set-up', () => {
  it('names what is missing, and leads to it', async () => {
    const pretend = new PretendServer();
    pretend.world.people.clear();
    pretend.world.channels = [];
    const opened = await openApp('/', pretend);
    expect(missing()).toEqual([
      ['Enter the details and save them', '#about-you'],
      ['Agree to the letters', '#your-agreement'],
      ['Connect a mailbox and test it, or choose to send every letter yourself', '#your-mailbox'],
    ]);
    expect(isOff()).toBe(true);
    await press(WRITE);
    expect(ends(opened)).toEqual([]);
    // The keys go to what is missing, and a screen reader reads it.
    expect(document.activeElement).toHaveTextContent('this is missing');
    expect(document.body).toHaveTextContent('0 of 5 parts done');
  });

  it('counts the parts that are needed, in the text and at the top of a phone', async () => {
    const pretend = new PretendServer();
    pretend.world.people.clear();
    pretend.world.channels = [];
    await openApp('/', pretend);
    const menu = within(screen.getByRole('navigation', { name: 'Parts of the set-up' }));
    expect(menu.getAllByRole('listitem')).toHaveLength(6);
    expect(document.body).toHaveTextContent('Five short parts and one that is optional');
    expect(document.body).toHaveTextContent('0 of 5 parts done');
    // All but the first wait for the details, so there is an order.
    expect(document.body).toHaveTextContent('You can stop at any time. What you saved is kept.');
    expect(document.body).not.toHaveTextContent('any order');
  });

  it('counts every needed part as done once the set-up is over', async () => {
    await openSetUp(atTheMailbox({ setUp: 'none' }, connected()));
    expect(document.body).toHaveTextContent('5 of 5 parts done');
  });

  it('switches the button off with the reason beside it, where the keys still reach it', async () => {
    await openSetUp(atTheMailbox());
    expect(isOff()).toBe(true);
    // One with `disabled` is left out by the tab key, and nobody would hear why.
    expect(button()).toBeEnabled();
    button().focus();
    expect(button()).toHaveFocus();
    expect(reason()).toMatch(/this is missing:Connect a mailbox and test it/);
    const warning = document.getElementById(button().getAttribute('aria-describedby') ?? '');
    expect(warning?.nextElementSibling).toContainElement(button());
    // It is there from the start, so it does not interrupt anybody.
    expect(within(start()).queryByRole('alert')).toBeNull();
    expect(readOut()).toBe('');
  });

  it('switches it on by itself when all is there, and that is read out once', async () => {
    await openSetUp(atTheMailbox());
    const places = within(start()).getAllByRole('status');
    await press('I send every letter myself', 'radio');
    expect(isOff()).toBe(false);
    expect(button()).not.toHaveAttribute('aria-describedby');
    expect(readOut()).toBe('Everything is there. You can press the button now.');
    // A screen reader reads only what comes into a place that was there before.
    expect(within(start()).getAllByRole('status')).toEqual(places);
    expect(within(start()).getAllByText(/^Everything is there/)).toHaveLength(1);
  });

  it('keeps the keys in their place when the reason goes away', async () => {
    const pretend = atTheMailbox();
    await openSetUp(pretend);
    await press(WRITE);
    const place = document.activeElement;
    expect(place).toHaveTextContent('this is missing');
    await press('I send every letter myself', 'radio');
    expect(place).toBeInTheDocument();
    expect(document.activeElement).toBe(place);
  });

  it('switches it off for a question about more companies, until that is answered', async () => {
    const opened = await openSetUp(atTheMailbox({ setUp: 'reply-texts' }, connected()));
    expect(isOff()).toBe(false);
    await press(/^All companies on the list/, 'radio');
    expect(isOff()).toBe(true);
    expect(reason()).toContain('Answer the question about the companies');
    await press(WRITE);
    expect(ends(opened)).toEqual([]);
    await press('No, start small');
    expect(isOff()).toBe(false);
    await press(WRITE);
    expect(ends(opened)).toEqual([{ byHand: false }]);
  });

  it('switches "Finish" off in the same way', async () => {
    await openSetUp(atTheMailbox({ hasLetters: false }));
    expect(button('Finish the set-up')).toHaveAttribute('aria-disabled', 'true');
    await press('Finish the set-up');
    expect(document.activeElement).toHaveTextContent('Before you can finish, this is missing');
  });

  it('has the first letters written when everything is there, and leads to the overview', async () => {
    const opened = await openSetUp(atTheMailbox({ setUp: 'reply-texts' }, connected()));
    expect(missing()).toEqual([]);
    expect(start()).toHaveTextContent('Everything is there.');
    expect(start()).toHaveTextContent('Nothing is sent: every letter waits until somebody has');
    expect(start()).toHaveTextContent('then you find them under “Check and send”.');
    expect(document.body).not.toHaveTextContent('still being built');
    expect(document.body).toHaveTextContent('4 of 5 parts done');
    await press(WRITE);
    expect(ends(opened)).toEqual([{ byHand: false }]);
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('works by hand, without a mailbox', async () => {
    const opened = await openSetUp(atTheMailbox());
    await press('I send every letter myself', 'radio');
    expect(missing()).toEqual([]);
    expect(start()).toHaveTextContent('then you find them under “Check and send”.');
    await press(WRITE);
    expect(ends(opened)).toEqual([{ byHand: true }]);
    expect(opened.pretend.world.of(ZOE).person.setUp).toBe('none');
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
  });

  it('is not possible with a mailbox that has not passed its test', async () => {
    const opened = await openSetUp(atTheMailbox({}, connected(failed('bad-certificate'))));
    expect(missing()).toEqual([['Get the mailbox through its test', '#your-mailbox']]);
    await press(WRITE);
    expect(ends(opened)).toEqual([]);
  });

  it('waits for changes that are not saved, and for the question about the companies', async () => {
    await openSetUp(atTheMailbox({ setUp: 'reply-texts' }, connected()));
    type(DETAILS.displayName, 'Zoe');
    await press(/^All companies on the list/, 'radio');
    expect(missing()).toEqual([
      ['Save what you changed', '#about-you'],
      ['Answer the question about the companies', '#which-companies'],
    ]);
  });

  it('lets a helper finish it, and says what only the owner can do', async () => {
    const without = await openSetUp(atTheMailbox({ mayDo: 'manage', hasConsent: false }));
    expect(missing().map(([label]) => label)).toEqual([
      'The agreement, which only the owner can give',
      'A mailbox, which only the owner can connect, or the choice to send every letter yourself',
    ]);
    without.unmount();
    const opened = await openSetUp(
      atTheMailbox({ mayDo: 'manage', setUp: 'reply-texts' }, connected()),
    );
    await press(WRITE);
    expect(ends(opened)).toEqual([{ byHand: false }]);
  });

  it('writes nothing for a place without letters, and says so', async () => {
    const pretend = atTheMailbox({ setUp: 'reply-texts', hasLetters: false }, connected());
    await openSetUp(pretend);
    expect(start()).toHaveTextContent('Unlisted cannot write letters for this place yet');
    expect(start()).not.toHaveTextContent('writes the first letters');
    expect(start()).not.toHaveTextContent('Check and send');
    await press('Finish the set-up');
    expect(pretend.world.of(ZOE).person.setUp).toBe('none');
  });

  it.each([
    [{ reason: 'no-consent', details: {} }, 'The agreement is missing.'],
    [{ reason: 'set-up-not-finished', details: {} }, 'The mailbox has not passed a test yet.'],
    [{ reason: 'wait', details: { seconds: 61 } }, 'Try again in 2 minutes. Nothing was written.'],
  ] as const)('says why the server does not take it: %j', async (refusal, words) => {
    const pretend = atTheMailbox({ setUp: 'reply-texts' }, connected());
    pretend.behave({ kind: 'refuses', refusal }, 'finishSetUp');
    await openSetUp(pretend);
    await press(WRITE);
    expect(within(start()).getByRole('alert')).toHaveTextContent(words);
    expect(window.location.pathname).toBe(`/people/${ZOE}/set-up`);
  });

  it('goes on when only the answer got lost, because the server has finished it', async () => {
    const pretend = atTheMailbox({ setUp: 'reply-texts' }, connected());
    pretend.behave({ kind: 'loses-answer' }, 'finishSetUp');
    const opened = await openSetUp(pretend);
    await press(WRITE);
    expect(ends(opened)).toHaveLength(1);
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
  });

  it('says that it does not know when the server cannot be asked either, or that it is not finished', async () => {
    const pretend = atTheMailbox({ setUp: 'reply-texts' }, connected());
    await openSetUp(pretend);
    pretend.behave({ kind: 'no-connection' });
    await press(WRITE);
    const alert = () => within(start()).getByRole('alert');
    expect(alert()).toHaveTextContent('Unlisted does not know whether the set-up is finished');
    pretend.behave({ kind: 'works' });
    pretend.behave({ kind: 'no-connection' }, 'finishSetUp');
    await press(WRITE);
    expect(alert()).toHaveTextContent('The set-up could not be finished');
    expect(window.location.pathname).toBe(`/people/${ZOE}/set-up`);
  });

  it('says that it is finished to whoever comes back', async () => {
    await openSetUp(atTheMailbox({ setUp: 'none' }, connected()));
    expect(start()).toHaveTextContent('The set-up is finished.');
    expect(within(start()).queryByRole('button')).toBeNull();
    expect(step('Start')).toHaveTextContent('Done');
    fireEvent.click(within(start()).getByRole('link', { name: 'See how the requests are doing' }));
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
  });

  it('promises nothing that is not there: no day for the next letters, and nothing sent by itself', async () => {
    await openSetUp(atTheMailbox());
    expect(document.body).not.toHaveTextContent(/once a week|autopilot|by itself/i);
  });
});
