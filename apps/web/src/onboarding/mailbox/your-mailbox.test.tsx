import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIL_FIELD_NAMES as NAMES, type MailProblem, type MailboxAnswer } from '@unlisted/core';
import { openApp, settled, type OpenedApp } from '../../server/pretend/open-app.js';
import { PretendServer } from '../../server/pretend/pretend-server.js';
import { NOW, ZOE } from '../../server/pretend/world.js';
import { setNarrow } from '../../ui/narrow.test-helper.js';
import {
  NO_MAILBOX,
  atTheMailbox,
  failed,
  field,
  openSetUp,
  part,
  press,
  said,
  step,
  type,
} from '../../server/pretend/open-set-up.js';

const PASSWORD = 'marker-mailbox-password';
/** Made up, and in two parts, because the leak check takes them for real ones. */
const AT_GMAIL = ['zoe.example', 'gmail.com'].join('@');
const AT_MICROSOFT = ['zoe.example', 'hotmail.com'].join('@');
const TEST = 'Test the connection';
const IT_WORKS = 'It works. Unlisted can send from this mailbox and read the answers.';
const SETTINGS = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
} as const;
const GMAIL = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.gmail.com', port: 587, security: 'starttls' },
  reading: { host: 'imap.gmail.com', port: 993, security: 'ssl' },
} as const;
const saved = (
  test: MailboxAnswer['test'] = { state: 'passed', at: NOW },
  settings: MailboxAnswer['settings'] = SETTINGS,
): MailboxAnswer => ({ state: 'saved', settings, test });

const mailbox = () => part('Your mailbox');
const provider = (id: string) => {
  type('Mail provider', id);
};
/** The pretend server signs in an admin otherwise. */
const asUser = (pretend: PretendServer): PretendServer => {
  pretend.world.role = 'user';
  return pretend;
};
const servers = () => within(mailbox()).queryByRole('link', { name: 'Servers' });
const byHand = () => press('I send every letter myself', 'radio');
/** The page asks once more every five seconds. */
const later = async () => {
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  await settled();
};
const sentTo = ({ changes }: OpenedApp, end: string) =>
  changes().filter(({ url }) => url.endsWith(end));

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('[onboarding] [mail-connection] connecting a mailbox', () => {
  it('waits for the details, because the address comes from them', async () => {
    const pretend = new PretendServer();
    pretend.world.people.clear();
    const { asked } = await openApp('/', pretend);
    expect(mailbox()).toHaveTextContent('Save the details above first.');
    expect(within(mailbox()).queryByRole('radio')).toBeNull();
    expect(asked.some(({ url }) => url.includes('mailbox'))).toBe(false);
  });

  it('fills in everything for Gmail, and shows how to get an app password', async () => {
    const opened = await openSetUp(atTheMailbox());
    expect(field('Mail provider')).toHaveValue('gmail');
    const steps = within(within(mailbox()).getByRole('list')).getAllByRole('listitem');
    expect(steps).toHaveLength(4);
    const link = within(steps[1] ?? mailbox()).getByRole('link', { name: /Open the page/ });
    expect(link).toHaveAttribute('href', 'https://myaccount.google.com/apppasswords');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByLabelText(NAMES['sending.host'])).toBeNull();

    type('App password', PASSWORD);
    await press(TEST);
    expect(sentTo(opened, '/mailbox').map(({ body }) => body)).toEqual([
      { settings: GMAIL, password: PASSWORD },
    ]);
    expect(mailbox()).toHaveTextContent('The test is not over yet.');
    expect(step('Your mailbox')).toHaveTextContent('Being tested');
    expect(document.body).toHaveTextContent('Mailbox not connected yet');
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(step('Your mailbox')).toHaveTextContent('Done');
    expect(document.body).toHaveTextContent('Mailbox connected');
  });

  it('asks for the user name only where the address does not say it', async () => {
    const pretend = atTheMailbox();
    const { person } = pretend.world.of(ZOE);
    if (person.details) person.details = { ...person.details, email: AT_GMAIL };
    await openSetUp(pretend);
    expect(screen.queryByLabelText(NAMES.username)).toBeNull();
    provider('custom');
    expect(field(NAMES.username)).toHaveValue(AT_GMAIL);
  });

  it('keeps the user name while somebody types it, and never saves half of it for Gmail', async () => {
    const old = ['zoe.old', 'gmail.com'].join('@');
    const now = ['zoe', 'gmail.com'].join('@');
    const pretend = atTheMailbox({}, saved(undefined, { ...GMAIL, username: old }));
    const { person } = pretend.world.of(ZOE);
    if (person.details) person.details = { ...person.details, email: now };
    const opened = await openSetUp(pretend);
    await press('Change it');
    for (const typed of ['', 'z', 'zoe']) {
      type(NAMES.username, typed);
      expect(field(NAMES.username)).toHaveValue(typed);
    }
    type('App password', PASSWORD);
    await press(TEST);
    expect(field(NAMES.username)).toHaveFocus();
    expect(said(NAMES.username)).toContain('the whole email address');
    expect(sentTo(opened, '/mailbox')).toEqual([]);
    type(NAMES.username, now);
    expect(field(NAMES.username)).toHaveValue(now);
    await press(TEST);
    expect(sentTo(opened, '/mailbox')[0]?.body).toMatchObject({ settings: { username: now } });
  });

  it('signs in to Gmail with the whole address where it does not ask for the user name', async () => {
    const pretend = atTheMailbox();
    const { person } = pretend.world.of(ZOE);
    if (person.details) person.details = { ...person.details, email: AT_GMAIL };
    const opened = await openSetUp(pretend);
    provider('custom');
    type(NAMES.username, 'zoe.example');
    provider('gmail');
    expect(screen.queryByLabelText(NAMES.username)).toBeNull();
    type('App password', PASSWORD);
    await press(TEST);
    expect(sentTo(opened, '/mailbox')[0]?.body).toMatchObject({
      settings: { username: AT_GMAIL },
    });
  });

  it('takes the servers of any other provider, with the usual ports', async () => {
    const opened = await openSetUp(atTheMailbox());
    provider('custom');
    type(NAMES['sending.host'], ' smtp.example.org ');
    type(NAMES['reading.host'], 'imap.example.org');
    type(NAMES.username, 'zoe');
    type('Password', PASSWORD);
    await press(TEST);
    expect(sentTo(opened, '/mailbox')[0]?.body).toEqual({
      settings: { ...SETTINGS, username: 'zoe' },
      password: PASSWORD,
    });
  });

  it('changes the port with the encryption, but not one that somebody typed', async () => {
    await openSetUp(atTheMailbox());
    provider('custom');
    const [port, security] = [NAMES['sending.port'], NAMES['sending.security']];
    type(security, 'starttls');
    expect(field(port)).toHaveValue('587');
    type(port, '2525');
    type(security, 'ssl');
    expect(field(port)).toHaveValue('2525');
  });

  it('offers STARTTLS for reading only for a server on the same machine', async () => {
    const opened = await openSetUp(atTheMailbox());
    provider('custom');
    const security = NAMES['reading.security'];
    expect(screen.queryByLabelText(security)).toBeNull();
    type(NAMES['reading.host'], 'localhost');
    type(security, 'starttls');
    expect(field(NAMES['reading.port'])).toHaveValue('143');
    // The choice goes away, and must not stay behind where nobody sees it.
    type(NAMES['reading.host'], 'imap.example.org');
    expect(screen.queryByLabelText(security)).toBeNull();
    type(NAMES['sending.host'], 'smtp.example.org');
    type('Password', PASSWORD);
    await press(TEST);
    expect(sentTo(opened, '/mailbox')[0]?.body).toMatchObject({ settings: SETTINGS });
  });

  it('says at once that the addresses of Microsoft do not work, and what does', async () => {
    const pretend = atTheMailbox();
    const { person } = pretend.world.of(ZOE);
    if (person.details) person.details = { ...person.details, email: AT_MICROSOFT };
    await openSetUp(pretend);
    expect(mailbox()).toHaveTextContent('These addresses do not work here');
    expect(within(mailbox()).queryByRole('button', { name: TEST })).toBeNull();
    expect(within(mailbox()).queryByRole('combobox')).toBeNull();
  });

  it('says the same when somebody chooses Microsoft, and leads back', async () => {
    await openSetUp(atTheMailbox());
    provider('microsoft');
    expect(mailbox()).toHaveTextContent('These addresses do not work here');
    expect(within(mailbox()).queryByRole('button', { name: TEST })).toBeNull();
    provider('gmail');
    expect(within(mailbox()).getByRole('button', { name: TEST })).toBeInTheDocument();
  });

  it('keeps the folders that are read when the rest is entered again', async () => {
    const settings = { ...SETTINGS, mailboxes: ['INBOX', 'Spam'] };
    const opened = await openSetUp(atTheMailbox({}, saved(undefined, settings)));
    await press('Change it');
    type('Password', PASSWORD);
    await press(TEST);
    expect(sentTo(opened, '/mailbox')[0]?.body).toMatchObject({ settings });
  });

  it('shows what is saved, and lets it be as it was', async () => {
    const { changes } = await openSetUp(atTheMailbox({}, saved()));
    expect(mailbox()).toHaveTextContent('smtp.example.org, port 465');
    expect(mailbox()).toHaveTextContent('imap.example.org, port 993');
    expect(within(mailbox()).queryByLabelText('Password')).toBeNull();
    await press('Change it');
    expect(field(NAMES['sending.host'])).toHaveValue('smtp.example.org');
    expect(field('Password')).toHaveValue('');
    type(NAMES['sending.host'], 'other.example.org');
    await press('Keep it as it was');
    expect(mailbox()).toHaveTextContent('smtp.example.org, port 465');
    expect(changes()).toEqual([]);
  });

  it('says how it is that another address sends than the one that signs in', async () => {
    await openSetUp(
      atTheMailbox({}, saved(undefined, { ...SETTINGS, username: 'main@example.org' })),
    );
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(mailbox()).toHaveTextContent(
      'The letters go out from zoe@example.org, and Unlisted signs in as main@example.org.',
    );
    await press('Test again');
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
  });

  it('takes the part before the @ for the same address', async () => {
    await openSetUp(atTheMailbox({}, saved(undefined, { ...SETTINGS, username: 'Zoe' })));
    expect(mailbox()).not.toHaveTextContent('The letters go out from');
  });
});

describe('[onboarding] [plain-language] each result of a test in words of its own', () => {
  const RESULTS: readonly (readonly [MailProblem, RegExp, string])[] = [
    ['wrong-password', /did not accept the user name or the password/, 'MAILBOX-02'],
    ['server-unreachable', /did not answer, or offers no safe connection/, 'MAILBOX-03'],
    ['bad-certificate', /certificate is not valid/, 'MAILBOX-04'],
    ['sending-limit', /takes nothing more for now/, 'MAILBOX-05'],
    ['sender-refused', /does not let this mailbox send/, 'MAILBOX-06'],
    ['address-not-supported', /special characters/, 'MAILBOX-08'],
    ['sender-not-checked', /did not say whether it takes letters/, 'MAILBOX-09'],
    ['server-not-usable', /your admin has to allow it/, 'MAILBOX-10'],
    ['disk-full', /disk of the server is full/, 'DISK-01'],
    ['interrupted', /did not come to an end/, 'APP-01'],
  ];
  it.each(RESULTS)('%s', async (problem, words, code) => {
    await openSetUp(asUser(atTheMailbox({}, saved(failed(problem, 'reading')))));
    const alert = within(mailbox()).getByRole('alert');
    expect(alert).toHaveTextContent(words);
    expect(alert).toHaveTextContent(`(${code})`);
    for (const [other, its] of RESULTS) {
      if (other !== problem) expect(alert).not.toHaveTextContent(its);
    }
    if (problem !== 'wrong-password') expect(alert).toHaveTextContent('When it wanted to read:');
    expect(mailbox()).not.toHaveTextContent(IT_WORKS);
    expect(step('Your mailbox')).not.toHaveTextContent('Done');
  });

  it('for Gmail, a wrong password also when Gmail only hangs up', async () => {
    await openSetUp(atTheMailbox({}, saved(failed('wrong-password'), GMAIL)));
    expect(mailbox()).toHaveTextContent('The usual Google password does not work here.');
    cleanup();
    await openSetUp(atTheMailbox({}, saved(failed('server-unreachable'), GMAIL)));
    expect(mailbox()).toHaveTextContent('The most likely reason is a wrong app password');
  });

  it('asks for the password again at once when it was wrong', async () => {
    const pretend = atTheMailbox();
    pretend.world.of(ZOE).testEnds = failed('wrong-password');
    await openSetUp(pretend);
    type('App password', PASSWORD);
    await press(TEST);
    await later();
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent('(MAILBOX-02)');
    expect(field('App password')).toHaveValue('');
    delete pretend.world.of(ZOE).testEnds;
    type('App password', 'marker-other');
    await press(TEST);
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
  });

  it('refused twice: not tried again, a new password is needed', async () => {
    const twice = { ...saved(failed('wrong-password')), state: 'reconnect' as const };
    await openSetUp(atTheMailbox({}, twice));
    expect(mailbox()).toHaveTextContent('The mailbox did not accept this password twice');
    expect(within(mailbox()).getAllByRole('alert')).toHaveLength(1);
    expect(within(mailbox()).queryByRole('button', { name: 'Test again' })).toBeNull();
    expect(field('Password')).toBeInTheDocument();
  });

  it('a password that cannot be opened any more is no wrong one', async () => {
    await openSetUp(atTheMailbox({}, { ...saved({ state: 'never' }), state: 'reconnect' }));
    expect(mailbox()).toHaveTextContent('The saved password cannot be used any more');
    expect(mailbox()).not.toHaveTextContent('twice');
  });

  it('a test that broke off can be started again', async () => {
    const opened = await openSetUp(atTheMailbox({}, saved({ state: 'never' })));
    expect(mailbox()).toHaveTextContent('This mailbox was not tested yet');
    await press('Test again');
    expect(sentTo(opened, '/mailbox/test')).toHaveLength(1);
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
  });

  it('too many tries: says how long to wait, and keeps what was typed but the password', async () => {
    const pretend = atTheMailbox();
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'wait', details: { seconds: 350 } } },
      'saveMailbox',
    );
    await openSetUp(pretend);
    provider('custom');
    type(NAMES['sending.host'], 'smtp.example.org');
    type(NAMES['reading.host'], 'imap.example.org');
    type('Password', PASSWORD);
    await press(TEST);
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent('Try again in 6 minutes.');
    expect(field(NAMES['sending.host'])).toHaveValue('smtp.example.org');
    expect(field('Password')).toHaveValue('');
    expect(said('Password')).toContain('no longer on this page');
  });

  it('a server that is not allowed: says so at the field of that server', async () => {
    const pretend = atTheMailbox();
    pretend.behave(
      {
        kind: 'refuses',
        refusal: { reason: 'mail-server-unusable', details: { server: 'reading' } },
      },
      'saveMailbox',
    );
    const tries = async () => {
      await openSetUp(pretend);
      provider('custom');
      type(NAMES['sending.host'], 'smtp.example.org');
      type(NAMES['reading.host'], 'mail.local');
      type('Password', PASSWORD);
      await press(TEST);
      expect(field(NAMES['reading.host'])).toHaveFocus();
      expect(field(NAMES['sending.host'])).not.toHaveAttribute('aria-invalid');
      return said(NAMES['reading.host']);
    };
    expect(await tries()).toContain('allow it under Servers. (MAILBOX-10)');
    expect(servers()).toHaveAttribute('href', '/admin/servers');
    cleanup();
    asUser(pretend);
    expect(await tries()).toContain('your admin has to allow it. (MAILBOX-10)');
    expect(servers()).toBeNull();
  });

  it('[mailbox] a server that is not allowed: names the port too, and only an admin gets the way to allow it', async () => {
    const pretend = atTheMailbox({}, saved(failed('server-not-usable')));
    await openSetUp(pretend);
    const alert = () => within(mailbox()).getByRole('alert');
    expect(alert()).toHaveTextContent('Check the name and the port.');
    expect(alert()).toHaveTextContent('allow it under Servers.');
    expect(alert()).not.toHaveTextContent('your admin');
    expect(servers()).toHaveAttribute('href', '/admin/servers');
    cleanup();
    await openSetUp(asUser(pretend));
    expect(alert()).toHaveTextContent('Check the name and the port.');
    expect(alert()).toHaveTextContent('your admin has to allow it.');
    expect(servers()).toBeNull();
  });

  it('[mailbox] says the same beside the form when the page shows no field for the server', async () => {
    const pretend = atTheMailbox();
    const refusal = { reason: 'mail-server-unusable', details: { server: 'sending' } } as const;
    pretend.behave({ kind: 'refuses', refusal }, 'saveMailbox');
    await openSetUp(pretend);
    provider('gmail');
    type('App password', PASSWORD);
    await press(TEST);
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent('allow it under Servers.');
    expect(servers()).toBeInTheDocument();
  });

  it('folders that are not there: names them, and reads the usual ones after a press', async () => {
    const settings = { ...SETTINGS, mailboxes: ['INBOX', 'Junk Mail'] };
    const test = { ...failed('mailbox-not-read', 'reading'), mailboxesNotFound: ['Junk Mail'] };
    const opened = await openSetUp(atTheMailbox({}, saved(test, settings)));
    expect(mailbox()).toHaveTextContent('These folders are not in the mailbox: Junk Mail.');
    await press('Read the inbox and the spam folder');
    expect(sentTo(opened, '/mailbox/mailboxes').map(({ body }) => body)).toEqual([{}]);
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
  });

  it('says so when it cannot look how the test went, and goes on looking', async () => {
    const pretend = atTheMailbox({}, saved());
    await openSetUp(pretend);
    await press('Test again');
    pretend.behave({ kind: 'no-connection' }, 'mailbox');
    await later();
    expect(mailbox()).toHaveTextContent('could not look for the result just now');
    pretend.behave({ kind: 'works' }, 'mailbox');
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(mailbox()).not.toHaveTextContent('could not look');
  });
});

describe('[onboarding] when only the answer of the server got lost', () => {
  const alert = () => within(mailbox()).getByRole('alert');

  it('shows the mailbox that the server has saved, and how its test goes', async () => {
    const pretend = atTheMailbox();
    pretend.behave({ kind: 'loses-answer' }, 'saveMailbox');
    const opened = await openSetUp(pretend);
    type('App password', PASSWORD);
    await press(TEST);
    await later();
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(sentTo(opened, '/mailbox').filter(({ method }) => method === 'PUT')).toHaveLength(1);
  });

  it('says that nothing was saved when the server says so, and keeps what was typed', async () => {
    const pretend = atTheMailbox();
    pretend.behave({ kind: 'no-connection' }, 'saveMailbox');
    await openSetUp(pretend);
    type(NAMES.username, 'main@example.org');
    type('App password', PASSWORD);
    await press(TEST);
    expect(alert()).toHaveTextContent('The mailbox could not be saved');
    expect(field(NAMES.username)).toHaveValue('main@example.org');
  });

  it.each([
    ['Test again', 'whether the test was started'],
    ['Disconnect the mailbox', 'whether the mailbox was disconnected'],
  ])('says that it does not know when it cannot ask either: %s', async (button, words) => {
    const pretend = atTheMailbox({}, saved());
    await openSetUp(pretend);
    if (button !== 'Test again') await byHand();
    pretend.behave({ kind: 'no-connection' });
    await press(button);
    expect(alert()).toHaveTextContent(`Unlisted does not know ${words}`);
  });

  it('says that the mailbox is disconnected when it is', async () => {
    const pretend = atTheMailbox({}, saved());
    pretend.behave({ kind: 'loses-answer' }, 'removeMailbox');
    await openSetUp(pretend);
    await byHand();
    await press('Disconnect the mailbox');
    expect(mailbox()).toHaveTextContent('The mailbox is disconnected');
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
  });
});

describe('[onboarding] a link to the mailbox from another page', () => {
  it('opens the set-up at that part, with the keys there', async () => {
    const pretend = atTheMailbox();
    pretend.world.of(ZOE).work = { stuck: 'no-mailbox' };
    await openApp(`/people/${ZOE}`, pretend);
    fireEvent.click(screen.getByRole('link', { name: 'Connect a mailbox' }));
    await settled();
    expect(window.location.pathname + window.location.hash).toBe(
      `/people/${ZOE}/set-up#your-mailbox`,
    );
    const title = within(mailbox()).getByRole('heading', { name: /Your mailbox/ });
    expect(title).toHaveFocus();
    // Only when the page opens: later the keys stay where they are.
    const box = screen.getByRole('radio', { name: 'I send every letter myself' });
    box.focus();
    await byHand();
    expect(box).toHaveFocus();
  });

  it('begins at the title without one, and with one that is no part of the page', async () => {
    for (const place of ['', '#nowhere']) {
      const { unmount } = await openApp(`/people/${ZOE}/set-up${place}`, atTheMailbox());
      expect(within(mailbox()).getByRole('heading', { name: /Your mailbox/ })).not.toHaveFocus();
      unmount();
    }
  });
});

describe('[onboarding] sending every letter by hand', () => {
  it('needs no mailbox and no password', async () => {
    const pretend = atTheMailbox();
    const { changes } = await openSetUp(pretend);
    type('App password', PASSWORD);
    await byHand();
    expect(screen.queryByLabelText('App password')).toBeNull();
    expect(mailbox()).not.toHaveTextContent('still being built');
    expect(document.body).toHaveTextContent('You send it from your own mail');
    // It is stored at once, so after a reload it is still there.
    expect(step('Your mailbox')).toHaveTextContent('Done');
    expect(changes().map(({ body }) => body)).toEqual([{ byHand: true }]);
    expect(pretend.world.of(ZOE)).toMatchObject({
      sendsByHand: true,
      person: { setUp: 'reply-texts' },
    });
    await press('Connect my mailbox', 'radio');
    expect(field('App password')).toHaveValue('');
    expect(pretend.world.of(ZOE)).toMatchObject({
      sendsByHand: false,
      person: { setUp: 'mailbox' },
    });
  });

  it('is what the page shows to whoever finished the set-up that way', async () => {
    const pretend = atTheMailbox({ setUp: 'none' });
    pretend.world.of(ZOE).sendsByHand = true;
    await openSetUp(pretend);
    expect(screen.getByRole('radio', { name: 'I send every letter myself' })).toBeChecked();
    expect(step('Your mailbox')).toHaveTextContent('Done');
  });

  it('says that a mailbox stays connected, and disconnects it', async () => {
    const pretend = atTheMailbox({}, saved());
    await openSetUp(pretend);
    await byHand();
    expect(mailbox()).toHaveTextContent('A mailbox is still connected.');
    const button = screen.getByRole('button', { name: 'Disconnect the mailbox' });
    button.focus();
    await press('Disconnect the mailbox');
    expect(pretend.world.of(ZOE).mailbox).toEqual(NO_MAILBOX);
    expect(mailbox()).toHaveTextContent('The mailbox is disconnected');
    expect(within(mailbox()).queryByRole('button')).toBeNull();
    // The button is gone, and the keys go on from this part.
    expect(mailbox()).toContainElement(document.activeElement as HTMLElement);
  });
});

describe('[mailbox] changing later how the letters go', () => {
  const MAILBOX = 'Connect my mailbox';
  const HAND = 'I send every letter myself';
  const radio = (name: string) => within(mailbox()).getByRole('radio', { name });
  /** The set-up is over, and there is no mailbox. */
  const over = (sendsByHand: boolean, more: Parameters<typeof atTheMailbox>[0] = {}) => {
    const pretend = atTheMailbox({ setUp: 'none', ...more });
    pretend.world.of(ZOE).sendsByHand = sendsByHand;
    return pretend;
  };
  const choices = (opened: OpenedApp) => sentTo(opened, '/mailbox/by-hand').map(({ body }) => body);

  it('claims no choice where none is stored, and keeps one from the first press', async () => {
    const pretend = over(false);
    const opened = await openSetUp(pretend);
    expect(radio(MAILBOX)).toBeChecked();
    expect(step('Your mailbox')).not.toHaveTextContent('Done');
    await byHand();
    expect(choices(opened)).toEqual([{ byHand: true }]);
    expect(pretend.world.of(ZOE).sendsByHand).toBe(true);
    expect(radio(HAND)).toBeChecked();
    expect(mailbox()).toHaveTextContent('Saved. Unlisted does not ask for a mailbox any more.');
    expect(mailbox()).toHaveTextContent(
      'reads no replies then. When a company answers, add the answer to its request. Otherwise ' +
        'Unlisted writes a reminder after some weeks.',
    );
    expect(step('Your mailbox')).toHaveTextContent('Done');
  });

  it('takes the choice back with one press, and says how it is then', async () => {
    const pretend = over(true);
    const opened = await openSetUp(pretend);
    await press(MAILBOX, 'radio');
    expect(choices(opened)).toEqual([{ byHand: false }]);
    expect(pretend.world.of(ZOE).sendsByHand).toBe(false);
    expect(mailbox()).toHaveTextContent(
      'Until a mailbox is connected, you still send every letter',
    );
    expect(field('App password')).toBeInTheDocument();
  });

  it('ends with a mailbox that is connected', async () => {
    const pretend = over(false);
    pretend.world.of(ZOE).sendsByHand = true;
    await openSetUp(pretend);
    await press(MAILBOX, 'radio');
    type('App password', PASSWORD);
    await press(TEST);
    await later();
    expect(mailbox()).toHaveTextContent(IT_WORKS);
    expect(pretend.world.of(ZOE).sendsByHand).toBe(false);
  });

  it('says to whoever disconnects the mailbox that they send every letter from then on', async () => {
    const pretend = atTheMailbox({ setUp: 'none' }, saved());
    const opened = await openSetUp(pretend);
    await byHand();
    // The mailbox is still there, so nothing is chosen yet.
    expect(choices(opened)).toEqual([]);
    expect(mailbox()).toHaveTextContent('To send every letter yourself, disconnect it');
    await press('Disconnect the mailbox');
    expect(mailbox()).toHaveTextContent('From now on you send every letter yourself.');
    expect(pretend.world.of(ZOE).sendsByHand).toBe(true);
    expect(radio(HAND)).toBeChecked();
    expect(step('Your mailbox')).toHaveTextContent('Done');
  });

  it('[failure-contract] shows what is still so when it could not be saved', async () => {
    const pretend = over(false);
    await openSetUp(pretend);
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'chooseByHand');
    await byHand();
    expect(within(mailbox()).getByRole('alert')).toHaveTextContent(
      /How the letters go could not be saved.*DATABASE-02/,
    );
    expect(radio(MAILBOX)).toBeChecked();
  });

  it('[failure-contract] sees what was saved when only the answer got lost', async () => {
    const pretend = over(false);
    await openSetUp(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'chooseByHand');
    await byHand();
    expect(within(mailbox()).queryByRole('alert')).toBeNull();
    expect(radio(HAND)).toBeChecked();
  });

  it('[isolation-rule-2] shows a helper how it is, and lets only the owner change it', async () => {
    const opened = await openSetUp(over(true, { mayDo: 'manage' }));
    const its = within(part('(Your|The) mailbox'));
    expect(its.getByRole('radio', { name: HAND })).toBeChecked();
    expect(its.getByRole('radio', { name: /^Connect (my|their) mailbox/ })).toBeDisabled();
    expect(part('(Your|The) mailbox')).toHaveTextContent('Only the owner of these requests can');
    expect(opened.changes()).toEqual([]);
  });

  it('tells a helper before the end of the set-up that only the owner can choose it for good', async () => {
    await openSetUp(atTheMailbox({ mayDo: 'manage' }));
    await byHand();
    expect(part('(Your|The) mailbox')).toHaveTextContent(
      'You can finish the set-up like this. Only the owner can choose it for good',
    );
  });
});

describe('[isolation-rule-1] the mailbox of somebody whom a helper looks after', () => {
  it('can be seen, and only the owner can change it', async () => {
    await openSetUp(atTheMailbox({ mayDo: 'manage' }, saved(failed('bad-certificate'))));
    const part3 = part('(Your|The) mailbox');
    expect(part3).toHaveTextContent('Only the owner of these requests can connect a mailbox');
    expect(part3).toHaveTextContent('certificate');
    expect(within(part3).queryByRole('button')).toBeNull();
    expect(within(part3).queryByRole('textbox')).toBeNull();
  });
});

describe('[secrets] [no-secrets-logged] the password of the mailbox', () => {
  const inPage = () =>
    [...document.querySelectorAll('input')].map(({ value }) => value).join('\n') +
    document.documentElement.outerHTML;

  it.each([
    ['is taken', { kind: 'works' }],
    ['is refused', { kind: 'refuses', refusal: { reason: 'only-the-owner', details: {} } }],
    ['gets no answer', { kind: 'no-connection' }],
  ] as const)('goes from the page as soon as it is sent, when it %s', async (_, behaviour) => {
    const waiting: (() => void)[] = [];
    const pretend = atTheMailbox();
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const { fetch } = pretend;
    let bodies = 0;
    Object.assign(pretend, {
      fetch: async (url: string, init: RequestInit) => {
        if (init.method === 'PUT') {
          bodies += 1;
          expect(init.body).toContain(PASSWORD);
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return fetch(url, init);
      },
    });
    const { asked } = await openSetUp(pretend);
    pretend.behave(behaviour, 'saveMailbox');
    type('App password', PASSWORD);
    expect(field('App password')).toHaveAttribute('type', 'password');
    expect(field('App password')).toHaveAttribute('autocomplete', 'new-password');
    await press(TEST);
    // The answer is not there yet.
    expect(inPage()).not.toContain(PASSWORD);
    // A second press has nothing to send, and starts nothing.
    await press('Starting the test');
    waiting.forEach((go) => {
      go();
    });
    await settled();
    expect(bodies).toBe(1);
    const elsewhere = [
      inPage(),
      window.location.href,
      JSON.stringify(window.history.state),
      JSON.stringify([localStorage, sessionStorage]),
      document.cookie,
      document.title,
      ...asked.map(({ url }) => url),
      ...logs.flatMap((log) => log.mock.calls.flat().map(String)),
    ].join('\n');
    expect(elsewhere).not.toContain(PASSWORD);
  });

  it('goes from the page when a provider is chosen that takes none', async () => {
    await openSetUp(atTheMailbox());
    type('App password', PASSWORD);
    provider('microsoft');
    provider('gmail');
    expect(field('App password')).toHaveValue('');
    provider('custom');
    expect(field('Password')).toHaveValue('');
  });

  it('is asked about before somebody leaves the page with it', async () => {
    await openSetUp(atTheMailbox());
    type('App password', PASSWORD);
    fireEvent.click(screen.getByRole('link', { name: 'Go to the overview' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});

describe('[accessibility] test 21: the mailbox without a mouse and without the screen', () => {
  it('leads to the first field that is wrong, and says at each what is wrong with it', async () => {
    const { changes } = await openSetUp(atTheMailbox());
    provider('custom');
    type(NAMES.username, '');
    await press(TEST);
    expect(field(NAMES['sending.host'])).toHaveFocus();
    for (const name of [NAMES['sending.host'], NAMES['reading.host'], NAMES.username, 'Password']) {
      expect(field(name)).toHaveAttribute('aria-invalid', 'true');
      expect(said(name)).toMatch(/\w+/);
      expect(said(name)).not.toContain(`${name}: `);
    }
    expect(changes()).toEqual([]);
    type(NAMES['sending.host'], 'smtp.example.org');
    expect(field(NAMES['sending.host'])).not.toHaveAttribute('aria-invalid');
  });

  it('says it of letters outside of ASCII before anything is sent', async () => {
    const { changes } = await openSetUp(atTheMailbox());
    type('App password', 'pässword');
    await press(TEST);
    expect(field('App password')).toHaveFocus();
    expect(said('App password')).toContain('cannot log in with this password');
    expect(changes()).toEqual([]);
  });

  it('opens the closed part when a port in it is wrong', async () => {
    await openSetUp(atTheMailbox());
    provider('custom');
    type(NAMES['sending.host'], 'smtp.example.org');
    type(NAMES['reading.host'], 'imap.example.org');
    type(NAMES['sending.port'], 'abc');
    type('Password', PASSWORD);
    await press(TEST);
    expect(field(NAMES['sending.port'])).toHaveFocus();
    expect(field(NAMES['sending.port']).closest('details')).toHaveAttribute('open');
  });

  it('has a name for everything, and reads out how the test goes', async () => {
    await openSetUp(atTheMailbox());
    provider('custom');
    for (const role of ['textbox', 'combobox', 'radio', 'button', 'link'] as const) {
      for (const element of within(mailbox()).queryAllByRole(role, { hidden: true })) {
        expect(element).toHaveAccessibleName();
      }
    }
    expect(within(mailbox()).getByRole('radiogroup', { name: 'How the letters go' })).toBeVisible();
  });

  it('keeps the keys in this part when the form goes away', async () => {
    await openSetUp(atTheMailbox());
    type('App password', PASSWORD);
    const button = within(mailbox()).getByRole('button', { name: TEST });
    button.focus();
    fireEvent.click(button);
    await settled();
    expect(mailbox()).toHaveTextContent('The test is not over yet.');
    expect(document.activeElement).not.toBe(document.body);
    expect(mailbox()).toContainElement(document.activeElement as HTMLElement);
    expect(
      within(mailbox())
        .getAllByRole('status')
        .some((one) => one.textContent.includes('not over yet')),
    ).toBe(true);
  });
});
