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
