import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { KINDS_SENT_OUTSIDE, MOST_CHANNELS } from '@unlisted/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { MADE_TOPIC } from '../server/pretend/account-answers.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { texts } from './outside-texts.js';

beforeEach(() => {
  setNarrow(false);
});

/** All data is synthetic. */
const PAGE = '/account/messages';
const SERVER = 'https://ntfy.example.org';
const TOPIC = 'marker-of-a-topic';
const TOKEN = 'marker-of-a-token';

const withChannels = (count: number, appServer?: string) => {
  const pretend = new PretendServer();
  const { world } = pretend;
  const [channel] = world.channels;
  if (channel === undefined) throw new Error('Expected a made-up channel');
  world.channels = Array.from({ length: count }, (_, index) => ({
    ...{ ...channel, id: `channel-${String(index)}`, kinds: KINDS_SENT_OUTSIDE },
    failure: undefined,
  }));
  world.appServer = appServer;
  return pretend;
};
const page = () => screen.getByRole('main');
const press = async (name: string | RegExp, where: HTMLElement = page()) => {
  fireEvent.click(within(where).getByRole('button', { name }));
  await settled();
};
const field = (name: string) => within(page()).getByLabelText(name);
const type = (name: string, value: string) => {
  fireEvent.change(field(name), { target: { value } });
};

describe('[notify-settings] the page "Messages outside Unlisted"', () => {
  it('is reached from "Your account", and says what leaves the app and who can read it', async () => {
    await openApp('/account', withChannels(0));
    fireEvent.click(screen.getByRole('link', { name: 'Get messages outside Unlisted' }));
    await settled();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Messages outside Unlisted',
    );
    expect(page()).toHaveTextContent('It has no names, no addresses');
    expect(page()).toHaveTextContent('Whoever runs the ntfy server can read it');
    expect(page()).toHaveTextContent('Unlisted cannot take it back');
    expect(page()).toHaveTextContent('Nowhere but Unlisted so far.');
    // No server is filled in that nobody has chosen.
    expect(field(texts.server)).toHaveValue('');
  });

  it('adds a channel, keeps no secret on the page, and says to try it out', async () => {
    const { changes } = await openApp(PAGE, withChannels(0));
    type(texts.server, SERVER);
    type(texts.topic, TOPIC);
    type(texts.token, TOKEN);
    await press('Add');
    expect(changes()).toEqual([
      {
        method: 'POST',
        url: '/api/channels',
        body: { kind: 'ntfy', server: SERVER, topic: TOPIC, token: TOKEN },
      },
    ]);
    expect(page()).toHaveTextContent('Added. Send a test message');
    for (const input of page().querySelectorAll('input')) {
      expect([TOPIC, TOKEN]).not.toContain(input.value);
    }
    expect(page()).not.toHaveTextContent(TOPIC);
    expect(page()).not.toHaveTextContent('Copy the topic now');
  });

  it('shows a topic that the app made up once, with a hint to copy it', async () => {
    const pretend = withChannels(0);
    const { unmount } = await openApp(PAGE, pretend);
    type(texts.server, SERVER);
    await press('Add');
    const made = screen.getByRole('region', { name: 'Copy the topic now' });
    expect(made).toHaveTextContent(MADE_TOPIC);
    expect(made).toHaveTextContent('shows it only this once');
    expect(made).toHaveFocus();
    await press('I have copied it');
    expect(document.body).not.toHaveTextContent(MADE_TOPIC);
    unmount();
    await openApp(PAGE, pretend);
    expect(document.body).not.toHaveTextContent(MADE_TOPIC);
    expect(screen.getByRole('group', { name: SERVER })).toBeInTheDocument();
  });

  it('keeps a made-up topic that nobody has copied yet when another channel is added', async () => {
    await openApp(PAGE, withChannels(0));
    const shown = () => screen.queryAllByRole('region', { name: 'Copy the topic now' });
    type(texts.server, SERVER);
    await press('Add');
    type(texts.server, 'https://ntfy.second.example');
    await press('Add');
    expect(shown()).toHaveLength(2);
    expect(shown()[0]).toHaveTextContent(SERVER);
    expect(shown()[1]).toHaveTextContent('https://ntfy.second.example');
    expect(shown()[1]).toHaveFocus();
    type(texts.server, 'https://ntfy.third.example');
    type(texts.topic, TOPIC);
    await press('Add');
    expect(shown()).toHaveLength(2);
    await press('I have copied it', shown()[0]);
    expect(shown()).toHaveLength(1);
    expect(shown()[0]).toHaveTextContent('https://ntfy.second.example');
  });

  it('fills in the server that whoever runs the app has set', async () => {
    await openApp(PAGE, withChannels(0, 'https://ntfy.home.example'));
    expect(field(texts.server)).toHaveValue('https://ntfy.home.example');
  });

  it('says at each field what is wrong, and when there are too many', async () => {
    const { unmount } = await openApp(PAGE, withChannels(0));
    type(texts.topic, 'two words');
    await press('Add');
    expect(page()).toHaveTextContent('Server is missing. Enter the address of your ntfy server');
    expect(page()).toHaveTextContent('Topic can have only letters from a to z');
    expect(field(texts.server)).toHaveFocus();
    unmount();
    await openApp(PAGE, withChannels(MOST_CHANNELS));
    type(texts.server, SERVER);
    await press('Add');
    expect(page()).toHaveTextContent('You have 5 already, and no more can be added.');
  });

  it('switches a channel off, and chooses what goes there', async () => {
    const { pretend } = await openApp(PAGE, withChannels(1));
    fireEvent.click(screen.getByRole('switch', { name: 'Send messages there' }));
    await settled();
    expect(pretend.world.channels[0]?.isEnabled).toBe(false);
    const news = screen.getByRole('group', { name: 'News, with nothing to do' });
    for (const its of within(news).getAllByRole('switch')) expect(its).not.toBeChecked();
    fireEvent.click(within(news).getByRole('switch', { name: 'Your letters have gone' }));
    await settled();
    expect(pretend.world.channels[0]?.kinds).toEqual([...KINDS_SENT_OUTSIDE, 'batch_sent']);
    expect(page()).toHaveTextContent('What goes there: 8 of 10');
  });

  it('offers what is only for admins to nobody else', async () => {
    const pretend = withChannels(1);
    pretend.world.role = 'user';
    await openApp(PAGE, pretend);
    expect(page()).toHaveTextContent('What goes there: 6 of 9');
    expect(page()).not.toHaveTextContent('The work for somebody is on hold');
    fireEvent.click(screen.getByRole('switch', { name: 'A company refused twice' }));
    await settled();
    // It is stored all the same, for the day on which they are an admin.
    expect(pretend.world.channels[0]?.kinds).toContain('work_on_hold');
  });

  it('asks for the topic and the token again for a change, and shows neither', async () => {
    const { changes } = await openApp(PAGE, withChannels(1));
    await press(/^Change/);
    const card = screen.getByRole('group', { name: SERVER });
    expect(card).toHaveTextContent('Enter the topic again, and the token if there is one.');
    const [server, topic, token] = [texts.server, texts.topic, texts.token].map((name) =>
      within(card).getByLabelText(name),
    );
    expect(server).toHaveValue(SERVER);
    expect(server).toHaveFocus();
    expect([topic, token].map((its) => (its as HTMLInputElement).value)).toEqual(['', '']);
    await press('Save', card);
    expect(card).toHaveTextContent('Topic has to be entered again');
    fireEvent.change(within(card).getByLabelText(texts.topic), { target: { value: TOPIC } });
    await press('Save', card);
    expect(changes().at(-1)).toEqual({
      method: 'PUT',
      url: '/api/channels/channel-0/target',
      body: { server: SERVER, topic: TOPIC },
    });
    expect(card).toHaveTextContent('Changed. Send a test message');
  });

  it('asks before it removes one', async () => {
    const { pretend, changes } = await openApp(PAGE, withChannels(1));
    await press(/^Remove/);
    await press('Keep it', screen.getByRole('dialog'));
    expect(changes()).toEqual([]);
    await press(/^Remove/);
    expect(screen.getByRole('dialog')).toHaveTextContent(
      'What was sent before stays on the server',
    );
    await press('Remove', screen.getByRole('dialog'));
    expect(pretend.world.channels).toEqual([]);
    expect(page()).toHaveTextContent(`Nothing goes to ${SERVER} any more.`);
  });
});

describe('[notify-settings] the button "Send a test message"', () => {
  it('says whether it arrived, and what the person can look at', async () => {
    await openApp(PAGE, withChannels(1));
    await press(/^Send a test message/);
    expect(page()).toHaveTextContent('The ntfy server took the test message.');
    expect(page()).not.toHaveTextContent('The last message did not arrive');
  });

  it('says that it takes a while, and then what may be wrong, also at home', async () => {
    const pretend = withChannels(1);
    pretend.world.testFails = 'not-reached';
    await openApp(PAGE, pretend);
    pretend.behave({ kind: 'slow', ms: 100 }, 'testChannel');
    await press(/^Send a test message/);
    expect(page()).toHaveTextContent('If it does not arrive, you will see that after ten seconds.');
    await waitFor(() => {
      expect(page()).toHaveTextContent('The last message did not arrive');
    });
    expect(page()).toHaveTextContent('If the server is in your home network');
    expect(page()).toHaveTextContent('OUTBOUND_ALLOW=https://ntfy.home.example');
    expect(page()).not.toHaveTextContent('after ten seconds');
  });

  it('lets nobody change or remove the channel while it is on its way, and says why', async () => {
    const pretend = withChannels(1);
    await openApp(PAGE, pretend);
    pretend.behave({ kind: 'slow', ms: 100 }, 'testChannel');
    await press(/^Send a test message/);
    for (const name of [/^Change/, /^Remove/]) {
      const button = within(page()).getByRole('button', { name });
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(/Until then, you cannot change anything here\.$/);
      await press(name);
    }
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(page()).not.toHaveTextContent('Enter the topic again');
    await waitFor(() => {
      expect(page()).toHaveTextContent('The ntfy server took the test message.');
    });
    await press(/^Change/);
    expect(page()).toHaveTextContent('Enter the topic again');
  });

  it('takes the failure before away until it is over, so that the same one is news', async () => {
    const pretend = withChannels(1);
    pretend.world.testFails = 'refused';
    await openApp(PAGE, pretend);
    await press(/^Send a test message/);
    const before = within(page()).getByRole('alert');
    expect(before).toHaveTextContent('The last message did not arrive');
    pretend.behave({ kind: 'slow', ms: 100 }, 'testChannel');
    await press(/^Send a test message/);
    expect(page()).not.toHaveTextContent('The last message did not arrive');
    const after = await within(page()).findByRole('alert');
    expect(after).toHaveTextContent('The last message did not arrive');
    // Another one, which a screen reader reads out again.
    expect(after).not.toBe(before);
  });

  it('says so when the channel was changed meanwhile, in another tab', async () => {
    const pretend = withChannels(1);
    await openApp(PAGE, pretend);
    const refusal = { reason: 'changed-since', details: {} } as const;
    pretend.behave({ kind: 'refuses', refusal }, 'testChannel');
    await press(/^Send a test message/);
    expect(page()).toHaveTextContent('This was changed while the test message was on its way.');
    expect(within(page()).getByRole('button', { name: /^Change/ })).not.toHaveAttribute(
      'aria-disabled',
    );
  });

  it('says when the next one may go', async () => {
    const pretend = withChannels(1);
    pretend.world.testMessages = 5;
    await openApp(PAGE, pretend);
    await press(/^Send a test message/);
    expect(page()).toHaveTextContent(
      'There were too many test messages. You can send the next one in 30 minutes.',
    );
  });
});
