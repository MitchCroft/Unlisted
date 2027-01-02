import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  PersonAnswer,
  Refusal,
  ReplyLine,
  RunAnswer,
  SentLine,
  WaitingLetterAnswer,
} from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, day, refOf, run, waitingLetter } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const main = () => screen.getByRole('main');
const heading = (name: string | RegExp, level = 1) => screen.getByRole('heading', { name, level });
const pane = () => within(screen.getByRole('region', { name: 'The letter' }));
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const follow = async (name: string | RegExp) => {
  fireEvent.click(within(main()).getByRole('link', { name }));
  await settled();
};
const later = async () => {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  await settled();
};
const byHand = (person = ZOE) => `/people/${person}/letters/by-hand`;
const one = `${byHand()}/${refOf(1)}`;
const copied = () => {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  return writeText;
};

describe('[manual-send] sending a letter yourself', () => {
  it('has the letter for the mail program, and each piece to copy', async () => {
    const pretend = new PretendServer();
    const letter = pretend.world.of(ZOE).letters.find(({ ref }) => ref === refOf(1));
    if (letter === undefined) throw new Error('no such letter');
    const writeText = copied();
    await openApp(one, pretend);
    expect(pane().getByRole('heading', { level: 2 })).toHaveTextContent('Sample Directory');
    const link = pane().getByRole('link', { name: 'Open in my mail program' });
    const address = new URL(link.getAttribute('href') ?? '');
    expect(address.protocol).toBe('mailto:');
    expect(decodeURIComponent(address.pathname)).toBe(letter.to);
    for (const [name, text] of [
      ['Copy Address', letter.to],
      ['Copy Subject', letter.subject],
      ['Copy Letter', letter.text],
    ] as const) {
      await press(name);
      expect(writeText).toHaveBeenLastCalledWith(text);
    }
  });

  it('counts nothing as sent before the person says so', async () => {
    const pretend = new PretendServer();
    copied();
    const app = await openApp(one, pretend);
    fireEvent.click(pane().getByRole('link', { name: 'Open in my mail program' }));
    await press('Copy Letter');
    expect(app.changes()).toEqual([]);
    expect(main()).not.toHaveTextContent('sent by you');
    const letter = pretend.world.of(ZOE).letters.find(({ ref }) => ref === refOf(1));
    await press('I sent it');
    expect(app.changes().map(({ body }) => body)).toEqual([
      { ref: refOf(1), fingerprint: letter?.fingerprint },
    ]);
    expect(main()).toHaveTextContent('Letter to Sample Directory sent by you');
    expect(heading('3 letters to send yourself')).toHaveFocus();
  });

  it('waits until it is noted, and says so when it is not', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    const going: RunAnswer = { ...run('run-1', 'act'), state: 'running' };
    pretend.behave({ kind: 'answers', status: 200, body: going }, 'markLetterSent');
    of.runs = [going];
    await openApp(one, pretend);
    await press('I sent it');
    await later();
    expect(main()).not.toHaveTextContent('sent by you');
    of.runs = [{ ...going, state: 'failed' }];
    await later();
    expect(screen.getByRole('alert')).toHaveTextContent('It is not noted yet that you sent it');
    expect(main()).not.toHaveTextContent('sent by you');
  });

  it('says that the letter says something else now', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    await openApp(one, pretend);
    const [letter] = of.letters.filter(({ ref }) => ref === refOf(1));
    const stayed: RunAnswer = {
      ...run('run-1', 'act'),
      needs: {
        reason: 'letters-stayed',
        letters: [{ ref: refOf(1), company: letter?.company ?? '', kind: 'first-letter' }],
      } as unknown as RunAnswer['needs'],
    };
    pretend.behave({ kind: 'answers', status: 200, body: stayed }, 'markLetterSent');
    await press('I sent it');
    expect(screen.getByRole('alert')).toHaveTextContent('The letter says something else now.');
    expect(main()).not.toHaveTextContent('sent by you');
  });

  it.each([
    ['letters-on-their-way', /on their way right now/],
    ['open-question', /whether an earlier letter went/],
    ['still-telling', /still noting what became of a letter/],
    ['letters-changed', /Something changed since this page was opened/],
  ])('has a sentence of its own for %s', async (reason, says) => {
    const pretend = new PretendServer();
    const refusal = { reason, details: {} } as unknown as Refusal;
    pretend.behave({ kind: 'refuses', refusal }, 'markLetterSent');
    await openApp(one, pretend);
    await press('I sent it');
    expect(screen.getByRole('alert')).toHaveTextContent(says);
    expect(main()).not.toHaveTextContent('sent by you');
  });

  it('does not say that it was not noted when only the answer got lost', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'no-connection' }, 'markLetterSent');
    await openApp(one, pretend);
    await press('I sent it');
    expect(screen.getByRole('alert')).toHaveTextContent('If you press again, it counts once.');
  });

  it.each([
    ['mark-sent', 'not noted as sent', 'that they sent this letter themselves'],
    ['set-aside', 'not set aside', 'Do not send it if it should not go.'],
  ] as const)('says that something did not work: %s', async (didNotWork, end, says) => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.letters = of.letters.map((letter) =>
      letter.ref === refOf(1) ? { ...letter, didNotWork } : letter,
    );
    await openApp(one, pretend);
    expect(
      within(main()).getByRole('link', {
        name: new RegExp(`^Sample Directory .*First letter, ${end}$`),
      }),
    ).toBeVisible();
    expect(pane().getByRole('alert')).toHaveTextContent(says);
    await press('I sent it');
    expect(main()).toHaveTextContent('Letter to Sample Directory sent by you');
  });

  it('shows the letter as it is when it could not be noted', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).cannotAct = true;
    await openApp(one, pretend);
    await press('I sent it');
    expect(screen.getByRole('alert')).toHaveTextContent('It is not noted yet that you sent it');
    expect(
      within(main()).getByRole('link', {
        name: /^Sample Directory .*First letter, not noted as sent$/,
      }),
    ).toBeVisible();
  });

  it('says of one that went before that it was to this company', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.letters = of.letters.map((letter) => ({ ...letter, wentAlready: { at: undefined } }));
    await openApp(one, pretend);
    expect(pane().getByText(/The same text went to this company before/)).toBeVisible();
    expect(main()).not.toHaveTextContent('same address');
  });

  it('has the same steps beside the overview, which then has one thing less', async () => {
    const pretend = new PretendServer();
    await openApp(`/people/${ZOE}/${refOf(1)}`, pretend);
    const of = pretend.world.of(ZOE);
    await press('I sent it');
    expect(of.sent[0]).toMatchObject({ company: 'Sample Directory', how: 'not-by-the-app' });
    expect(main()).toHaveTextContent('Letter to Sample Directory sent by you');
  });

  it('is there for a helper, and for nobody who only looks', async () => {
    const pretend = new PretendServer();
    const ben = pretend.world.of(BEN);
    ben.letters = pretend.world.of(ZOE).letters;
    const app = await openApp(`${byHand(BEN)}/${refOf(1)}`, pretend);
    expect(screen.getByRole('button', { name: 'I sent it' })).toBeEnabled();
    app.unmount();
    ben.person = { ...ben.person, mayDo: 'view' };
    await openApp(`${byHand(BEN)}/${refOf(1)}`, pretend);
    expect(screen.queryByRole('button', { name: 'I sent it' })).toBeNull();
    expect(main()).toHaveTextContent('change nothing');
  });

  const groups = () =>
    within(main())
      .queryAllByRole('region')
      .filter((group) => group.className.includes('ui-group'));

  it('has two groups with a mailbox, which say who can send them', async () => {
    const pretend = new PretendServer();
    await openApp(byHand(), pretend);
    const [cannot, can, ...more] = groups();
    expect(more).toEqual([]);
    expect(cannot).toHaveAccessibleName(/^Unlisted cannot send these/);
    expect(cannot).toHaveTextContent('Nobody has checked these addresses yet.');
    expect(within(cannot ?? main()).getAllByRole('link')).toHaveLength(1);
    expect(can).toHaveAccessibleName(/^Unlisted can send these, or you can/);
    expect(can).toHaveTextContent('They go when somebody sends them under “Check and send”.');
    expect(main()).not.toHaveTextContent('Address not checked yet');
  });

  it('says what is missing while the mailbox has not passed its test', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).whyNotSend = 'mailbox-not-ready';
    await openApp(byHand(), pretend);
    expect(groups()[1]).toHaveTextContent('First the mailbox has to pass its test.');
  });

  it.each([
    ['without a mailbox', ZOE, 'everything'],
    ['for somebody who only looks, and does not learn about the mailbox', BEN, 'view'],
  ] as const)('has one list %s, and each says what is not checked', async (_, who, mayDo) => {
    const pretend = new PretendServer();
    const of = pretend.world.of(who);
    const { letters } = pretend.world.of(ZOE);
    Object.assign(of, { letters, person: { ...of.person, mayDo } });
    if (who === ZOE) of.mailbox = pretend.world.of(BEN).mailbox;
    await openApp(byHand(who), pretend);
    expect(groups()).toEqual([]);
    expect(main()).not.toHaveTextContent('Unlisted can');
    const items = within(screen.getByRole('list', { name: 'Letters that you send yourself' }))
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(items).toHaveLength(letters.length);
    expect(items.filter((item) => item.includes('Address not checked yet'))).toEqual([
      'Sample Directory Address not checked yet First letter',
    ]);
  });

  it('[status-mapping] has none that the removal tool has no checked way for', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.letters = of.letters.map((letter) => ({ ...letter, notCovered: true }));
    await openApp(one, pretend);
    expect(heading('No letter to send yourself')).toBeInTheDocument();
  });

  it('says so when there is none, or the letter has gone', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).letters = [];
    await openApp(one, pretend);
    expect(heading('No letter to send yourself')).toBeInTheDocument();
    expect(heading('This letter is not here any more', 2)).toBeInTheDocument();
  });
});

describe('[review-approve] a reminder that is sent by hand, to a company that did answer', () => {
  const SAYS =
    'This company did answer, on 12 December. ' +
    'Read the answer, and check whether the reminder is still right.';
  const reminderPage = `${one}--reminder`;
  const AT = '2026-12-12T10:00:00.000Z';
  /** Sample Directory answered something unclear, which somebody has read. */
  const answered = () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    const reminder = waitingLetter(1, {
      ...{ kind: 'reminder', followUp: 'reminder', byHandOnly: true },
      ...{ answeredUnclearly: { at: AT } },
    });
    const line: ReplyLine = {
      id: 'reply-3',
      ref: refOf(1),
      company: reminder.company,
      receivedAt: AT,
      kind: 'unclear',
      isRead: true,
      waitsToBeRead: false,
      text: 'kept',
    };
    const clear: ReplyLine = { ...line, id: 'reply-4', receivedAt: day(14), kind: 'received' };
    const content = { sender: '', subject: '', isCut: false, hasAttachments: false };
    of.replies = [
      { ...line, content: { ...content, text: 'We moved.' }, answerToSendByHand: undefined },
      { ...clear, content: { ...content, text: 'We got it.' }, answerToSendByHand: undefined },
    ];
    of.letters = of.letters.map((letter) => (letter.ref === refOf(1) ? reminder : letter));
    of.requests = of.requests.map((request) =>
      request.ref !== refOf(1)
        ? request
        : {
            ...request,
            waiting: [reminder],
            timeline: [
              ...request.timeline,
              { kind: 'reply', at: AT, reply: line },
              { kind: 'reply', at: clear.receivedAt, reply: clear },
            ],
          },
    );
    return pretend;
  };

  it('says so above the steps, with the way to the answer, which has its words', async () => {
    const app = await openApp(reminderPage, answered());
    expect(pane().getByRole('alert')).toHaveTextContent(SAYS);
    expect(screen.getByRole('button', { name: 'I sent it' })).toBeEnabled();
    await follow('Read the answer');
    expect(window.location.pathname).toBe(`/people/${ZOE}/${refOf(1)}`);
    expect(main()).toHaveTextContent('We moved.');
    expect(app.changes()).toEqual([]);
  });

  it('says so on the page of the company, where the words of that answer stand above it', async () => {
    await openApp(`/people/${ZOE}/${refOf(1)}`, answered());
    const said = main().textContent;
    expect(said).toContain(SAYS);
    expect(said).not.toContain('We got it.');
    expect(said.indexOf('We moved.')).toBeGreaterThan(-1);
    expect(said.indexOf('We moved.')).toBeLessThan(said.indexOf(SAYS));
    expect(screen.queryByRole('link', { name: 'Read the answer' })).toBeNull();
    expect(screen.getByRole('button', { name: 'I sent it' })).toBeEnabled();
  });

  it.each([reminderPage, `/people/${ZOE}/${refOf(1)}`])(
    'says nothing of it without such an answer: %s',
    async (address) => {
      const pretend = answered();
      const of = pretend.world.of(ZOE);
      const without = ({ answeredUnclearly: _, ...letter }: WaitingLetterAnswer) => letter;
      of.letters = of.letters.map(without);
      of.requests = of.requests.map((each) => ({ ...each, waiting: each.waiting.map(without) }));
      await openApp(address, pretend);
      expect(screen.getByRole('button', { name: 'I sent it' })).toBeEnabled();
      expect(main()).not.toHaveTextContent(/did answer, on/);
      expect(main()).not.toHaveTextContent('We moved.');
      expect(screen.queryByRole('link', { name: 'Read the answer' })).toBeNull();
    },
  );
});

const went = (at: number, change: Partial<SentLine> = {}): SentLine => ({
  ref: refOf(at),
  company: `Company ${String(at)}`,
  at: day(20),
  kind: 'first-letter',
  how: 'mail',
  to: `privacy${String(at)}@example.org`,
  subject: 'Request',
  text: `To Company ${String(at)}, about Zoe Example.`,
  ...change,
});
const withSent = (sent: readonly SentLine[]) => {
  const pretend = new PretendServer();
  pretend.world.of(ZOE).sent = sent;
  return pretend;
};
const sentPage = `/people/${ZOE}/sent`;
const dayRows = (name: string) =>
  within(screen.getByRole('list', { name }))
    .getAllByRole('listitem')
    .map((item) => item.textContent.replace(/\s+/g, ' ').trim());

describe('[sent-log] what went', () => {
  it('stands under its day, with its full text', async () => {
    const pretend = withSent([
      went(1, { at: NOW, kind: 'reminder', followUp: 'reminder' }),
      went(2),
      went(3, { at: undefined, how: 'not-by-the-app', to: undefined, kind: undefined }),
    ]);
    await openApp(sentPage, pretend);
    expect(heading('3 letters sent')).toHaveFocus();
    expect(dayRows('Today')).toEqual(['Company 1 Reminder']);
    expect(dayRows('20 December 2026')).toEqual(['Company 2 First letter']);
    expect(dayRows('No date')).toEqual(['Company 3']);
    await follow(/^Company 2/);
    const letter = pane().getByRole('article');
    for (const says of ['privacy2@example.org', '20 December 2026', 'about Zoe Example.']) {
      expect(letter).toHaveTextContent(says);
    }
    // The name and the address of now can be others than those with which it went.
    expect(pane().queryByText('From')).toBeNull();
    expect(pane().queryByText('zoe@example.org')).toBeNull();
    expect(pane().getByRole('link', { name: 'All with this company' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/companies/${refOf(2)}`,
    );
  });

  it('calls a form a form, and never says that it was sent by email', async () => {
    const form = went(4, { how: 'form', kind: undefined, to: undefined, subject: undefined });
    await openApp(sentPage, withSent([form, went(2)]));
    expect(heading('1 letter sent')).toBeInTheDocument();
    expect(main()).toHaveTextContent('And 1 form that was filled in.');
    expect(dayRows('20 December 2026')[0]).toBe('Company 4 Form');
    expect(pane().getByRole('heading', { level: 2 })).toHaveTextContent('Form of Company 4');
    expect(main()).toHaveTextContent(
      'Their form was filled in on 20 December. It was not sent by email.',
    );
    expect(pane().queryByText('To')).toBeNull();
    expect(main()).not.toHaveTextContent(/emailed/i);
  });

  it('does not say from which address one went that the app did not send', async () => {
    await openApp(sentPage, withSent([went(3, { how: 'not-by-the-app', to: undefined })]));
    expect(main()).toHaveTextContent('Unlisted did not send this one.');
    expect(pane().queryByText('From')).toBeNull();
  });

  it.each<[string, Parameters<typeof went>[1]]>([
    ['a form', { how: 'form', kind: undefined, to: undefined }],
    ['a form without a day', { how: 'form', kind: undefined, to: undefined, at: undefined }],
    ['a letter that the app did not send', { how: 'not-by-the-app', to: undefined }],
  ])('tells nobody that they did it themselves: %s', async (_case, more) => {
    const pretend = withSent([went(1, { text: 'A made-up text.', ...more })]);
    const zoe = pretend.world.of(ZOE);
    zoe.person = { ...zoe.person, mayDo: 'view' };
    await openApp(sentPage, pretend);
    expect(main()).toHaveTextContent('A made-up text.');
    expect(main()).not.toHaveTextContent(/\byou(r|rself)?\b/i);
  });

  it('keeps two letters of one kind to one company apart', async () => {
    const pretend = withSent([
      went(1, { text: 'The second.', at: day(22) }),
      went(1, { text: 'The first.', at: day(20) }),
    ]);
    await openApp(sentPage, pretend);
    expect(pane().getByRole('article')).toHaveTextContent('The second.');
    const links = within(main()).getAllByRole('link', { name: /^Company 1/ });
    const [newer, older] = links.map((link) => link.getAttribute('href'));
    expect(newer).not.toBe(older);
    fireEvent.click(links[1] ?? main());
    await settled();
    expect(pane().getByRole('article')).toHaveTextContent('The first.');
  });

  it('finds a company, and shows a full day only on a press', async () => {
    await openApp(sentPage, withSent(Array.from({ length: 30 }, (_, at) => went(at))));
    expect(dayRows('20 December 2026')).toHaveLength(6);
    await press('Show all 30');
    expect(dayRows('20 December 2026')).toHaveLength(30);
    const search = screen.getByRole('searchbox', { name: 'Find a company' });
    fireEvent.change(search, { target: { value: 'company 17' } });
    await settled();
    expect(dayRows('20 December 2026')).toEqual(['Company 17 First letter']);
    fireEvent.change(search, { target: { value: 'nobody' } });
    await settled();
    expect(main()).toHaveTextContent('No company here has that name.');
  });

  it('says so when nothing has gone, and when some cannot be shown', async () => {
    const app = await openApp(sentPage, withSent([]));
    expect(heading('No letter has gone yet')).toBeInTheDocument();
    app.unmount();
    const pretend = withSent([went(1)]);
    const body = { sent: [went(1)], total: 1, damaged: 2 };
    pretend.behave({ kind: 'answers', status: 200, body }, 'sentLetters');
    await openApp(sentPage, pretend);
    expect(main()).toHaveTextContent('2 more letters went and cannot be shown');
  });

  it.each<[string, Partial<PersonAnswer>, 'you' | 'the person']>([
    ['the person themselves', {}, 'you'],
    ['a helper', { mayDo: 'manage' }, 'the person'],
    ['somebody who may only look', { mayDo: 'view' }, 'the person'],
    ['whoever answers for the person', { givenFor: 'guardian' }, 'the person'],
  ])('says whom the letter is about to %s', async (_who, more, whom) => {
    const pretend = withSent([went(1)]);
    Object.assign(pretend.world.of(ZOE).person, more);
    await openApp(sentPage, pretend);
    expect(pane().getByRole('switch', { name: `Mark what it says about ${whom}` })).toBeVisible();
  });

  it('[accessibility] opens on a phone in place of the list, with the way back', async () => {
    setNarrow(true);
    await openApp(sentPage, withSent([went(1)]));
    expect(screen.queryByRole('region', { name: 'The letter' })).toBeNull();
    await follow(/^Company 1/);
    expect(heading('First letter to Company 1')).toHaveFocus();
    await follow(/Sent letters/);
    expect(heading('1 letter sent')).toHaveFocus();
  });
});
