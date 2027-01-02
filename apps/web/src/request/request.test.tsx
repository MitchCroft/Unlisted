import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NoContentBecause, ReplyAnswer, RequestAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, day, refOf, waitingLetter } from '../server/pretend/world.js';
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
const address = (at: number, person = ZOE) => `/people/${person}/companies/${refOf(at)}`;
/** Changes one request, and the reply to it. */
function changed(at: number, request: Partial<RequestAnswer>, reply?: Partial<ReplyAnswer>) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  const change = (one: ReplyAnswer): ReplyAnswer =>
    one.ref === refOf(at) ? { ...one, ...reply } : one;
  of.replies = of.replies.map(change);
  of.requests = of.requests.map((one) =>
    one.ref !== refOf(at)
      ? one
      : {
          ...one,
          timeline: one.timeline.map((entry) =>
            entry.kind !== 'reply'
              ? entry
              : {
                  ...entry,
                  reply: {
                    ...entry.reply,
                    ...(reply?.kind && { kind: reply.kind }),
                    ...(reply?.text && { text: reply.text }),
                  },
                },
          ),
          ...request,
        },
  );
  return pretend;
}
const everything = () => {
  fireEvent.click(inPane().getByRole('radio', { name: 'Complete' }));
};
/** Those of the timeline, and not the buttons that say what an answer means. */
const items = () =>
  inPane()
    .getAllByRole('listitem')
    .filter((item) => item.closest('.ui-presses') === null);
const events = () => items().map((item) => item.textContent.replace(/\s+/g, ' ').trim());

describe('[dashboard] one request', () => {
  it('says where it stands, and what happens next', async () => {
    await openApp(address(10));
    expect(inPane().getByRole('heading', { name: 'Quiet Example Lists' })).toBeInTheDocument();
    expect(pane()).toHaveTextContent('Sent and waiting');
    expect(pane()).toHaveTextContent('We wait 30 days before a reminder.');
    expect(pane()).toHaveTextContent(
      'In 9 days, on 9 January: a reminder is written for you to check',
    );
  });

  it.each([
    ['mark-sent', 'that they sent this letter themselves'],
    ['set-aside', 'wanted to set this letter aside'],
  ] as const)('says of a letter that still waits why: %s', async (didNotWork, says) => {
    await openApp(address(0), changed(0, { waiting: [waitingLetter(0, { didNotWork })] }));
    expect(pane()).toHaveTextContent(says);
    expect(pane()).toHaveTextContent('So it still waits.');
    expect(inPane().getByRole('link', { name: 'Check it and send' })).toBeInTheDocument();
  });

  it.each([
    [0, 'The first letter is ready', 'Check it and send', `/people/${ZOE}/letters`],
    [4, 'They want more details', 'Check it and send', `/people/${ZOE}/letters`],
  ])('leads from request %s to what there is to do', async (at, title, button, href) => {
    await openApp(address(at));
    expect(inPane().getByRole('heading', { name: title })).toBeInTheDocument();
    expect(inPane().getByRole('link', { name: button })).toHaveAttribute('href', href);
    expect(pane()).not.toHaveTextContent('still being built');
  });

  it('has the steps for a letter that somebody sends from their own mail', async () => {
    await openApp(address(1));
    expect(inPane().getByRole('heading', { name: 'Send this letter yourself' })).toBeVisible();
    expect(inPane().getByRole('link', { name: 'Open in my mail program' })).toBeVisible();
    expect(inPane().getByRole('button', { name: 'I sent it' })).toBeEnabled();
  });

  it('says so where a step is not there yet: a complaint', async () => {
    await openApp(address(6));
    expect(pane()).toHaveTextContent('What you need for it is not listed here yet.');
  });

  it('tells a helper that only the owner sends letters, and shows a watcher no step at all', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    const { unmount } = await openApp(address(0), pretend);
    expect(pane()).toHaveTextContent('Only whoever added Zoe Example can send it.');
    unmount();
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(address(0), pretend);
    expect(inPane().queryByRole('heading', { name: 'The first letter is ready' })).toBeNull();
    expect(pane()).toHaveTextContent('Draft ready');
  });

  it('[isolation-rule-2] says that a request is not there, whoever it belongs to', async () => {
    await openApp(address(0, BEN));
    expect(pane()).toHaveTextContent('This request is not there');
    expect(pane()).not.toHaveTextContent('Example People Search');
  });

  it('shows what went wrong and tries again', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'request');
    await openApp(address(10), pretend);
    expect(inPane().getByRole('alert')).toHaveTextContent('DATABASE-02');
    pretend.behave({ kind: 'works' }, 'request');
    fireEvent.click(inPane().getByRole('button', { name: 'Try again' }));
    await settled();
    expect(pane()).toHaveTextContent('Sent and waiting');
  });
});

describe('[sent-log] a letter that did not go although the removal tool counts it', () => {
  const LETTER = {
    to: 'privacy@new.example.org',
    subject: 'A request that did not go',
    text: 'The words that did not go.',
  };
  const AT = '2026-12-20T10:00:00.000Z';
  const notGone = (more: Partial<RequestAnswer> = {}) =>
    changed(10, {
      notSent: { at: AT, letter: LETTER },
      timeline: [{ kind: 'letter-not-sent', at: AT, to: LETTER.to }],
      ...more,
    });

  it('is named, with its text to copy and to send by hand', async () => {
    await openApp(address(10), notGone());
    expect(pane()).toHaveTextContent('The letter to their new address did not go');
    expect(pane()).toHaveTextContent('Quiet Example Lists wrote again before it went.');
    const link = inPane().getByRole('link', { name: 'Open it in your mail program' });
    expect(link.getAttribute('href')).toContain('mailto:privacy@new.example.org?');
    fireEvent.click(inPane().getByText('Copy the letter'));
    for (const text of Object.values(LETTER)) expect(pane()).toHaveTextContent(text);
    everything();
    expect(events()[0]).toMatch(/The letter to their new address did not go ?To privacy@new/);
    expect(pane()).not.toHaveTextContent('The first letter went');
  });

  it('says so to somebody who may only look, and when its text is not there', async () => {
    const pretend = notGone();
    pretend.world.of(ZOE).person.mayDo = 'view';
    const { unmount } = await openApp(address(10), pretend);
    expect(pane()).toHaveTextContent('The letter to their new address did not go');
    expect(inPane().queryByRole('link', { name: /mail program/ })).toBeNull();
    unmount();
    await openApp(address(10), notGone({ notSent: { at: AT } }));
    expect(pane()).toHaveTextContent('Its text is not there any more.');
  });

  it('is only in the timeline once the company says that it is settled', async () => {
    const status: RequestAnswer['status'] = {
      kind: 'mapped',
      bucket: 'they_say_resolved',
      label: 'They say it is done',
    };
    await openApp(address(10), notGone({ status }));
    expect(inPane().queryByRole('link', { name: /mail program/ })).toBeNull();
    everything();
    expect(events()[0]).toContain('The letter to their new address did not go');
  });

  it('is announced while it waits, and not called a first letter', async () => {
    const letter = waitingLetter(0, { to: LETTER.to, goesAgain: { at: AT } });
    await openApp(address(0), changed(0, { waiting: [letter] }));
    expect(pane()).toHaveTextContent(
      `The request went to them before, and they have a new address since. When letters go, this one goes there: ${LETTER.to}.`,
    );
    expect(pane()).toHaveTextContent('The letter to their new address is ready');
    everything();
    expect(pane()).toHaveTextContent('The letter to their new address is written');
    expect(pane()).not.toHaveTextContent('The first letter is ready');
    expect(pane()).not.toHaveTextContent('The first letter is written');
  });
});

describe('[dashboard] the words of the removal tool', () => {
  it('stand under "Details" and nowhere else', async () => {
    const noted = 'drafted -> sent, broker answered <b>ok</b>';
    const pretend = changed(8, {
      timeline: [
        { kind: 'note', at: day(8), text: noted },
        { kind: 'form', at: day(8), text: 'Please delete it.' },
      ],
      expert: { state: 'bounced', law: 'uk_gdpr', theirRef: 'T-77', bouncedTo: 'old@example.org' },
    });
    await openApp(address(8), pretend);
    everything();
    const [details] = inPane()
      .getAllByRole('group')
      .filter((part) => part.textContent.startsWith('Details'));
    if (details === undefined) throw new Error('No details');
    expect(details).not.toHaveAttribute('open');
    for (const words of [refOf(8), 'bounced', 'uk_gdpr', 'T-77', 'old@example.org', noted]) {
      expect(details).toHaveTextContent(words);
      const all = pane().textContent.split(words).length;
      expect(details.textContent.split(words).length, words).toBe(all);
    }
    expect(details.querySelector('b')).toBeNull();
  });
});

describe('[dashboard] the history of a request', () => {
  it('has every letter as it went, whoever wrote, and today, the oldest first', async () => {
    await openApp(address(5));
    everything();
    expect(events()).toEqual([
      expect.stringMatching(/^5 Dec 2026 The first letter went.*privacy5@example\.org/),
      expect.stringMatching(/^20 Dec 2026 They wrote something that Unlisted cannot place/),
      expect.stringMatching(/^Today Waits for you/),
    ]);
    expect(pane()).toHaveTextContent('Please delete what you hold about me.');
  });

  it('shows the newest first in short, and the rest on a press', async () => {
    await openApp(address(5));
    expect(events()).toHaveLength(1);
    fireEvent.click(inPane().getByRole('button', { name: '1 earlier, since 5 December' }));
    expect(inPane().getByRole('radio', { name: 'Complete' })).toBeChecked();
    expect(events()).toHaveLength(3);
    // The button is gone, and the keys go on at the first of those that were not there.
    const [first] = items();
    expect(first).toHaveFocus();
    expect(first).toHaveTextContent('The first letter went');
  });

  it('leaves the focus where it is when somebody chooses how much to see', async () => {
    await openApp(address(5));
    fireEvent.click(inPane().getByRole('button', { name: /1 earlier/ }));
    const short = inPane().getByRole('radio', { name: 'Compact' });
    fireEvent.click(short);
    const complete = inPane().getByRole('radio', { name: 'Complete' });
    complete.focus();
    fireEvent.click(complete);
    expect(events()).toHaveLength(3);
    expect(complete).toHaveFocus();
  });

  it('has the words of a reply only once, above, where somebody has to act on them', async () => {
    const content = {
      sender: 'privacy@example.org',
      subject: 'About you',
      text: 'A made-up answer.',
      isCut: false,
      hasAttachments: false,
    };
    await openApp(address(5), changed(5, {}, { content }));
    everything();
    const reply = items()[1];
    if (reply === undefined) throw new Error('No reply');
    expect(reply).toHaveTextContent('Their words stand above.');
    expect(reply.querySelector('details')).toBeNull();
    expect(pane().textContent.split('A made-up answer.')).toHaveLength(2);
  });

  it('says what comes next, and leaves long pauses in sight', async () => {
    const pretend = changed(10, { sentAt: '2026-09-01T10:00:00.000Z' });
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one) =>
      one.ref === refOf(10)
        ? {
            ...one,
            timeline: [
              ...one.timeline.map((entry) => ({ ...entry, at: '2026-09-01T10:00:00.000Z' })),
              { kind: 'form', at: day(1), text: 'Please delete it.' },
            ],
          }
        : one,
    );
    await openApp(address(10), pretend);
    everything();
    expect(events().join('|')).toMatch(
      /1 Sep 2026 The first letter.*\|3 months later\|1 Dec 2026 Their form was filled in.*\|Today 30 days since then\|9 Jan 2027 In 9 days\./,
    );
  });

  it('shows a letter that waits, and says that some cannot be read', async () => {
    await openApp(
      address(6),
      changed(6, {
        waiting: [waitingLetter(6, { kind: 'final-notice', text: 'A made-up notice' })],
        damagedLetters: 2,
      }),
    );
    expect(pane()).toHaveTextContent('A final notice is written');
    expect(pane()).toHaveTextContent('A made-up notice');
    expect(pane()).toHaveTextContent('2 letters are there and cannot be read');
  });

  it('says that a reply is there and cannot be read', async () => {
    const pretend = changed(10, { toDo: 'reply-damaged', damagedReplies: 1 });
    await openApp(address(10), pretend);
    expect(pane()).toHaveTextContent('1 reply is there and cannot be read');
    expect(pane()).toHaveTextContent('It may still be in the mailbox.');
  });

  it('says so too where something else is to do', async () => {
    const more = {
      waiting: [waitingLetter(6, { kind: 'final-notice', text: 'A made-up notice' })],
      damagedReplies: 1,
    };
    await openApp(address(6), changed(6, more));
    expect(pane()).toHaveTextContent('A final notice is written');
    expect(pane()).toHaveTextContent('1 reply is there and cannot be read');
  });

  it.each([
    ['done', 'They say it is done'],
    ['no_record', 'They say they hold nothing'],
    ['wants_id', 'They ask for an identity document'],
    ['wants_details', 'They ask for more details'],
    ['use_form', 'They want their form to be used'],
    ['refused', 'They refuse'],
    ['suppressed', 'They say it is an opt-out only'],
    ['received', 'They say that they have the letter'],
    ['a_new_word', 'They wrote something that Unlisted cannot place'],
  ])('says in plain words what a reply means: %s', async (kind, says) => {
    await openApp(address(7), changed(7, {}, { kind }));
    expect(events().join()).toContain(says);
    expect(events().join()).not.toContain('_');
  });
});

describe('[untrusted-content] what a company wrote', () => {
  const NASTY =
    'See http://example.org/made-up <a href="http://example.org">here</a>\n\n<script>x()</script>';
  const content = {
    sender: '<img src=x> <privacy@example.org>',
    subject: '<i>About</i>',
    text: NASTY,
    isCut: true,
    hasAttachments: true,
  };

  it('is plain text, and no link in it can be pressed', async () => {
    await openApp(address(5), changed(5, {}, { content }));
    expect(inPane().getByRole('heading', { name: 'What they wrote on 20 December' })).toBeVisible();
    expect(pane()).toHaveTextContent(
      'See http://example.org/made-up <a href="http://example.org">here</a>',
    );
    expect(pane().querySelector('script, img, i, a[href*="example.org"]')).toBeNull();
    expect(pane()).toHaveTextContent('Only the start of the text is here.');
    expect(pane()).toHaveTextContent('There was an attachment. It is only in the mailbox.');
  });

  it('is loaded only when somebody opens it', async () => {
    const { asked } = await openApp(address(7), changed(7, {}, { text: 'kept', content }));
    const reads = () => asked.filter(({ url }) => url.includes('/replies/')).length;
    const reply = inPane().getByText('They say it is done').closest('details');
    if (reply === null) throw new Error('No reply');
    expect(reads()).toBe(0);
    reply.open = true;
    fireEvent(reply, new Event('toggle'));
    await settled();
    expect(reads()).toBe(1);
    expect(reply).toHaveTextContent('<script>x()</script>');
  });

  it('says so when nothing but its text names the request', async () => {
    const says = 'Only the text of this mail names the request';
    await openApp(address(5), changed(5, {}, { text: 'kept', content, namedOnlyInText: true }));
    expect(pane()).toHaveTextContent(says);
    expect(pane()).toHaveTextContent(content.sender);
    cleanup();
    await openApp(address(5), changed(5, {}, { text: 'kept', content }));
    expect(pane()).not.toHaveTextContent(says);
  });

  it.each<[NoContentBecause | 'not-for-you', RegExp]>([
    ['not-fetched', /A reply is there.*not in Unlisted.*mailbox/],
    ['switched-off', /A reply is there.*text was not kept, as was chosen/],
    ['too-old', /A reply is there.*taken out/],
    // Such as one that a later version keeps from helpers.
    ['not-for-you', /A reply is there\. Its text is not shown here\./],
  ])('says that a reply is there where its text is not: %s', async (text, says) => {
    const { asked } = await openApp(
      address(7),
      changed(7, {}, { text: text as NoContentBecause, content: undefined }),
    );
    expect(pane()).toHaveTextContent(says);
    expect(asked.some(({ url }) => url.includes('/replies/'))).toBe(false);
  });
});

describe('[accessibility] a request on a phone', () => {
  it('is a page of its own with a way back', async () => {
    setNarrow(true);
    await openApp(address(5));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Test Address Book');
    expect(inPane().getByRole('link', { name: 'Back to Companies' })).toBeInTheDocument();
  });
});

describe('[untrusted-text] what a company wrote', () => {
  it('shows where its links lead, opens none, and says what nobody has checked', async () => {
    await openApp(address(5));
    expect(pane()).toHaveTextContent('See http://example.org/made-up for more.');
    expect(pane()).toHaveTextContent('Links in it lead to: example.org.');
    expect(pane()).toHaveTextContent('Nobody has checked who wrote this.');
    expect(pane()).toHaveTextContent('It can look different in the mailbox.');
    expect(pane()).toHaveTextContent('There was an attachment. It is only in the mailbox.');
    for (const link of inPane().queryAllByRole('link')) {
      expect(link.getAttribute('href')).toMatch(/^\//);
    }
  });

  it('says so where nobody can tell where a link leads', async () => {
    const content = { sender: 'a', subject: 'b', isCut: false, hasAttachments: false };
    const text = 'Go to https://bank.example.org,evil.example.net/login now.';
    await openApp(address(5), changed(5, {}, { content: { ...content, text } }));
    expect(pane()).not.toHaveTextContent('lead to');
    expect(pane()).toHaveTextContent('Unlisted cannot tell for certain where it leads.');
  });

  it('says nothing of links where there are none', async () => {
    const content = {
      sender: 'a',
      subject: 'b',
      text: 'Hello',
      isCut: false,
      hasAttachments: false,
    };
    await openApp(address(5), changed(5, {}, { content }));
    expect(pane()).not.toHaveTextContent('lead to');
    expect(pane()).not.toHaveTextContent('attachment');
  });

  it('[isolation-rule-2] tells a helper that only the owner gets the text, and asks nothing of them', async () => {
    const pretend = changed(5, {}, { text: 'for-owner-only', content: undefined });
    pretend.world.of(ZOE).person.mayDo = 'manage';
    const { asked } = await openApp(address(5), pretend);
    expect(pane()).toHaveTextContent('Only whoever added this person can read what it says.');
    expect(inPane().queryByRole('heading', { name: 'Read what they wrote' })).toBeNull();
    expect(pane()).toHaveTextContent('Somebody else has to read what they wrote');
    expect(pane()).toHaveTextContent('Whoever added Zoe Example has to read it');
    expect(inPane().queryByRole('button', { name: /Mark as read|I have looked/ })).toBeNull();
    expect(asked.some(({ url }) => url.includes('/replies/'))).toBe(false);
  });
});

describe('[reply-read] saying that somebody has read it', () => {
  it('takes a reply off the things to do, and keeps its text', async () => {
    const { changes } = await openApp(address(5));
    expect(inPane().getByRole('heading', { name: 'What do they mean?' })).toBeVisible();
    expect(pane()).not.toHaveTextContent('still being built');
    const mark = inPane().getByRole('button', { name: 'Mark as read' });
    // As a browser does. It goes away, and the keys stay in this part.
    mark.focus();
    fireEvent.click(mark);
    await settled();
    expect(changes()).toEqual([
      expect.objectContaining({ method: 'POST', url: `/api/people/${ZOE}/replies/reply-1/read` }),
    ]);
    expect(inPane().queryByRole('button', { name: 'Mark as read' })).toBeNull();
    expect(pane()).toHaveTextContent('Sent and waiting');
    expect(pane()).toHaveTextContent('They wrote something that Unlisted cannot place');
    expect(screen.getByText('Marked as read').closest('[role="status"]')).not.toBeNull();
    expect(pane()).toContainElement(document.activeElement as HTMLElement);
  });

  it('offers it only beside a text that is there', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'reply');
    await openApp(address(5), pretend);
    expect(inPane().queryByRole('button', { name: 'Mark as read' })).toBeNull();
    expect(inPane().getByRole('button', { name: /I have looked at it/ })).toBeVisible();
    // It never comes.
    Object.assign(pretend, { wait: () => new Promise(() => undefined) });
    pretend.behave({ kind: 'slow', ms: 1 }, 'reply');
    fireEvent.click(inPane().getByRole('button', { name: 'Try again' }));
    await settled();
    expect(inPane().queryByRole('button', { name: /Mark as read|I have looked/ })).toBeNull();
  });

  it('[failure-contract] sees that it is marked when only the answer got lost', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'loses-answer' }, 'markReplyRead');
    await openApp(address(5), pretend);
    fireEvent.click(inPane().getByRole('button', { name: 'Mark as read' }));
    await settled();
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(pane()).toHaveTextContent('Sent and waiting');
  });

  it('[failure-contract] says that it is not known when nothing shows it', async () => {
    const pretend = new PretendServer();
    await openApp(address(5), pretend);
    pretend.behave({ kind: 'loses-answer' }, 'markReplyRead');
    pretend.behave({ kind: 'no-connection' }, 'request');
    fireEvent.click(inPane().getByRole('button', { name: 'Mark as read' }));
    await settled();
    expect(pane()).toHaveTextContent('does not know whether it is marked as read');
    expect(pane()).not.toHaveTextContent('It is not marked as read');
  });

  it('asks to look in the mailbox where the text is missing', async () => {
    await openApp(address(5), changed(5, {}, { text: 'not-fetched', content: undefined }));
    expect(pane()).toHaveTextContent('Its text is not in Unlisted.');
    // Nobody tried, if the person reads the replies themselves.
    expect(pane()).not.toHaveTextContent('could not be read');
    fireEvent.click(inPane().getByRole('button', { name: 'I have looked at it in my mailbox' }));
    await settled();
    expect(pane()).toHaveTextContent('Sent and waiting');
  });

  it('shows the one that waits above, also when a later one needs nobody', async () => {
    const pretend = changed(5, {});
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one) => {
      const reply = one.timeline.find((entry) => entry.kind === 'reply');
      if (one.ref !== refOf(5) || reply === undefined) return one;
      const later = { ...reply.reply, id: 'later', kind: 'received', waitsToBeRead: false };
      return { ...one, timeline: [...one.timeline, { ...reply, at: day(22), reply: later }] };
    });
    await openApp(address(5), pretend);
    expect(inPane().getByRole('heading', { name: 'What they wrote on 20 December' })).toBeVisible();
    expect(pane()).toHaveTextContent('We have looked at your request.');
  });

  it('explains a link that they want opened', async () => {
    await openApp(address(5), changed(5, {}, { kind: 'click_link' }));
    expect(inPane().getByRole('heading', { name: 'They want a link opened' })).toBeVisible();
    expect(pane()).toHaveTextContent('Unlisted opens no link.');
  });

  it('shows what went wrong, and lets somebody try again', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'markReplyRead');
    await openApp(address(5), pretend);
    fireEvent.click(inPane().getByRole('button', { name: 'Mark as read' }));
    await settled();
    expect(inPane().getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(inPane().getByRole('button', { name: 'Mark as read' })).toBeEnabled();
  });

  const damaged = (damagedToRead: readonly string[], damagedReplies = damagedToRead.length) =>
    changed(10, { toDo: 'reply-damaged', damagedReplies, damagedToRead });

  it('[failure-contract] does so for damaged ones, although they cannot be given back', async () => {
    const { changes } = await openApp(address(10), damaged(['broken-1', 'broken-2']));
    fireEvent.click(inPane().getByRole('button', { name: 'I have looked at them in my mailbox' }));
    await settled();
    expect(changes().map(({ url }) => url)).toEqual(
      ['broken-1', 'broken-2'].map((id) => `/api/people/${ZOE}/replies/${id}/read`),
    );
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(inPane().queryByRole('button', { name: /I have looked/ })).toBeNull();
    expect(pane()).toHaveTextContent('2 replies are there and cannot be read');
  });

  it('has no button for a damaged one that nobody can name, or for somebody who may only look', async () => {
    const { unmount } = await openApp(address(10), damaged([], 1));
    expect(pane()).toHaveTextContent('1 reply is there and cannot be read');
    expect(inPane().queryByRole('button', { name: /I have looked/ })).toBeNull();
    unmount();
    const pretend = damaged(['broken-1']);
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(address(10), pretend);
    expect(inPane().queryByRole('button', { name: /I have looked/ })).toBeNull();
  });
});

describe('[action-cards] what each answer means for the person', () => {
  const like = (state: string): Partial<RequestAnswer> => ({
    expert: { state, law: undefined, theirRef: undefined, bouncedTo: undefined },
  });

  it('says that nobody has to send an identity document', async () => {
    await openApp(address(3));
    expect(
      inPane().getByRole('heading', { name: 'They ask for an identity document' }),
    ).toBeVisible();
    expect(pane()).toHaveTextContent('You do not have to send one.');
    expect(pane()).not.toHaveTextContent('still being built');
  });

  it('says so too where an answer to that is written', async () => {
    const waiting = [waitingLetter(0, { kind: 'answer', followUp: 'answer-wants_id' })];
    await openApp(address(0), changed(0, { waiting }));
    expect(
      inPane().getByRole('heading', { name: 'They ask for an identity document' }),
    ).toBeVisible();
    expect(pane()).toHaveTextContent('An answer that says no is written.');
    expect(inPane().getByRole('link', { name: 'Check it and send' })).toBeVisible();
  });

  it('still says that an answer about that can come twice', async () => {
    const wentAlready = { at: day(3) };
    const waiting = [
      waitingLetter(0, { kind: 'answer', followUp: 'answer-wants_id', wentAlready }),
    ];
    await openApp(address(0), changed(0, { waiting }));
    expect(pane()).toHaveTextContent('An answer that says no is written.');
    expect(pane()).toHaveTextContent('If it goes again, they can get it twice.');
  });

  it('never says by itself that something is gone', async () => {
    await openApp(address(7), changed(7, like('done')));
    expect(inPane().getByRole('heading', { name: 'They say it is settled' })).toBeVisible();
    expect(pane()).toHaveTextContent('Unlisted cannot look into their records.');
  });

  it('says what can be done where they say that they hold nothing', async () => {
    await openApp(address(12), changed(12, like('no_record')));
    expect(inPane().getByRole('heading', { name: 'They say they hold nothing' })).toBeVisible();
    expect(pane()).toHaveTextContent('Unlisted cannot check that.');
  });

  it('says where a letter did not arrive, to somebody who may only look too', async () => {
    const pretend = changed(8, like('bounced'));
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(address(8), pretend);
    expect(inPane().getByRole('heading', { name: 'The letter did not arrive' })).toBeVisible();
    expect(pane()).toHaveTextContent('If you know an address');
  });

  it('shows no such card while something else is to do', async () => {
    await openApp(address(0), changed(0, like('done')));
    expect(inPane().queryByRole('heading', { name: 'They say it is settled' })).toBeNull();
  });

  it('leaves an answer that nobody gave yet to the mailbox', async () => {
    await openApp(address(5), changed(5, { toDo: 'answer-missing' }));
    expect(inPane().getByRole('heading', { name: 'They asked for something' })).toBeVisible();
    expect(pane()).toHaveTextContent('answer them from your mailbox');
  });
});
