import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  NoLongerHandled,
  ReplyAnswer,
  RequestAnswer,
  WaitingLetterAnswer,
} from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { withSaid } from '../server/pretend/meaning-answers.js';
import { NOW, ZOE, day, mapped, refOf, waitingLetter } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** "Test Address Book" wrote something that Unlisted cannot place. All of it is made up. */
const COMPANY = 5;
const PAGE = `/people/${ZOE}/companies/${refOf(COMPANY)}`;
const MEANING = `/api/people/${ZOE}/replies/reply-1/meaning`;
const pane = () => screen.getByRole('region', { name: 'The company you chose' });
const inPane = () => within(pane());
const title = () => inPane().queryByRole('heading', { name: 'What do they mean?' });
const button = (name: string | RegExp) => inPane().getByRole('button', { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await settled();
};
/** What a screen reader says after the name of a button. */
const does = (name: string | RegExp): string => {
  const id = button(name).getAttribute('aria-describedby');
  return (id === null ? undefined : document.getElementById(id)?.textContent) ?? 'says nothing';
};
const DELETED = 'They say it is deleted';
const NOTHING = 'They say they have nothing about me';
const DETAILS = 'They want an ID or more details';
const REFUSED = 'They refuse';
const NOT_SURE = 'I am not sure';
const WORDS = [DELETED, NOTHING, DETAILS, REFUSED] as const;

const reminder = (more: Partial<WaitingLetterAnswer> = {}) =>
  waitingLetter(COMPANY, { kind: 'reminder', followUp: 'reminder', ...more });
interface Changed {
  readonly request?: Partial<RequestAnswer>;
  readonly reply?: Partial<ReplyAnswer>;
  /** Letters to this company that wait. */
  readonly waiting?: readonly WaitingLetterAnswer[];
}
/** The request with other facts, in the list, in the history and among the letters. */
function server({ request = {}, reply = {}, waiting = [] }: Changed = {}): PretendServer {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  const { content: _, answerToSendByHand: __, ...line } = reply;
  of.letters = [...of.letters, ...waiting];
  of.replies = of.replies.map((one) => (one.id === 'reply-1' ? { ...one, ...reply } : one));
  of.requests = of.requests.map((one) =>
    one.ref !== refOf(COMPANY)
      ? one
      : {
          ...one,
          waiting,
          timeline: one.timeline.map((entry) =>
            entry.kind === 'reply' ? { ...entry, reply: { ...entry.reply, ...line } } : entry,
          ),
          ...request,
        },
  );
  return pretend;
}
const READ = { isRead: true, waitsToBeRead: false } as const;
/** Somebody read the answer before, and said nothing of it. */
const readBefore = (more: Changed = {}) =>
  server({
    ...more,
    reply: { ...READ, ...more.reply },
    request: {
      ...{ toDo: undefined, status: mapped('waiting_on_broker', 'Sent and waiting') },
      ...more.request,
    },
  });
/** A reminder waits, although they wrote. */
const withReminder = () => server({ waiting: [reminder({ answeredUnclearly: { at: day(20) } })] });
const openInTimeline = async () => {
  const [line] = inPane().getAllByText('They wrote something that Unlisted cannot place');
  const details = line?.closest('details');
  if (details === null || details === undefined) throw new Error('Nothing to open');
  details.open = true;
  fireEvent(details, new Event('toggle'));
  await settled();
};

/** Somebody else says it while the page is open. */
const annaSays = (pretend: PretendServer, meaning: 'refused' | 'deleted' = 'refused') => {
  const of = pretend.world.of(ZOE);
  const said = { meaning, by: { is: 'somebody', name: 'Anna' }, at: NOW } as const;
  of.replies = of.replies.map((one) => (one.id === 'reply-1' ? { ...one, ...READ, said } : one));
  of.requests = of.requests.map((one) =>
    one.ref === refOf(COMPANY) ? withSaid(one, 'reply-1', said) : one,
  );
};
const ANNA = 'Anna said on 31 December: they refuse';

describe('[reply-classes] what an unclear answer means', () => {
  it('is asked beside the words, with one button for each, and nothing is suggested', async () => {
    await openApp(PAGE);
    expect(title()).toBeVisible();
    expect(pane()).toHaveTextContent('We have looked at your request.');
    expect(pane()).toHaveTextContent('It counts for this answer only');
    for (const name of WORDS) expect(button(name)).toBeEnabled();
    expect(pane().querySelector('.ui-button-main')).toBeNull();
    // There is nothing to take back yet.
    expect(inPane().queryByRole('button', { name: NOT_SURE })).toBeNull();
    expect(button('Mark as read')).toBeVisible();
  });

  it('says beside each button what it does, before anybody presses', async () => {
    await openApp(PAGE);
    expect(does(DELETED)).toBe(
      'No reminder and no other letter goes to them, unless they write again.',
    );
    expect(does(NOTHING)).toBe(
      'No reminder and no other letter goes to them, unless they write again.',
    );
    expect(does(DETAILS)).toBe(
      'Unlisted writes one answer that declines. It waits for your check before it goes. The reminder comes as usual.',
    );
    expect(does(REFUSED)).toBe(
      'No reminder and no other letter goes to them, unless they write again. You can complain, if you like.',
    );
    expect(does('Mark as read')).toBe(
      'For anything else, such as a receipt. The request stays open. If they want something, answer them from your mailbox. The reminder comes as usual.',
    );
  });

  it.each([
    [DELETED, 'deleted', 'You said on 31 December: they say it is deleted'],
    [NOTHING, 'nothing', 'You said on 31 December: they say they have nothing'],
    [REFUSED, 'refused', 'You said on 31 December: they refuse'],
  ])('is said with one press: %s', async (name, meaning, says) => {
    const { changes } = await openApp(PAGE);
    button(name).focus();
    await press(name);
    expect(changes()).toEqual([
      {
        method: 'POST',
        url: MEANING,
        body: { meaning, seen: expect.any(String) as string },
      },
    ]);
    expect(title()).toBeNull();
    expect(inPane().getByRole('heading', { name: says })).toBeVisible();
    expect(pane()).toHaveTextContent('Unlisted cannot check it');
    expect(pane()).toHaveTextContent(
      'No reminder and no other letter goes to them, unless they write again.',
    );
    // The answer stays in sight, and is what it was.
    expect(pane()).toHaveTextContent('We have looked at your request.');
    expect(pane()).toHaveTextContent('They wrote something that Unlisted cannot place');
    expect(inPane().queryByRole('button', { name: 'Mark as read' })).toBeNull();
    expect(pane()).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByText('Your word is noted').closest('[role="status"]')).not.toBeNull();
    expect(inPane().queryByRole('alert')).toBeNull();
  });

  it('has an answer written that declines, which waits for a check', async () => {
    const { pretend } = await openApp(PAGE);
    await press(DETAILS);
    expect(pretend.world.of(ZOE).letters.at(-1)).toMatchObject({
      ref: refOf(COMPANY),
      followUp: 'answer-form_details',
    });
    expect(
      inPane().getByRole('heading', {
        name: 'You said on 31 December: they want an ID or more details',
      }),
    ).toBeVisible();
    expect(pane()).toHaveTextContent('An answer that declines is written. It waits for your check');
    expect(inPane().getByRole('link', { name: 'Check it and send' })).toBeVisible();
  });

  it('can be changed, with what that does now', async () => {
    const { changes } = await openApp(PAGE);
    await press(DELETED);
    expect(inPane().queryByRole('button', { name: REFUSED })).toBeNull();
    await press('Change that');
    // What counts already is no choice.
    expect(inPane().queryByRole('button', { name: DELETED })).toBeNull();
    expect(does(NOT_SURE)).toBe(
      'What you said is taken back. The next reminder that is due comes again, and waits for your check before it goes.',
    );
    await press(NOT_SURE);
    expect(changes().map(({ body }) => (body as { meaning: string }).meaning)).toEqual([
      'deleted',
      'not-sure',
    ]);
    // The answer stays here, so that the next press is one step away.
    expect(title()).toBeVisible();
    expect(button(DELETED)).toBeVisible();
    expect(inPane().queryByRole('button', { name: NOT_SURE })).toBeNull();
    expect(pane()).toHaveTextContent('Sent and waiting');
  });

  it('leaves it as it is after "Leave it as it is"', async () => {
    const { changes } = await openApp(PAGE);
    await press(REFUSED);
    await press('Change that');
    await press('Leave it as it is');
    expect(inPane().queryByRole('button', { name: NOT_SURE })).toBeNull();
    expect(button('Change that')).toBeVisible();
    expect(changes()).toHaveLength(1);
  });

  it('can still be said about an answer that somebody has read, in the timeline', async () => {
    await openApp(PAGE, readBefore());
    expect(title()).toBeNull();
    await openInTimeline();
    expect(title()).toBeVisible();
    expect(inPane().queryByRole('button', { name: 'Mark as read' })).toBeNull();
    await press(DELETED);
    // It goes above, with the words.
    expect(inPane().getByRole('heading', { name: 'What they wrote on 20 December' })).toBeVisible();
    expect(
      inPane().getByRole('heading', { name: 'You said on 31 December: they say it is deleted' }),
    ).toBeVisible();
  });

  it('shows what somebody else said since the page was loaded, and asks nobody over it', async () => {
    const { changes, pretend } = await openApp(PAGE, readBefore());
    annaSays(pretend);
    await openInTimeline();
    expect(title()).toBeNull();
    expect(inPane().getByRole('heading', { name: ANNA })).toBeVisible();
    await press('Change that');
    expect(does(NOT_SURE)).toContain('What Anna said is taken back.');
    expect(changes()).toEqual([]);
  });

  it('has no button in the timeline until it knows how the request stands now', async () => {
    const { pretend } = await openApp(PAGE, readBefore());
    annaSays(pretend);
    pretend.behave({ kind: 'no-connection' }, 'request');
    await openInTimeline();
    expect(pane()).toHaveTextContent('Unlisted is looking whether somebody has said what it means');
    for (const name of WORDS) expect(inPane().queryByRole('button', { name })).toBeNull();
  });

  it('has none either when nobody said anything, because what comes of reminders can be another thing', async () => {
    const { pretend } = await openApp(PAGE, readBefore());
    pretend.behave({ kind: 'no-connection' }, 'request');
    await openInTimeline();
    expect(pane()).toHaveTextContent('Unlisted is looking whether somebody has said what it means');
    for (const name of WORDS) expect(inPane().queryByRole('button', { name })).toBeNull();
  });

  it('says of reminders in the timeline what is so now', async () => {
    const { pretend } = await openApp(PAGE, readBefore());
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one) =>
      one.ref === refOf(COMPANY) ? { ...one, remindedAt: day(25) } : one,
    );
    await openInTimeline();
    expect(does(DETAILS)).toContain('No other reminder comes, because there was one.');
  });

  it('has no button while the answer and the request do not say the same, and looks again', async () => {
    const { pretend } = await openApp(PAGE, readBefore());
    const old = pretend.world.of(ZOE).requests.find(({ ref }) => ref === refOf(COMPANY));
    annaSays(pretend);
    // An answer from before.
    pretend.behave({ kind: 'answers', status: 200, body: old }, 'request');
    await openInTimeline();
    expect(pane()).toHaveTextContent('Unlisted is looking whether somebody has said what it means');
    for (const name of WORDS) expect(inPane().queryByRole('button', { name })).toBeNull();
    pretend.behave({ kind: 'works' }, 'request');
    await waitFor(
      () => {
        expect(inPane().getByRole('heading', { name: ANNA })).toBeVisible();
        expect(button('Change that')).toBeVisible();
      },
      { timeout: 4000 },
    );
  });

  it('shows the answer that came of it, also when it was said in the timeline and took a while', async () => {
    const pretend = readBefore();
    const of = pretend.world.of(ZOE);
    of.takesLong = true;
    await openApp(PAGE, pretend);
    await openInTimeline();
    await press(DETAILS);
    expect(pane()).toHaveTextContent('It is noted. Unlisted is seeing to the letter.');
    expect(inPane().queryByRole('button', { name: 'Have it written' })).toBeNull();
    of.finishWork?.();
    await waitFor(
      () => {
        expect(pane()).toHaveTextContent('An answer that declines is written. It waits');
      },
      { timeout: 4000 },
    );
    expect(pane()).not.toHaveTextContent('Unlisted is seeing to the letter');
    expect(inPane().queryByRole('button', { name: 'Have it written' })).toBeNull();
  });

  it('stands above too while a reminder waits that speaks of no answer', async () => {
    const waiting = [reminder({ answeredUnclearly: { at: day(20) } })];
    await openApp(PAGE, readBefore({ waiting, request: { toDo: 'check-letter' } }));
    expect(inPane().getByRole('heading', { name: 'What they wrote on 20 December' })).toBeVisible();
    expect(does(DELETED)).toContain('The reminder that waits is taken out');
    expect(inPane().getByRole('link', { name: 'Check it and send' })).toBeVisible();
  });

  it('is for the owner also where the text is only in the mailbox', async () => {
    await openApp(PAGE, readBefore({ reply: { text: 'not-fetched', content: undefined } }));
    await openInTimeline();
    expect(pane()).toHaveTextContent('Its text is not in Unlisted.');
    // They may have written twice, and this is about one of these mails.
    expect(pane()).toHaveTextContent(
      'Look for their answer of 20 December in your mailbox, and press what fits that one.',
    );
    await press(NOTHING);
    expect(
      inPane().getByRole('heading', {
        name: 'You said on 31 December: they say they have nothing',
      }),
    ).toBeVisible();
  });

  it.each(['done', 'refused', 'click_link', 'received', 'use_form'])(
    'is not asked about one that Unlisted can place, or that only wants a link opened: %s',
    async (kind) => {
      await openApp(PAGE, server({ reply: { kind } }));
      for (const name of WORDS) {
        expect(inPane().queryByRole('button', { name })).toBeNull();
      }
    },
  );

  it('is in the timeline with who said it and when, also once it does not count any more', async () => {
    const said = { meaning: 'deleted', by: { is: 'somebody', name: 'Anna' }, at: day(22) } as const;
    await openApp(PAGE, readBefore({ reply: { said } }));
    expect(pane()).toHaveTextContent('Anna said on 22 December: they say it is deleted');
  });

  it('says "Somebody" where nobody tells who it was, and offers nothing to who only looks', async () => {
    const said = { meaning: 'refused', by: { is: 'somebody' }, at: undefined } as const;
    const pretend = readBefore({
      reply: { said },
      request: { said: { ...said, replyId: 'reply-1' }, reminderKeptBack: 'said' },
    });
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(PAGE, pretend);
    expect(pane()).toHaveTextContent('Somebody said: they refuse');
    expect(inPane().queryByRole('button', { name: 'Change that' })).toBeNull();
    await openInTimeline();
    expect(title()).toBeNull();
  });

  it('tells experts why the removal tool still waits for them', async () => {
    await openApp(PAGE);
    const why = 'The removal tool does not know what somebody here said that an answer means';
    expect(pane()).not.toHaveTextContent(why);
    await press(DELETED);
    expect(pane()).toHaveTextContent(why);
  });

  it('leads to a complaint in the name of whoever said that they refuse', async () => {
    await openApp(PAGE);
    await press(REFUSED);
    expect(pane()).toHaveTextContent('You said that they refuse.');
    expect(pane()).not.toHaveTextContent('They had their time');
  });

  it('speaks of the other person by name', async () => {
    const pretend = server();
    pretend.world.of(ZOE).person.givenFor = 'guardian';
    await openApp(PAGE, pretend);
    expect(button('They say they have nothing about Zoe Example')).toBeVisible();
  });
});

describe('[reply-classes] what comes of reminders', () => {
  const details = (text: string) => `${DETAILS}: ${text}`;
  it.each<[string, Partial<RequestAnswer>, RegExp]>([
    ['went already', { remindedAt: day(25) }, /No other reminder comes, because there was one\.$/],
    [
      'was set aside',
      { reminderKeptBack: 'left-out' },
      /No reminder goes, because it was set aside/,
    ],
  ])('is said where one %s', async (_, request, says) => {
    await openApp(PAGE, server({ request }));
    expect(details(does(DETAILS))).toMatch(says);
  });

  it('is said of the next one too while an earlier answer keeps them back', async () => {
    await openApp(PAGE, server({ request: { reminderKeptBack: 'said' } }));
    expect(does('Mark as read')).toContain(
      'No reminder goes, because of what was said about an earlier answer.',
    );
    expect(does(DETAILS)).toContain('The next reminder that is due comes again');
  });
});

describe('[review-approve] letters that wait while somebody says what an answer means', () => {
  it('are named before the press, and are gone after it', async () => {
    const { pretend } = await openApp(PAGE, withReminder());
    // A reminder that says "you have not answered" is what this is for.
    expect(title()).toBeVisible();
    expect(does(DELETED)).toBe(
      'The reminder that waits is taken out, and does not come back by itself. No reminder and no other letter goes to them, unless they write again.',
    );
    expect(does(DETAILS)).toContain(
      'The reminder that waits is taken out for it. Another one can come later, and waits for your check too.',
    );
    expect(does('Mark as read')).toContain(
      'The reminder that waits stays here, and goes only after your check.',
    );
    await press(DELETED);
    expect(pretend.world.of(ZOE).letters.some(({ ref }) => ref === refOf(COMPANY))).toBe(false);
    expect(pane()).not.toHaveTextContent('A reminder is written');
    expect(
      inPane().getByRole('heading', { name: 'You said on 31 December: they say it is deleted' }),
    ).toBeVisible();
  });

  it('are named each, also when there are several', async () => {
    const waiting = [
      waitingLetter(COMPANY, { kind: 'answer', followUp: 'answer-refused' }),
      waitingLetter(COMPANY, { kind: 'final-notice', followUp: 'final-notice', fingerprint: 'x' }),
    ];
    await openApp(PAGE, server({ waiting }));
    expect(does(REFUSED)).toBe(
      'The answer and the final notice that wait are taken out, and do not come back by themselves. No reminder and no other letter goes to them, unless they write again. You can complain, if you like.',
    );
    expect(does(DETAILS)).toContain(
      'The answer and the final notice that wait have to go or be set aside',
    );
  });

  it('are taken out with "not sure" only when the choice brought them', async () => {
    const { pretend } = await openApp(PAGE);
    await press(DETAILS);
    await press('Change that');
    expect(does(NOT_SURE)).toBe(
      'The answer that declines is taken out, and does not come back by itself. What you said is taken back. The reminder comes as usual.',
    );
    await press(NOT_SURE);
    expect(pretend.world.of(ZOE).letters.some(({ ref }) => ref === refOf(COMPANY))).toBe(false);
  });

  it('are for the owner to decide about, so a helper reads who can say it', async () => {
    const pretend = withReminder();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    await openApp(PAGE, pretend);
    for (const name of WORDS) {
      expect(inPane().queryByRole('button', { name })).toBeNull();
    }
    expect(pane()).toHaveTextContent(
      'The reminder to this company waits. While it does, only whoever added Zoe Example can say what this answer means.',
    );
    expect(does('Mark as read')).toBe(
      'For anything else, such as a receipt. The request stays open. If they want something, answer them from the mailbox. The reminder that waits stays here, and goes only after the check of whoever added Zoe Example.',
    );
  });

  it('do not keep a helper from it when there are none', async () => {
    const pretend = server();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    await openApp(PAGE, pretend);
    expect(does(/^They want an ID/)).toContain('It waits for the check of whoever added Zoe');
    await press(DELETED);
    expect(pane()).toHaveTextContent('You said on 31 December: they say it is deleted');
  });

  it.each<[string, Changed, RegExp]>([
    ['went-before', {}, /went to them already, or counts as sent.*only noted/],
    ['not-by-mail', { request: { via: 'form' } }, /did not go by mail.*only noted/],
    [
      'no-address',
      {
        request: {
          expert: {
            ...{ state: 'sent', law: 'uk_gdpr', theirRef: undefined },
            bouncedTo: 'privacy@example.org',
          },
        },
      },
      /no address of theirs that works.*only noted/,
    ],
  ])('says it before and after where no answer is written: %s', async (why, more, says) => {
    const pretend = server(more);
    if (why === 'went-before') {
      const of = pretend.world.of(ZOE);
      const letter = { ...waitingLetter(COMPANY), kind: 'answer' } as const;
      of.requests = of.requests.map((one) =>
        one.ref === refOf(COMPANY)
          ? { ...one, timeline: [{ kind: 'letter', at: day(6), letter }, ...one.timeline] }
          : one,
      );
    }
    await openApp(PAGE, pretend);
    expect(does(DETAILS)).toMatch(says);
    await press(DETAILS);
    expect(title()).toBeNull();
    expect(pane().textContent).toMatch(says);
    expect(inPane().queryByRole('button', { name: 'Have it written' })).toBeNull();
  });
});

describe('[reply-classes] [status-mapping] an unclear answer of a company for which nothing more goes', () => {
  const NO_ANSWER =
    'The removal tool writes nothing more to this company, so Unlisted writes no answer, and this is only noted. You can answer them from your mailbox.';
  const NO_REMINDER =
    'No reminder goes, because the removal tool writes nothing more to this company.';
  const without = (why: NoLongerHandled, more: Changed = {}) => {
    const pretend = server(more);
    pretend.world.of(ZOE).noLongerHandled = new Map([[refOf(COMPANY), why]]);
    return pretend;
  };

  it('promises no letter, before and after somebody says what it means', async () => {
    for (const why of ['not-covered', 'off-the-list', 'left-out'] as const) {
      const { unmount } = await openApp(PAGE, without(why));
      expect(does(DETAILS)).toBe(`${NO_ANSWER} ${NO_REMINDER}`);
      expect(does('Mark as read')).toBe(
        `For anything else, such as a receipt. If they want something, answer them from your mailbox. ${NO_REMINDER}`,
      );
      await press(DETAILS);
      expect(pane()).toHaveTextContent(`${NO_ANSWER} ${NO_REMINDER}`);
      expect(inPane().queryByRole('button', { name: 'Have it written' })).toBeNull();
      await press('Change that');
      expect(does(NOT_SURE)).toBe(`What you said is taken back. ${NO_REMINDER}`);
      unmount();
    }
  });

  it('says of a letter that waits that it goes only where that is so', async () => {
    const waiting = [reminder()];
    const { unmount } = await openApp(PAGE, without('not-covered', { waiting }));
    expect(does(DETAILS)).toBe(`${NO_ANSWER} ${NO_REMINDER}`);
    unmount();
    // What waits for a company that is left out still goes.
    await openApp(PAGE, without('left-out', { waiting }));
    expect(does(DETAILS)).toBe(
      `${NO_ANSWER} The reminder that waits stays here, and goes only after your check.`,
    );
  });
});

describe('[failure-contract] a choice that is not noted, or not done in full', () => {
  const refuses = async (status: number, reason: string, details: object = {}) => {
    const pretend = server();
    const body = { statusCode: status, error: 'Error', message: 'No', reason, details };
    pretend.behave({ kind: 'answers', status, body }, 'sayWhatReplyMeans');
    const opened = await openApp(PAGE, pretend);
    await press(DELETED);
    return opened;
  };

  it.each([
    [409, 'changed-since', /Something has changed here.*Read it again/],
    [403, 'only-the-owner', /Only whoever added Zoe Example can say/],
    [409, 'letters-on-their-way', /being sent at this moment.*Try again/],
    [409, 'open-question', /Nobody has said yet whether some letters went/],
    [409, 'still-telling', /still at work.*Try again in a minute/],
  ])('says why and what to do now: %s %s', async (status, reason, says) => {
    await refuses(status, reason);
    const note = inPane().getByRole('alert');
    expect(note).toHaveTextContent('It is not noted');
    expect(note).toHaveTextContent(says);
    // And it can be said again right there.
    expect(button(DELETED)).toBeEnabled();
  });

  it('says how long to wait after many presses', async () => {
    await refuses(429, 'wait', { seconds: 240 });
    expect(inPane().getByRole('alert')).toHaveTextContent('4 minutes');
  });

  it('leads the owner to the question about letters', async () => {
    await refuses(409, 'open-question');
    const link = within(inPane().getByRole('alert')).getByRole('link');
    expect(link.getAttribute('href')).toBe(`/people/${ZOE}/letters`);
  });

  it('shows what is so now when somebody else was faster', async () => {
    const { pretend } = await openApp(PAGE, server());
    const of = pretend.world.of(ZOE);
    const said = { meaning: 'refused', by: { is: 'somebody', name: 'Anna' }, at: NOW } as const;
    of.replies = of.replies.map((one) => (one.id === 'reply-1' ? { ...one, ...READ, said } : one));
    of.requests = of.requests.map((one) =>
      one.ref === refOf(COMPANY) ? { ...one, said: { ...said, replyId: 'reply-1' } } : one,
    );
    await press(DELETED);
    expect(inPane().getByRole('alert')).toHaveTextContent('Something has changed here');
    expect(
      inPane().getByRole('heading', { name: 'Anna said on 31 December: they refuse' }),
    ).toBeVisible();
  });

  it('sees that it is noted when only the answer got lost', async () => {
    const pretend = server();
    pretend.behave({ kind: 'loses-answer' }, 'sayWhatReplyMeans');
    await openApp(PAGE, pretend);
    await press(DELETED);
    expect(pane()).toHaveTextContent('You said on 31 December: they say it is deleted');
    expect(inPane().queryByRole('alert')).toBeNull();
  });

  it('says that nobody knows when nothing shows it', async () => {
    const pretend = server();
    pretend.behave({ kind: 'no-connection' }, 'sayWhatReplyMeans');
    await openApp(PAGE, pretend);
    await press(DELETED);
    const note = inPane().getByRole('alert');
    expect(note).toHaveTextContent('Unlisted does not know whether that is noted');
    expect(note).toHaveTextContent('press again: it counts once');
  });

  it('says that the choice counts when no answer was written, and offers it again', async () => {
    const pretend = server();
    const of = pretend.world.of(ZOE);
    of.cannotAct = true;
    of.actEnds = { outcome: 'The removal tool wrote no answer to this company.' };
    const { changes } = await openApp(PAGE, pretend);
    await press(DETAILS);
    const note = inPane().getByRole('alert');
    expect(note).toHaveTextContent('What you said is noted, and no answer is written');
    expect(note).toHaveTextContent('The removal tool wrote no answer to this company.');
    expect(pane()).toHaveTextContent('You said on 31 December: they want an ID or more details');
    of.cannotAct = false;
    await press('Have it written');
    expect(changes()).toHaveLength(2);
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(pane()).toHaveTextContent('An answer that declines is written');
  });

  it('says that a letter still waits when it could not be taken out', async () => {
    const pretend = server({
      waiting: [waitingLetter(COMPANY, { kind: 'answer', followUp: 'answer-refused' })],
    });
    const of = pretend.world.of(ZOE);
    of.cannotAct = true;
    of.actEnds = { outcome: 'The work was cut off.' };
    await openApp(PAGE, pretend);
    await press(DELETED);
    const note = inPane().getByRole('alert');
    expect(note).toHaveTextContent('What you said is noted, and a letter still waits');
    expect(note).toHaveTextContent('The work was cut off.');
    expect(note).toHaveTextContent('goes only if you approve it');
  });

  it.each([{}, { kind: 'nobody-knows' }])(
    'says that no reminder goes when only that could not be taken out, and asks nobody to do it: %o',
    async ({ kind }) => {
      const pretend = withReminder();
      const of = pretend.world.of(ZOE);
      of.cannotAct = true;
      of.actEnds = { outcome: 'This was cut off. Start it again.' };
      of.takesLong = kind !== undefined;
      await openApp(PAGE, pretend);
      await press(DELETED);
      if (kind !== undefined) of.runs = [];
      const says =
        'A reminder that could not be taken out does not go: Unlisted takes it out before it sends anything.';
      await waitFor(
        () => {
          expect(pane()).toHaveTextContent(says);
        },
        { timeout: 4000 },
      );
      expect(pane()).toHaveTextContent('No reminder and no other letter goes to them');
      expect(pane()).not.toHaveTextContent(/still waits|set it aside|approve|Start it again/);
      expect(inPane().queryByRole('alert')).toBeNull();
    },
  );

  it('says that the answer that declines still waits when "not sure" could not take it out', async () => {
    const { pretend } = await openApp(PAGE);
    await press(DETAILS);
    pretend.world.of(ZOE).cannotAct = true;
    await press('Change that');
    await press(NOT_SURE);
    expect(inPane().getByRole('alert')).toHaveTextContent('a letter still waits');
  });

  it('sends another choice at once while the letter for the first one is still being taken out', async () => {
    const pretend = withReminder();
    const of = pretend.world.of(ZOE);
    of.takesLong = true;
    const { changes } = await openApp(PAGE, pretend);
    await press(DELETED);
    expect(pane()).toHaveTextContent('Unlisted is seeing to the letter.');
    await press('Change that');
    await press(NOT_SURE);
    expect(changes().map(({ body }) => (body as { meaning: string }).meaning)).toEqual([
      'deleted',
      'not-sure',
    ]);
    expect(title()).toBeVisible();
    // The end of the first work is not the end of the second choice, and changes nothing about it.
    of.cannotAct = true;
    of.finishWork?.();
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await settled();
    expect(title()).toBeVisible();
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(pane()).not.toHaveTextContent(
      /Unlisted is seeing to the letter|A reminder that could not be taken out/,
    );
  });

  it('says that a press did not count which came before the first one was noted', async () => {
    const { changes } = await openApp(PAGE);
    fireEvent.click(button(DELETED));
    fireEvent.click(button(REFUSED));
    await settled();
    expect(changes()).toHaveLength(1);
    expect(pane()).toHaveTextContent('You said on 31 December: they say it is deleted');
    expect(pane()).toHaveTextContent('Your second press came too early, and was not sent.');
    // Until the next one.
    await press('Change that');
    await press(REFUSED);
    expect(pane()).toHaveTextContent('You said on 31 December: they refuse');
    expect(pane()).not.toHaveTextContent('came too early');
  });

  it('takes a double press of one button for one', async () => {
    const { changes } = await openApp(PAGE);
    fireEvent.click(button(DELETED));
    fireEvent.click(button(/Noting it|deleted/));
    await settled();
    expect(changes()).toHaveLength(1);
    expect(pane()).not.toHaveTextContent('came too early');
  });

  it('shows that the letter is being taken out, and takes one press only', async () => {
    const pretend = withReminder();
    const of = pretend.world.of(ZOE);
    of.takesLong = true;
    const { changes } = await openApp(PAGE, pretend);
    fireEvent.click(button(DELETED));
    fireEvent.click(button(REFUSED));
    await settled();
    expect(changes()).toHaveLength(1);
    expect(pane()).toHaveTextContent('It is noted. Unlisted is seeing to the letter.');
  });
});

describe('[dashboard] what somebody said, among the numbers and lists', () => {
  const overview = () => screen.getByRole('main');
  it('is told apart from the word of a company on the overview', async () => {
    const { unmount, pretend } = await openApp(PAGE);
    await press(DELETED);
    unmount();
    await openApp(`/people/${ZOE}`, pretend);
    expect(overview()).toHaveTextContent(
      'For 1 of them, somebody here said that the answer means it. Unlisted cannot check that.',
    );
    expect(overview()).toHaveTextContent(/\d count as settled\./);
    expect(overview()).not.toHaveTextContent('say it is settled');
  });

  it('is the reason beside a complaint', async () => {
    const { unmount, pretend } = await openApp(PAGE);
    await press(REFUSED);
    unmount();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.filter(({ ref }) => ref === refOf(COMPANY));
    await openApp(`/people/${ZOE}`, pretend);
    expect(overview()).toHaveTextContent('You said that they refuse.');
    expect(overview()).not.toHaveTextContent('They had their time, and gave no result.');
  });

  /** Somebody said that they want more, the answer and the reminder went, and the time ran out. */
  const timeIsOver = (meaning: 'details' | 'refused', ...more: readonly RequestAnswer[]) => {
    const said = { meaning, by: { is: 'you' }, at: day(21), replyId: 'reply-1' } as const;
    const pretend = readBefore({
      reply: { said },
      request: {
        ...{ said, remindedAt: day(25), toDo: 'complain' },
        status: mapped('needs_escalation', 'No answer in time'),
      },
    });
    const of = pretend.world.of(ZOE);
    of.requests = [...of.requests.filter(({ ref }) => ref === refOf(COMPANY)), ...more];
    return pretend;
  };

  it('is no refusal when they want more details and then the time runs out', async () => {
    const { unmount, pretend } = await openApp(`/people/${ZOE}`, timeIsOver('details'));
    expect(overview()).toHaveTextContent('They had their time, and gave no result.');
    expect(overview()).not.toHaveTextContent('they refuse');
    unmount();
    const list = await openApp(`/people/${ZOE}/companies`, pretend);
    expect(document.body).toHaveTextContent(
      'The company refused twice, or gave no result in time.',
    );
    expect(document.body).not.toHaveTextContent('somebody here said that its answer means no');
    list.unmount();
    await openApp(PAGE, pretend);
    expect(pane()).toHaveTextContent('You said on 21 December: they want an ID or more details');
    expect(pane()).not.toHaveTextContent(/that they refuse|The removal tool does not know/);
  });

  it('is no refusal beside several complaints either', async () => {
    const other = (pretend: PretendServer): RequestAnswer => {
      const [one] = pretend.world.of(ZOE).requests;
      if (one === undefined) throw new Error('No request');
      const { said: _, ...rest } = one;
      return { ...rest, ref: refOf(91), company: 'Second Example' };
    };
    const first = timeIsOver('details', other(timeIsOver('details')));
    const { unmount } = await openApp(`/people/${ZOE}`, first);
    expect(overview()).toHaveTextContent('Complain about 2 companies');
    expect(overview()).not.toHaveTextContent('somebody here said');
    unmount();
    await openApp(`/people/${ZOE}`, timeIsOver('refused', other(timeIsOver('details'))));
    expect(overview()).toHaveTextContent('or somebody here said that they refuse.');
  });

  it('does not take the place of a refusal in the sentence about the others', async () => {
    const pretend = timeIsOver('details');
    const of = pretend.world.of(ZOE);
    const [one] = of.requests;
    if (one?.said === undefined) throw new Error('No request');
    const said = { ...one.said, meaning: 'refused' } as const;
    const putAway = { toDo: undefined, complaintPutAway: true } as const;
    of.requests = [one, { ...one, ...putAway, said, ref: refOf(92), company: 'Third Example' }];
    await openApp(`/people/${ZOE}`, pretend);
    expect(overview()).toHaveTextContent('Somebody here said that the answer means it.');
  });

  it('has a part of its own in the list of the companies', async () => {
    const { unmount, pretend } = await openApp(PAGE);
    await press(DELETED);
    unmount();
    await openApp(`/people/${ZOE}/companies`, pretend);
    expect(screen.getByRole('heading', { name: /You said: they say it is deleted/ })).toBeVisible();
    expect(document.body).toHaveTextContent(
      'The company says so, or somebody here said that its answer means it.',
    );
  });
});

describe('[accessibility] saying what an answer means', () => {
  it('is one list with a name, and what each button does is read with it', async () => {
    await openApp(PAGE);
    const list = inPane().getByRole('list', { name: 'What do they mean?' });
    expect(within(list).getAllByRole('button')).toHaveLength(5);
    for (const one of within(list).getAllByRole('button')) {
      expect(one.getAttribute('aria-describedby')).not.toBeNull();
    }
  });
});
