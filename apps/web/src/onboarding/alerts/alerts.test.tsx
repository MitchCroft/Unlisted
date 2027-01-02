import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { KINDS_SENT_OUTSIDE } from '@unlisted/core';
import { texts as outside } from '../../notifications/outside-texts.js';
import { MADE_TOPIC } from '../../server/pretend/account-answers.js';
import { openApp, settled } from '../../server/pretend/open-app.js';
import {
  atTheMailbox,
  field,
  openSetUp,
  part,
  press,
  said,
  step,
  type,
} from '../../server/pretend/open-set-up.js';
import { PretendServer } from '../../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE } from '../../server/pretend/world.js';
import { setNarrow } from '../../ui/narrow.test-helper.js';

/** All data is synthetic. */
const SERVER = 'https://ntfy.example.org';
const TOPIC = 'marker-of-a-topic';
const TOKEN = 'marker-of-a-token';
const TITLE = 'Checking and alerts';
const BEGIN = 'Send messages to ntfy';

const alerts = () => part(TITLE);
const channels = (count: number, pretend = atTheMailbox()): PretendServer => {
  const [channel] = pretend.world.channels;
  if (channel === undefined) throw new Error('Expected a made-up channel');
  pretend.world.channels = Array.from({ length: count }, (_, index) => ({
    ...{ ...channel, id: `channel-${String(index)}`, kinds: KINDS_SENT_OUTSIDE },
    ...{ server: SERVER, isEnabled: true, failure: undefined },
  }));
  pretend.world.appServer = undefined;
  return pretend;
};

beforeEach(() => {
  setNarrow(false);
});

describe('[onboarding] [notify-settings] the part "Checking and alerts"', () => {
  it('says that nothing goes unchecked, and that messages outside the app are a choice', async () => {
    await openSetUp(channels(0));
    expect(alerts()).toHaveTextContent('Nothing is sent before somebody has checked it');
    expect(alerts()).toHaveTextContent('You can finish the set-up without this');
    expect(step(TITLE)).toHaveTextContent('Optional');
    expect(within(alerts()).getByRole('link', { name: outside.title })).toHaveAttribute(
      'href',
      '/account/messages',
    );
    // What leaves the app, and who can read it, is there before anything can be entered.
    expect(alerts()).toHaveTextContent('Whoever runs the ntfy server can read it');
    expect(within(alerts()).queryByRole('textbox')).toBeNull();
  });

  it('keeps nobody from finishing the set-up who leaves it out', async () => {
    const { changes } = await openSetUp(channels(0));
    await press('I send every letter myself', 'radio');
    expect(part('Start')).toHaveTextContent('Everything is there.');
    await press('Write the first letters');
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
    expect(changes().some(({ url }) => url.startsWith('/api/channels'))).toBe(false);
  });

  it('adds a place on the same page, and keeps no secret there', async () => {
    const { changes } = await openSetUp(channels(0));
    await press(BEGIN);
    type(outside.server, SERVER);
    type(outside.topic, TOPIC);
    type(outside.token, TOKEN);
    await press('Add');
    expect(changes()).toEqual([
      {
        method: 'POST',
        url: '/api/channels',
        body: { kind: 'ntfy', server: SERVER, topic: TOPIC, token: TOKEN },
      },
    ]);
    expect(alerts()).toHaveTextContent('Added. Send a test message');
    expect(step(TITLE)).toHaveTextContent('Done');
    expect(document.body).not.toHaveTextContent(TOPIC);
    // The form is gone, and with it what was typed.
    expect(within(alerts()).queryByRole('textbox')).toBeNull();
    await press(/^Send a test message/);
    expect(alerts()).toHaveTextContent('The ntfy server took the test message.');
  });

  it('can change, switch off and remove it on the same page', async () => {
    const { pretend } = await openSetUp(channels(1));
    fireEvent.click(within(alerts()).getByRole('switch', { name: outside.isOn }));
    await settled();
    expect(pretend.world.channels[0]?.isEnabled).toBe(false);
    // Nothing goes there now.
    expect(step(TITLE)).toHaveTextContent('Optional');
    await press(/^Remove/);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await settled();
    expect(pretend.world.channels).toEqual([]);
    expect(alerts()).toHaveTextContent('Nowhere but Unlisted so far.');
  });

  it('is there for somebody new before anything is saved, and says for whom it is', async () => {
    const pretend = channels(0, new PretendServer());
    pretend.world.people.clear();
    const { unmount } = await openApp('/', pretend);
    expect(within(alerts()).getByRole('button', { name: BEGIN })).toBeEnabled();
    expect(alerts()).not.toHaveTextContent('The messages go to you');
    unmount();
    await openApp(`/people/${BEN}/set-up`, channels(0, new PretendServer()));
    expect(alerts()).toHaveTextContent(
      'The messages go to you, and not to the person whose requests these are.',
    );
  });

  it('[failure-contract] does not hold up the rest when it cannot be loaded', async () => {
    const pretend = channels(0);
    pretend.behave({ kind: 'no-connection' }, 'channels');
    await openSetUp(pretend);
    expect(alerts()).toHaveTextContent('Unlisted could not load where your messages go');
    await press('I send every letter myself', 'radio');
    expect(part('Start')).toHaveTextContent('Everything is there.');
    pretend.behave({ kind: 'works' }, 'channels');
    fireEvent.click(within(alerts()).getByRole('button', { name: 'Try again' }));
    await settled();
    expect(within(alerts()).getByRole('button', { name: BEGIN })).toBeInTheDocument();
  });
});

describe('[accessibility] test 21: the alerts without a mouse and without the screen', () => {
  it('takes the keys into the form, back out of it, and to the field that is wrong', async () => {
    await openSetUp(channels(0));
    await press(BEGIN);
    expect(field(outside.server)).toHaveFocus();
    await press('Cancel');
    expect(screen.getByRole('button', { name: BEGIN })).toHaveFocus();
    await press(BEGIN);
    type(outside.topic, 'two words');
    await press('Add');
    expect(field(outside.server)).toHaveFocus();
    expect(field(outside.server)).toHaveAttribute('aria-invalid', 'true');
    expect(said(outside.server)).toContain('is missing');
    expect(said(outside.topic)).toContain('can have only letters');
  });

  it('reads out a failure only after a test, and not one that is there from the start', async () => {
    const pretend = channels(1);
    pretend.world.channels = pretend.world.channels.map((channel) => ({
      ...channel,
      failure: { at: NOW, problem: 'not-reached' },
    }));
    pretend.world.testFails = 'not-reached';
    await openSetUp(pretend);
    expect(alerts()).toHaveTextContent('The last message did not arrive');
    expect(screen.queryByRole('alert')).toBeNull();
    await press(/^Send a test message/);
    expect(screen.getByRole('alert')).toHaveTextContent('The last message did not arrive');
  });

  it('has a name for everything', async () => {
    await openSetUp(channels(1));
    await press(BEGIN);
    for (const role of ['textbox', 'switch', 'button', 'link'] as const) {
      const found = within(alerts()).queryAllByRole(role, { hidden: true });
      expect(found.length, role).toBeGreaterThan(0);
      for (const element of found) expect(element).toHaveAccessibleName();
    }
  });

  it('can be reached with a link from another page', async () => {
    await openApp(`/people/${ZOE}/set-up#checking-and-alerts`, channels(0));
    await waitFor(() => {
      expect(screen.getByRole('heading', { name: new RegExp(TITLE) })).toHaveFocus();
    });
  });

  it('asks before what was typed, or a topic that is shown only once, is lost', async () => {
    await openSetUp(channels(0));
    const leave = () => {
      fireEvent.click(screen.getByRole('link', { name: 'Go to the overview' }));
      return screen.queryByRole('dialog');
    };
    await press(BEGIN);
    type(outside.server, SERVER);
    expect(leave()).toHaveTextContent('Leave without saving?');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Go back' }));
    await press('Add');
    expect(alerts()).toHaveTextContent(MADE_TOPIC);
    expect(leave()).toHaveTextContent('Leave without saving?');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Go back' }));
    await press('I have copied it');
    expect(leave()).toBeNull();
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
  });
});
