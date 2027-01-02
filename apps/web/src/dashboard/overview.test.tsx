import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MayDo, Overview, RecordProblem, SetUpStep, Stuck, WhatToDo } from '@unlisted/core';
import { giveRequests } from '../server/pretend/many-requests.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, refOf, run, waitingLetter } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const heading = (name: string | RegExp, level = 1) =>
  screen.queryByRole('heading', { name, level });
const things = () =>
  within(screen.getByRole('list', { name: 'To do' }))
    .getAllByRole('link')
    .map((link) => link.textContent.replace(/\s+/g, ' ').trim());
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('link', { name }));
  await settled();
};
const pane = () => screen.getByRole('region', { name: 'What you chose' });
const work = (
  more: Pick<
    Partial<Overview>,
    'running' | 'stuck' | 'hold' | 'damaged' | 'damagedReplies' | 'isHistoryLarge' | 'sendsByHand'
  >,
) => {
  const pretend = new PretendServer();
  pretend.world.of(ZOE).work = more;
  return pretend;
};

describe('[dashboard] what there is to do', () => {
  it('comes first, the most urgent on top, in the order of the server', async () => {
    await openApp(`/people/${ZOE}`);
    expect(heading('6 things to do')).toHaveFocus();
    expect(document.body).toHaveTextContent('For 6 of the 13 companies.');
    expect(things()).toEqual([
      expect.stringContaining('Check the letter to Example People Search'),
      expect.stringContaining('See which details Northern Example Lists wants'),
      expect.stringContaining('Read a reply from Test Address Book'),
      expect.stringContaining('Fill in the form of Made-up Data'),
      expect.stringContaining('Send a letter yourself, to Sample Directory'),
      expect.stringContaining('Look at Unknown Example'),
    ]);
    const [first] = screen.getAllByRole('list', { name: 'To do' });
    const rest = heading(/Nothing to do for/, 2);
    expect(rest && first?.compareDocumentPosition(rest)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('shows the first one at once on a computer, and marks it', async () => {
    await openApp(`/people/${ZOE}`);
    expect(within(pane()).getByRole('heading', { level: 2 })).toHaveTextContent('Example People');
    expect(screen.getByRole('link', { current: true })).toHaveTextContent('Check the letter');
  });

  it.each([
    [/Read a reply from/, 'Test Address Book', /What they wrote on 20 December/],
    [/Fill in the form of/, 'Made-up Data', /Fill in their form/],
    [/Send a letter yourself/, 'Sample Directory', /Send this letter yourself/],
    [/See which details/, 'Northern Example Lists', /They want more details/],
    [/Look at Unknown Example/, 'Unknown Example', /Look at this request/],
    [/identity document/, 'Placeholder Records', /They ask for an identity document/],
    [/Complain about/, 'Specimen Contacts', /You can complain, if you like/],
  ])('leads to the action in one press: %s', async (thing, company, action) => {
    await openApp(`/people/${ZOE}`);
    await press(thing);
    expect(within(pane()).getByRole('heading', { name: company })).toHaveFocus();
    expect(within(pane()).getByRole('heading', { name: action })).toBeInTheDocument();
    // The list stays as it was.
    expect(heading('6 things to do')).toBeInTheDocument();
  });

  it('puts letters to check together, and leads to the page that sends them', async () => {
    const pretend = new PretendServer();
    giveRequests(pretend.world.of(ZOE), 200);
    await openApp(`/people/${ZOE}`, pretend);
    expect(things()[0]).toContain('Check the letters to 9 companies');
    await press(/Check the letters/);
    const title = within(pane()).getByRole('heading', { name: 'Check the letters to 9 companies' });
    expect(title).toHaveFocus();
    expect(within(pane()).getByRole('heading', { name: '9: Draft ready' })).toBeInTheDocument();
    const send = within(pane()).getByRole('link', { name: 'Read and send them' });
    expect(send).toHaveAttribute('href', `/people/${ZOE}/letters`);
    expect(pane()).not.toHaveTextContent('still being built');
    await press('Read and send them');
    expect(heading(/letters? to check/)).toHaveFocus();
  });

  it('keeps complaints apart, because nobody has to complain', async () => {
    const pretend = new PretendServer();
    giveRequests(pretend.world.of(ZOE), 200);
    await openApp(`/people/${ZOE}`, pretend);
    expect(things().join()).not.toContain('Complain');
    expect(heading('If you like', 2)).toBeInTheDocument();
    await press(/Complain about 10 companies/);
    const links = within(pane()).getAllByRole('link');
    expect(links.filter((link) => link.getAttribute('href')?.includes('/req-'))).toHaveLength(10);
  });

  it('shows the first of very many, and the rest after a press', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    giveRequests(of, 100);
    of.requests = of.requests.map((request) => ({ ...request, toDo: 'fill-in-form' }));
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('100 things to do')).toBeInTheDocument();
    expect(things()).toHaveLength(12);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 100' }));
    expect(things()).toHaveLength(100);
    // The button is gone, and the keys go on at the first that was not there before.
    const list = within(screen.getByRole('list', { name: 'To do' }));
    expect(list.getAllByRole('link')[12]).toHaveFocus();
  });

  it('says for how many companies that is, also where one thing is for several', async () => {
    const pretend = new PretendServer();
    giveRequests(pretend.world.of(ZOE), 60);
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('4 things to do')).toBeInTheDocument();
    expect(document.body).toHaveTextContent('For 12 of the 60 companies.');
  });

  it.each([
    [1, 'For the only company here.'],
    [3, 'For all 3 companies.'],
  ])('has no part for the others where all %s have something to do', async (count, says) => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.slice(0, count);
    await openApp(`/people/${ZOE}`, pretend);
    expect(document.body).toHaveTextContent(says);
    expect(document.body).not.toHaveTextContent(/Nothing to do for|Where the companies stand/);
  });

  it('says so when there is nothing to do, and what comes next', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.slice(10, 12);
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('Nothing to do')).toBeInTheDocument();
    expect(document.body).toHaveTextContent('The next date is 6 January, in 6 days.');
    expect(within(pane()).getByRole('heading')).toHaveTextContent(
      'Until 6 January nothing happens here',
    );
  });
});

describe('[dashboard] where the rest stands', () => {
  it('has a line for each group, and says whose word it is', async () => {
    await openApp(`/people/${ZOE}`);
    const page = document.body;
    expect(heading('Nothing to do for 5 companies', 2)).toBeInTheDocument();
    expect(page).toHaveTextContent('2 have the letter and have time to answer.');
    expect(page).toHaveTextContent('2 say it is settled. Unlisted cannot check that.');
    expect(page).toHaveTextContent('1 is closed: the letter could not be delivered.');
    expect(page.textContent).not.toMatch(/broker|(?<!say )deleted/i);
    const next = screen.getAllByRole('link', { name: /January/ }).map((link) => link.textContent);
    expect(next).toEqual([
      expect.stringMatching(/6 January.*in 6 days.*1 company.*Then you can complain/),
      expect.stringMatching(/9 January.*in 9 days.*1 company.*Then a reminder is due/),
    ]);
  });

  it.each([
    [/2 have the letter/, 'Waiting for them'],
    [/2 say it is settled/, 'They say resolved'],
    [/1 is closed/, 'Closed'],
  ])('leads to the companies of the group: %s', async (row, group) => {
    await openApp(`/people/${ZOE}`);
    await press(row);
    expect(heading(group)).toHaveFocus();
  });

  it('shows the first of many dates, and goes on at the next one after a press', async () => {
    const pretend = new PretendServer();
    giveRequests(pretend.world.of(ZOE), 200);
    await openApp(`/people/${ZOE}`, pretend);
    const dates = () => screen.getAllByRole('link', { name: /Then (a reminder|you can)/ });
    expect(dates()).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Show all 8 dates' }));
    expect(dates()).toHaveLength(8);
    expect(dates()[4]).toHaveFocus();
  });

  it('names nobody whom the account may only look at', async () => {
    const pretend = new PretendServer();
    Object.assign(pretend.world.of(BEN).person, { setUp: 'none', needsYou: 3, mayDo: 'view' });
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('Other people', 2)).toBeNull();
  });

  it('names the other people who need something', async () => {
    const pretend = new PretendServer();
    Object.assign(pretend.world.of(BEN).person, { setUp: 'none', needsYou: 3 });
    await openApp(`/people/${ZOE}`, pretend);
    const part = heading('Other people', 2)?.parentElement;
    if (!part) throw new Error('No such part');
    expect(within(part).getByRole('link')).toHaveTextContent(/Ben Example.*3 companies need you/);
  });

  it('says that some requests cannot be read, and that they are in no number', async () => {
    await openApp(`/people/${ZOE}`, work({ damaged: 2 }));
    expect(document.body).toHaveTextContent('2 requests cannot be read');
  });
});

describe('[dashboard] replies that need somebody', () => {
  const only = (toDo: WhatToDo, kind = 'unclear') => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.replies = of.replies.map((reply) => ({ ...reply, kind }));
    of.requests = of.requests.slice(5, 6).map((request) => ({
      ...request,
      toDo,
      timeline: request.timeline.map((entry) =>
        entry.kind === 'reply' ? { ...entry, reply: { ...entry.reply, kind } } : entry,
      ),
    }));
    return pretend;
  };

  it('says how many cannot be read, and where they may still be', async () => {
    const app = await openApp(`/people/${ZOE}`, work({ damagedReplies: 2 }));
    expect(document.body).toHaveTextContent(/2 replies cannot be read.*still be in the mailbox/);
    expect(document.body).toHaveTextContent('For 6 of the 13 companies.');
    app.unmount();
    await openApp(`/people/${ZOE}/companies`, work({ damagedReplies: 1 }));
    expect(document.body).toHaveTextContent('1 reply cannot be read');
  });

  it('names the company whose reply is damaged', async () => {
    await openApp(`/people/${ZOE}`, only('reply-damaged'));
    expect(things()).toEqual([
      expect.stringContaining('A reply from Test Address Book cannot be read'),
    ]);
  });

  it('says that no answer went, and not that nobody can tell what they mean', async () => {
    const app = await openApp(`/people/${ZOE}`, only('answer-missing', 'wants_details'));
    expect(things()).toEqual([
      expect.stringMatching(/Read a reply from Test Address Book.*No answer is known to have gone/),
    ]);
    expect(within(pane()).getByRole('heading', { name: 'They asked for something' })).toBeVisible();
    // What they want is in their words.
    expect(pane()).toHaveTextContent('We have looked at your request.');
    expect(document.body).not.toHaveTextContent('cannot tell');
    app.unmount();
    await openApp(`/people/${ZOE}`, only('read-reply'));
    expect(things()).toEqual([expect.stringContaining('Unlisted cannot tell what they mean.')]);
  });
});

describe('[onboarding] a set-up that is not finished', () => {
  const NOT_FINISHED = 'The set-up is not finished yet';
  const during = (setUp: SetUpStep, mayDo: MayDo = 'everything', stuck?: Stuck) => {
    const pretend = work(stuck === undefined ? {} : { stuck });
    Object.assign(pretend.world.of(ZOE).person, { setUp, mayDo });
    return openApp(`/people/${ZOE}`, pretend);
  };

  it.each<[SetUpStep, MayDo]>([
    ['reply-texts', 'everything'],
    ['companies', 'everything'],
    // A helper may finish it as well.
    ['reply-texts', 'manage'],
  ])('is on the overview, with the way there: %s, %s', async (setUp, mayDo) => {
    await during(setUp, mayDo);
    const [note] = screen
      .getAllByRole('status')
      .filter(({ textContent }) => textContent.includes(NOT_FINISHED));
    if (note === undefined) throw new Error('Nothing says so');
    const links = within(note).getAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual([`/people/${ZOE}/set-up`]);
  });

  it.each<[string, SetUpStep, MayDo, Stuck | undefined]>([
    ['it is finished', 'none', 'everything', undefined],
    ['somebody may only look', 'reply-texts', 'view', undefined],
    ['only the owner can agree', 'consent', 'manage', undefined],
    ['another note says what is missing', 'mailbox', 'everything', 'no-mailbox'],
    ['another note says why nothing goes on', 'reply-texts', 'everything', 'on-hold'],
  ])('is not there when %s', async (_why, setUp, mayDo, stuck) => {
    await during(setUp, mayDo, stuck);
    expect(document.body).not.toHaveTextContent(NOT_FINISHED);
  });
});

describe('[dashboard] how the work goes', () => {
  it('says when it was last updated', async () => {
    await openApp(`/people/${ZOE}`);
    expect(document.body).toHaveTextContent(/Last updated today, \d+:\d\d (am|pm)\./);
  });

  it('[first-letters] counts them while they are written, and not any more afterwards', async () => {
    const running = { ...run('run-9', 'prepare'), state: 'running' } as const;
    const { pretend } = await openApp(`/people/${ZOE}`, work({ running }));
    /** They take seconds, so the page looks each second. */
    const look = async (more: Parameters<typeof work>[0]) => {
      pretend.world.of(ZOE).work = more;
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      await settled();
    };
    // Nothing is there yet, so there is no number.
    expect(document.body).not.toHaveTextContent('written so far');
    await look({ running: { ...running, lettersWritten: 1 } });
    expect(document.body).toHaveTextContent('1 letter is written so far');
    await look({ running: { ...running, lettersWritten: 44 } });
    const number = screen.getByText('44 letters are written so far');
    // Not read out each time, and no total, because nobody knows it.
    expect(number.closest('[role="status"]')).toBeNull();
    expect(number).not.toHaveTextContent(' of ');
    await look({});
    expect(document.body).not.toHaveTextContent('written so far');
  });

  it('says that a job is running, looks again by itself, and stops when it has ended', async () => {
    const running = {
      ...run('run-9', 'read_replies'),
      state: 'running',
      outcome: undefined,
    } as const;
    const pretend = work({ running });
    const { asked } = await openApp(`/people/${ZOE}`, pretend);
    const looks = () => asked.filter(({ url }) => url.endsWith('/overview')).length;
    const wait = async () => {
      act(() => {
        vi.advanceTimersByTime(5000);
      });
      await settled();
    };
    expect(screen.getByText('Unlisted is looking for replies')).toBeInTheDocument();
    expect(looks()).toBe(1);
    await wait();
    expect(looks()).toBe(2);
    pretend.behave({ kind: 'no-connection' }, 'overview');
    await wait();
    expect(document.body).toHaveTextContent('Unlisted could not look again just now.');
    pretend.behave({ kind: 'works' }, 'overview');
    pretend.world.of(ZOE).work = {};
    await wait();
    expect(looks()).toBe(4);
    expect(screen.queryByText('Unlisted is looking for replies')).toBeNull();
    expect(document.body).not.toHaveTextContent('could not look again');
    await wait();
    expect(looks()).toBe(4);
  });

  it('says that nothing is there yet, and what happens then', async () => {
    const pretend = work({
      running: { ...run('run-9', 'prepare'), state: 'running', outcome: undefined },
    });
    pretend.world.of(ZOE).requests = [];
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('The first letters are being written')).toBeInTheDocument();
    expect(heading('What happens then', 2)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('Last updated');
  });

  it('does not say that letters are written while nothing is', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).requests = [];
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('No letters yet')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('being written');
  });

  it('shows what went wrong, and the page once it works again', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'overview');
    await openApp(`/people/${ZOE}`, pretend);
    expect(screen.getByRole('alert')).toHaveTextContent(/could not load the overview.*DATABASE-02/);
    pretend.behave({ kind: 'works' }, 'overview');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await settled();
    expect(heading('6 things to do')).toBeInTheDocument();
  });
});

describe('[dashboard] why somebody cannot go on', () => {
  it.each<[Stuck, RegExp, string | undefined]>([
    ['no-details', /details are missing/i, `/people/${ZOE}/set-up`],
    ['no-consent', /agreement is missing/i, `/people/${ZOE}/set-up`],
    ['no-letters-here', /no letters yet for where/i, undefined],
    ['no-mailbox', /No mailbox is connected/, `/people/${ZOE}/set-up#your-mailbox`],
    ['mailbox-refused', /no longer accepts/, `/people/${ZOE}/set-up#your-mailbox`],
    [
      'mailbox-not-ready',
      /does not work yet.*until its test/,
      `/people/${ZOE}/set-up#your-mailbox`,
    ],
    ['reconnect-mailbox', /has to be connected again/, `/people/${ZOE}/set-up#your-mailbox`],
    ['open-question', /Did these letters go/, `/people/${ZOE}/letters`],
    ['mailbox-stops-reading', /stops the look for replies.*RECORD-01/, undefined],
  ])('says it and leads to the way to fix it: %s', async (stuck, says, href) => {
    await openApp(`/people/${ZOE}`, work({ stuck }));
    const [note] = screen
      .getAllByRole('status')
      .filter(({ textContent }) => says.test(textContent));
    if (note === undefined) throw new Error('Nothing says so');
    const links = within(note).queryAllByRole('link');
    expect(links.map((link) => link.getAttribute('href'))).toEqual(
      href === undefined ? [] : [href],
    );
  });

  it('[record-size-warning] says when the history gets very large, and whom to tell, also to somebody who only looks', async () => {
    const pretend = new PretendServer();
    const ben = pretend.world.of(BEN);
    ben.work = { isHistoryLarge: true };
    ben.person.mayDo = 'view';
    const { unmount } = await openApp(`/people/${BEN}`, pretend);
    const says = /getting very large \(RECORD-03\).*Nothing has stopped.*Tell your admin/;
    expect(document.body).toHaveTextContent(says);
    unmount();
    // Then the work has stopped, and the page says that.
    await openApp(`/people/${ZOE}`, work({ isHistoryLarge: true, stuck: 'on-hold' }));
    expect(document.body).not.toHaveTextContent('RECORD-03');
  });

  it('offers a helper no fix that only the owner can do', async () => {
    const pretend = new PretendServer();
    pretend.world.of(BEN).work = { stuck: 'no-consent' };
    await openApp(`/people/${BEN}`, pretend);
    expect(document.body).toHaveTextContent('Only whoever added Ben Example can agree.');
    expect(screen.queryByRole('link', { name: 'Read it and agree' })).toBeNull();
  });

  it.each<[RecordProblem, RegExp]>([
    ['cut-off', /was interrupted in the middle of its work/],
    ['older', /An earlier version of the requests was put back/],
    ['lost', /The requests cannot be found right now/],
    ['other', /not as Unlisted left them/],
    ['unknown', /not as Unlisted left them/],
    ['damaged', /not as Unlisted left them/],
  ])('says in plain words why the work is on hold: %s', async (why, says) => {
    const hold = { why, since: '2026-12-31T08:12:00.000Z', adminsWereTold: true };
    await openApp(`/people/${ZOE}`, work({ stuck: 'on-hold', hold }));
    const page = document.body;
    expect(page).toHaveTextContent(/The work for these requests is on hold since today, \d/);
    expect(page).toHaveTextContent(says);
    expect(page).toHaveTextContent('no letter goes and no replies are read');
    expect(page).toHaveTextContent('Your admin has been told.');
  });

  it('asks to tell an admin where nobody has, and leaves out a time that nobody knows', async () => {
    const hold = { why: 'cut-off', since: undefined, adminsWereTold: false } as const;
    await openApp(`/people/${ZOE}`, work({ stuck: 'on-hold', hold }));
    expect(document.body).toHaveTextContent('Please tell your admin.');
    expect(document.body).toHaveTextContent(/The work for these requests is on hold\s*Unlisted/);
  });
});

describe('[overview] somebody who chose to send every letter by hand', () => {
  const byHand = (more: Parameters<typeof work>[0] = {}) => {
    const pretend = work({ sendsByHand: true, ...more });
    const of = pretend.world.of(ZOE);
    of.sendsByHand = true;
    of.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
    return pretend;
  };
  const main = () => screen.getByRole('main');
  const CALM = /You send every letter yourself, so Unlisted reads no replies/;

  it('is not warned about a mailbox, and reads what does not happen and how to change it', async () => {
    await openApp(`/people/${ZOE}`, byHand());
    expect(main()).not.toHaveTextContent(/No mailbox is connected/);
    expect(screen.queryByRole('link', { name: 'Connect a mailbox' })).toBeNull();
    expect(main()).toHaveTextContent(CALM);
    expect(main()).toHaveTextContent(
      'Otherwise Unlisted writes a reminder after some weeks, which you send too.',
    );
    expect(within(main()).getByRole('link', { name: 'Change how letters go' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/set-up#your-mailbox`,
    );
    // What there is to do is all there.
    expect(things()).toHaveLength(6);
  });

  it('is offered no look for replies, and hears nothing of one that failed before', async () => {
    const pretend = byHand();
    pretend.world.of(ZOE).runs = [
      { ...run('run-9', 'read_replies'), state: 'failed', outcome: 'No mailbox.' },
    ];
    await openApp(`/people/${ZOE}`, pretend);
    expect(screen.queryByRole('button', { name: 'Check now' })).toBeNull();
    expect(main()).not.toHaveTextContent('No mailbox.');
  });

  it('still sees everything else that stops the work', async () => {
    await openApp(`/people/${ZOE}`, byHand({ stuck: 'no-consent', damaged: 2 }));
    expect(main()).toHaveTextContent(/agreement is missing/i);
    expect(main()).toHaveTextContent('2 requests cannot be read');
    expect(main()).toHaveTextContent(CALM);
  });

  it('is promised no replies before the first letter, and reminders that they send too', async () => {
    const pretend = byHand();
    pretend.world.of(ZOE).requests = [];
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('What happens then', 2)).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('Unlisted reads the replies');
    expect(main()).toHaveTextContent(
      'a reminder is written after some weeks. You check it, and send',
    );
    expect(main()).toHaveTextContent('You send them from your own mail');
  });

  it('is the owner, and a helper reads the same without the way to change it', async () => {
    const pretend = byHand();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    await openApp(`/people/${ZOE}`, pretend);
    expect(main()).toHaveTextContent('Every letter is sent by hand here, so Unlisted reads no');
    expect(screen.queryByRole('link', { name: 'Change how letters go' })).toBeNull();
    expect(main()).toHaveTextContent('Only whoever added Zoe Example can change that.');
  });

  it('is nobody who has not chosen it: the page says nothing of it', async () => {
    await openApp(`/people/${ZOE}`);
    expect(main()).not.toHaveTextContent(CALM);
  });
});

describe('[dashboard] for others', () => {
  it('shows somebody who may only look everything, and asks nothing of them', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(`/people/${ZOE}`, pretend);
    expect(heading('The requests of Zoe Example')).toHaveFocus();
    expect(document.body).toHaveTextContent('You can look at everything, and change nothing.');
    expect(screen.queryByRole('list', { name: 'To do' })).toBeNull();
    expect(screen.queryByText(/still being built/)).toBeNull();
    expect(screen.getByRole('link', { name: /5 wait for somebody/ })).toBeInTheDocument();
  });

  it('[isolation-rule-1] asks nothing about somebody whom the account cannot see', async () => {
    const { asked } = await openApp('/people/somebody-else/req-00000001');
    expect(heading('This page does not exist')).toBeInTheDocument();
    expect(asked.some(({ url }) => url.includes('somebody-else'))).toBe(false);
  });

  it('is no page for any other address below it', async () => {
    await openApp(`/people/${ZOE}/something`);
    expect(heading('This page does not exist')).toBeInTheDocument();
  });
});

describe('[accessibility] the overview on a phone', () => {
  it('shows the list first, then what was chosen with a way back', async () => {
    setNarrow(true);
    const { asked } = await openApp(`/people/${ZOE}`);
    expect(heading('6 things to do')).toBeVisible();
    // Nothing is loaded that nobody sees.
    expect(asked.some(({ url }) => url.includes('/requests/'))).toBe(false);
    await press(/Read a reply from/);
    expect(heading('Test Address Book')).toHaveFocus();
    expect(screen.queryByRole('heading', { name: '6 things to do' })).toBeNull();
    fireEvent.click(within(pane()).getByRole('link', { name: 'Back to Overview' }));
    await settled();
    expect(heading('6 things to do')).toHaveFocus();
  });
});

describe('[dashboard] [add-answer] [form] the company beside the list, while nobody has chosen one', () => {
  const company = () => within(pane()).getByRole('heading', { level: 2 }).textContent;
  const inPane = () => within(pane());
  const pressIn = async (name: string | RegExp) => {
    fireEvent.click(inPane().getByRole('button', { name }));
    await settled();
  };
  const field = () => inPane().getByRole('textbox', { name: 'What they wrote or said' });
  const typed = async (text: string) => {
    await pressIn('Add an answer');
    fireEvent.change(field(), { target: { value: text } });
  };
  /** Opens the overview of somebody for whom only these wait, the first one on top. */
  const only = async (...which: readonly number[]) => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.filter((_, at) => which.includes(at));
    const opened = await openApp(`/people/${ZOE}`, pretend);
    return { ...opened, of };
  };
  /** Two companies with a form, and nothing else to do. */
  const twoForms = async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.flatMap((one, at) =>
      at === 2 ? [one, { ...one, ref: refOf(90), company: 'Second Form Example' }] : [],
    );
    return { ...(await openApp(`/people/${ZOE}`, pretend)), of };
  };
  const back = async () => {
    await act(async () => {
      const moved = new Promise((resolve) => {
        window.addEventListener('popstate', resolve, { once: true });
      });
      window.history.back();
      await moved;
    });
    await settled();
  };

  it.each(['I submitted it', 'It asks for my ID', 'It does not work'])(
    'stays after "%s", so that no second press is about another form',
    async (name) => {
      const { changes } = await twoForms();
      expect(company()).toBe('Made-up Data');
      await pressIn(name);
      expect(company()).toBe('Made-up Data');
      expect(inPane().queryByRole('button', { name })).toBeNull();
      expect(changes()).toHaveLength(1);
      expect(things()).toContainEqual(
        expect.stringContaining('Fill in the form of Second Form Example'),
      );
      expect(window.location.pathname).toBe(`/people/${ZOE}`);
    },
  );

  it('stays after its reply is marked as read', async () => {
    await only(5, 2);
    expect(company()).toBe('Test Address Book');
    await pressIn('Mark as read');
    expect(company()).toBe('Test Address Book');
    expect(screen.getByText('Marked as read')).toBeVisible();
    expect(things()).toEqual([expect.stringContaining('Fill in the form of')]);
  });

  it('stays after somebody sent its letter themselves', async () => {
    const { of } = await only(1, 9);
    of.takesLong = true;
    expect(company()).toBe('Sample Directory');
    await pressIn('I sent it');
    of.requests = of.requests.map((one) =>
      one.ref === refOf(1) ? { ...one, toDo: undefined, waiting: [] } : one,
    );
    of.finishWork?.();
    vi.advanceTimersByTime(1000);
    await settled();
    expect(things()).toEqual([expect.stringContaining('Look at Unknown Example')]);
    expect(company()).toBe('Sample Directory');
    expect(screen.getByText('Letter to Sample Directory sent by you')).toBeVisible();
  });

  it('stays after an answer, with what it was taken to mean', async () => {
    await only(5, 2);
    await typed('Your records are deleted.');
    await pressIn('Add this answer');
    expect(company()).toBe('Test Address Book');
    expect(pane()).toHaveTextContent('The answer is noted');
    expect(pane()).toHaveTextContent('“They say it is done”');
    expect(things()).toEqual([expect.stringContaining('Fill in the form of')]);
  });

  it('stays with the words that were typed when something more urgent comes', async () => {
    // A letter went to the second one, so "Check now" is there.
    const { of } = await only(2, 10);
    await typed('By post: made-up words');
    const urgent = new PretendServer().world.of(ZOE).requests[0];
    if (urgent === undefined) throw new Error('There is no such request');
    of.requests = [urgent, ...of.requests];
    of.letters = [waitingLetter(0)];
    const list = screen.getByRole('list', { name: 'To do' }).closest<HTMLElement>('.ui-list');
    if (list === null) throw new Error('There is no list');
    fireEvent.click(within(list).getByRole('button', { name: 'Check now' }));
    await settled();
    expect(things()[0]).toContain('Check the letter to');
    expect(company()).toBe('Made-up Data');
    expect(field()).toHaveValue('By post: made-up words');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('stays with the words that were typed when the window gets narrow for a while', async () => {
    await only(2);
    await typed('By post: made-up words');
    act(() => {
      setNarrow(true);
    });
    act(() => {
      setNarrow(false);
    });
    expect(field()).toHaveValue('By post: made-up words');
  });

  it('goes when somebody chooses another one, and the way back leads to what comes first then', async () => {
    await twoForms();
    await pressIn('I submitted it');
    await press(/Fill in the form of Second/);
    expect(company()).toBe('Second Form Example');
    expect(window.location.pathname).toBe(`/people/${ZOE}/${refOf(90)}`);
    await pressIn('It does not work');
    expect(company()).toBe('Second Form Example');
    await back();
    expect(window.location.pathname).toBe(`/people/${ZOE}`);
    expect(company()).toBe('Second Form Example');
  });
});
