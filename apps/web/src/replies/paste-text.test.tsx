import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Refusal, ReplyLine } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, refOf } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const pane = () => screen.getByRole('region', { name: 'The company you chose' });
const inPane = () => within(pane());
const press = async (name: string) => {
  fireEvent.click(inPane().getByRole('button', { name }));
  await settled();
};
const ADD = 'Add the text';
const field = () => inPane().getByRole('textbox', { name: 'The text of the reply' });

/** The reply of a request with something else about it, in the list and in the history. */
function withReply(at: number, more: Partial<ReplyLine>): PretendServer {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  of.replies = of.replies.map((one) => {
    if (one.ref !== refOf(at)) return one;
    const hasText = (more.text ?? one.text) === 'kept';
    return { ...one, ...more, content: hasText ? one.content : undefined };
  });
  of.requests = of.requests.map((one) =>
    one.ref !== refOf(at)
      ? one
      : {
          ...one,
          timeline: one.timeline.map((entry) =>
            entry.kind === 'reply' ? { ...entry, reply: { ...entry.reply, ...more } } : entry,
          ),
        },
  );
  return pretend;
}
const open = (at: number, pretend?: PretendServer) =>
  openApp(`/people/${ZOE}/companies/${refOf(at)}`, pretend);
const offered = () => inPane().queryByRole('button', { name: ADD }) !== null;

describe('[reply-text] the text of a reply whose text is not here', () => {
  it('can be pasted beside it, for the timeline only', async () => {
    const { changes } = await open(7);
    await press(ADD);
    expect(field()).toHaveFocus();
    expect(pane()).toHaveTextContent('It changes nothing about the request.');
    fireEvent.change(field(), { target: { value: 'We have <b>removed</b> it.' } });
    await press('Save the text');
    expect(changes()).toEqual([
      {
        method: 'PUT',
        url: `/api/people/${ZOE}/replies/reply-2/text`,
        body: { text: 'We have <b>removed</b> it.' },
      },
    ]);
    expect(offered()).toBe(false);
    expect(inPane().queryByRole('textbox')).toBeNull();
    const reply = inPane().getByText('They say it is done').closest('details');
    if (reply === null) throw new Error('It cannot be opened');
    reply.open = true;
    fireEvent(reply, new Event('toggle'));
    await settled();
    expect(reply).toHaveTextContent('We have <b>removed</b> it.');
    expect(reply).toHaveTextContent('Somebody added this text by hand.');
  });

  it('is in sight without opening anything', async () => {
    await open(7);
    expect(inPane().getByRole('button', { name: ADD })).toBeVisible();
  });

  it('is in sight too when something else came after it', async () => {
    const pretend = withReply(7, {});
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one) =>
      one.ref === refOf(7)
        ? { ...one, timeline: [...one.timeline, { kind: 'form', at: NOW, text: undefined }] }
        : one,
    );
    const { changes } = await open(7, pretend);
    expect(inPane().getByRole('button', { name: ADD })).toBeVisible();
    expect(inPane().getByText(/^1 earlier, since/)).toBeVisible();
    await press(ADD);
    fireEvent.change(field(), { target: { value: 'Made-up words' } });
    await press('Save the text');
    expect(changes()[0]?.url).toBe(`/api/people/${ZOE}/replies/reply-2/text`);
    expect(offered()).toBe(false);
    expect(inPane().getByText(/^2 earlier, since/)).toBeVisible();
  });

  it('can be pasted where somebody has to read it first', async () => {
    await open(5, withReply(5, { text: 'not-fetched' }));
    await press(ADD);
    fireEvent.change(field(), { target: { value: 'Made-up words' } });
    await press('Save the text');
    expect(inPane().getByRole('region', { name: /What they wrote on/ })).toHaveTextContent(
      'Made-up words',
    );
  });

  it.each([
    ['not-fetched', 'read-by-the-app', true],
    ['too-old', 'pasted', true],
    ['switched-off', 'pasted', true],
    // It would be refused.
    ['switched-off', 'nothing', false],
    ['not-fetched', 'nothing', false],
    // It comes by itself.
    ['not-yet', 'read-by-the-app', false],
    ['for-owner-only', 'read-by-the-app', false],
    ['kept', 'read-by-the-app', false],
  ] as const)('is asked for only where it helps: %s with %s', async (text, replyTexts, is) => {
    const pretend = withReply(7, { text });
    pretend.world.of(ZOE).person.replyTexts = replyTexts;
    await open(7, pretend);
    expect(offered()).toBe(is);
  });

  it('is not for somebody who may only look', async () => {
    const pretend = withReply(7, {});
    pretend.world.of(ZOE).person.mayDo = 'view';
    await open(7, pretend);
    expect(offered()).toBe(false);
  });

  it.each([
    [{ reason: 'has-text', details: {} }, 'The text of this reply is here by now'],
    [{ reason: 'texts-off', details: {} }, 'no text is kept for this person'],
    [{ reason: 'only-the-owner', details: {} }, 'Only whoever added this person'],
    [{ reason: 'unreadable', details: {} }, 'cannot be read'],
  ] satisfies [Refusal, string][])(
    'says why it is not saved, and keeps it: %s',
    async (why, says) => {
      const pretend = new PretendServer();
      pretend.behave({ kind: 'refuses', refusal: why }, 'pasteReplyText');
      await open(7, pretend);
      await press(ADD);
      fireEvent.change(field(), { target: { value: 'Made-up words' } });
      await press('Save the text');
      expect(inPane().getByRole('alert')).toHaveTextContent('The text is not saved');
      expect(inPane().getByRole('alert')).toHaveTextContent(says);
      expect(field()).toHaveValue('Made-up words');
    },
  );

  it('[failure-contract] does not say that it is not saved when only the answer got lost', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'loses-answer' }, 'pasteReplyText');
    await open(7, pretend);
    await press(ADD);
    fireEvent.change(field(), { target: { value: 'Made-up words' } });
    await press('Save the text');
    expect(inPane().getByRole('alert')).toHaveTextContent(
      'Unlisted does not know whether the text is saved',
    );
    expect(field()).toHaveValue('Made-up words');
  });
});

const CHANGE = 'Change the text';
const SAVE = 'Save the text';
const OLD = 'We have removde it.';
const NEW = 'We have removed it.';
const withWords = (at: number, text = OLD) => {
  const pretend = withReply(at, { text: 'pasted' });
  say(pretend, at, text);
  return pretend;
};
/** As if it was changed on another page. */
function say(pretend: PretendServer, at: number, text: string): void {
  const of = pretend.world.of(ZOE);
  const content = { sender: '', subject: '', text, isCut: false, hasAttachments: false };
  of.replies = of.replies.map((one) => (one.ref === refOf(at) ? { ...one, content } : one));
}
const type = (value: string) => fireEvent.change(field(), { target: { value } });
const wordsOn = () => inPane().getByRole('region', { name: /What they wrote on/ });
const changing = () => inPane().queryByRole('button', { name: CHANGE });

describe('[reply-text] a text that somebody added by hand', () => {
  it('can be changed, and the page says that the request stays as it is', async () => {
    const { changes } = await open(5, withWords(5));
    await press(CHANGE);
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue(OLD);
    expect(pane()).toHaveTextContent('The request stays as it is');
    expect(changing()).toBeNull();
    type(NEW);
    await press(SAVE);
    expect(changes()).toMatchObject([
      { method: 'PUT', url: `/api/people/${ZOE}/replies/reply-1/text`, body: { text: NEW } },
    ]);
    expect(inPane().queryByRole('textbox')).toBeNull();
    expect(wordsOn()).toHaveTextContent(NEW);
    expect(wordsOn()).not.toHaveTextContent(OLD);
    expect(changing()).toBeVisible();
  });

  it('can be changed in the timeline, which shows the new one', async () => {
    await open(7, withWords(7));
    const reply = inPane().getByText('They say it is done').closest('details');
    if (reply === null) throw new Error('It cannot be opened');
    reply.open = true;
    fireEvent(reply, new Event('toggle'));
    await settled();
    expect(reply).toHaveTextContent(OLD);
    await press(CHANGE);
    type(NEW);
    await press(SAVE);
    expect(reply).toHaveTextContent(NEW);
    expect(reply).not.toHaveTextContent(OLD);
  });

  it('can be changed after "Add an answer"', async () => {
    await open(5);
    await press('Add an answer');
    const words = { target: { value: 'We have deletd it. Deleted.' } };
    fireEvent.change(inPane().getByRole('textbox'), words);
    await press('Add this answer');
    await vi.waitFor(() => {
      expect(inPane().getByText('They say it is done')).toBeVisible();
    });
    const reply = inPane().getByText('They say it is done').closest('details');
    if (reply === null) throw new Error('It cannot be opened');
    reply.open = true;
    fireEvent(reply, new Event('toggle'));
    await settled();
    await press(CHANGE);
    expect(field()).toHaveValue('We have deletd it. Deleted.');
  });

  it('cannot be changed when it is from the mailbox, or by somebody who may only look', async () => {
    const { unmount } = await open(5, withReply(5, {}));
    expect(wordsOn()).toBeVisible();
    expect(changing()).toBeNull();
    unmount();
    const pretend = withWords(5);
    pretend.world.of(ZOE).person.mayDo = 'view';
    await open(5, pretend);
    expect(wordsOn()).toHaveTextContent(OLD);
    expect(changing()).toBeNull();
  });

  it('stays after "Cancel", which asks only when something was typed', async () => {
    const { changes } = await open(5, withWords(5));
    await press(CHANGE);
    await press('Cancel');
    expect(inPane().queryByRole('textbox')).toBeNull();
    await press(CHANGE);
    type(NEW);
    await press('Cancel');
    const question = screen.getByRole('dialog', { name: 'Throw your change away?' });
    expect(question).toHaveTextContent('The text that is saved now stays.');
    fireEvent.click(within(question).getByRole('button', { name: 'Throw it away' }));
    await settled();
    expect(wordsOn()).toHaveTextContent(OLD);
    expect(changes()).toEqual([]);
  });

  it('is not sent when nothing was changed', async () => {
    const { changes } = await open(5, withWords(5));
    await press(CHANGE);
    await press(SAVE);
    expect(inPane().queryByRole('textbox')).toBeNull();
    expect(changes()).toEqual([]);
  });

  it.each([
    [' ', 'Paste or type what they wrote first.'],
    ['x'.repeat(100_001), 'This is too long.'],
  ])('is not replaced by one that is empty or too long', async (typed, says) => {
    const { changes } = await open(5, withWords(5));
    await press(CHANGE);
    type(typed);
    await press(SAVE);
    expect(field()).toHaveAccessibleDescription(new RegExp(says));
    expect(field()).toHaveValue(typed);
    expect(changes()).toEqual([]);
  });

  it.each(['no-connection', 'loses-answer'] as const)(
    '[failure-contract] keeps what was typed when the server does not answer: %s',
    async (kind) => {
      const pretend = withWords(5);
      await open(5, pretend);
      await press(CHANGE);
      type(NEW);
      pretend.behave({ kind }, 'pasteReplyText');
      await press(SAVE);
      expect(inPane().getByRole('alert')).toHaveTextContent(
        'Unlisted does not know whether the text is saved',
      );
      expect(field()).toHaveValue(NEW);
      pretend.behave({ kind: 'works' }, 'pasteReplyText');
      await press(SAVE);
      expect(inPane().queryByRole('textbox')).toBeNull();
      expect(wordsOn()).toHaveTextContent(NEW);
    },
  );

  it('[failure-contract] can be put back after an answer that got lost, and not without a word', async () => {
    const pretend = withWords(5);
    await open(5, pretend);
    await press(CHANGE);
    type(NEW);
    pretend.behave({ kind: 'loses-answer' }, 'pasteReplyText');
    await press(SAVE);
    pretend.behave({ kind: 'works' }, 'pasteReplyText');
    type(OLD);
    await press('Cancel');
    const question = screen.getByRole('dialog', { name: 'Throw your change away?' });
    expect(question).toHaveTextContent('The text that is saved now stays.');
    fireEvent.click(within(question).getByRole('button', { name: 'Go back' }));
    await press(SAVE);
    expect(inPane().getByRole('alert')).toHaveTextContent(NEW);
    expect(field()).toHaveValue(OLD);
    await press(SAVE);
    expect(inPane().queryByRole('textbox')).toBeNull();
    expect(wordsOn()).toHaveTextContent(OLD);
  });

  it('[failure-contract] is put back also when the newest one could not be shown', async () => {
    const pretend = withWords(5);
    const { changes } = await open(5, pretend);
    await press(CHANGE);
    type(NEW);
    say(pretend, 5, 'What Ben wrote');
    pretend.behave({ kind: 'no-connection' }, 'reply');
    await press(SAVE);
    type(OLD);
    await press(SAVE);
    expect(changes()).toHaveLength(2);
    expect(field()).toHaveValue(OLD);
  });

  it('is not written over unseen when somebody changed it in between', async () => {
    const pretend = withWords(5);
    await open(5, pretend);
    await press(CHANGE);
    type(NEW);
    say(pretend, 5, 'What Ben wrote');
    await press(SAVE);
    const alert = inPane().getByRole('alert');
    expect(alert).toHaveTextContent('The text is not saved');
    expect(alert).toHaveTextContent('What Ben wrote');
    expect(field()).toHaveValue(NEW);
    expect(wordsOn()).toHaveTextContent('What Ben wrote');
    await press(SAVE);
    expect(inPane().queryByRole('textbox')).toBeNull();
    expect(wordsOn()).toHaveTextContent(NEW);
  });

  it('is not written over while nobody can show what is there now', async () => {
    const pretend = withWords(5);
    await open(5, pretend);
    await press(CHANGE);
    type(NEW);
    say(pretend, 5, 'What Ben wrote');
    pretend.behave({ kind: 'no-connection' }, 'reply');
    for (const _ of [1, 2]) {
      await press(SAVE);
      expect(inPane().getByRole('alert')).toHaveTextContent('cannot show it right now');
      expect(field()).toHaveValue(NEW);
    }
    pretend.behave({ kind: 'works' }, 'reply');
    await press(SAVE);
    expect(inPane().getByRole('alert')).toHaveTextContent('What Ben wrote');
  });

  it('is not written over by somebody who wanted to add the first one', async () => {
    const pretend = withReply(7, {});
    await open(7, pretend);
    await press(ADD);
    type(NEW);
    const other = withWords(7, 'What Ben wrote').world.of(ZOE);
    Object.assign(pretend.world.of(ZOE), { replies: other.replies, requests: other.requests });
    await press(SAVE);
    expect(inPane().getByRole('alert')).toHaveTextContent('What Ben wrote');
    expect(field()).toHaveValue(NEW);
  });
});

describe('[reply-text] two that may be one answer', () => {
  it('says so at each of them', async () => {
    const { unmount } = await open(7, withReply(7, { text: 'kept', mayBeTwice: true }));
    expect(pane()).toHaveTextContent('This may be the same answer as another one here.');
    unmount();
    await open(5, withReply(5, { mayBeTwice: true }));
    expect(inPane().getByRole('region', { name: /What they wrote on/ })).toHaveTextContent(
      'This may be the same answer as another one here.',
    );
  });

  it('still opens its text', async () => {
    await open(7, withReply(7, { text: 'pasted', mayBeTwice: true }));
    expect(inPane().getByText('They say it is done').closest('details')).not.toBeNull();
  });
});
