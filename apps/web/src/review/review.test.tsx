import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ErrorAnswer,
  Refusal,
  RefusedLetter,
  SendingEnded,
  SendStop,
  WaitingLetterAnswer,
  WhyNotSend,
} from '@unlisted/core';
import { WHAT_HAPPENED } from '../navigation/people.js';
import { ENDS, stoppedBy } from '../server/pretend/made-up-sends.js';
import { giveLetters } from '../server/pretend/many-requests.js';
import { openApp, settled, type OpenedApp } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, nameOf, refOf, run, type PersonWorld } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { texts } from './texts.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const page = (person = ZOE) => `/people/${person}/letters`;
const COMPANY = {
  answer: 'Amberfield People Search',
  reminder: 'Birchfield Records',
  other: 'Cedarfield Directory',
  first: 'Doverfield Lists',
  fifth: 'Elmfield Lookup',
};

/** Zoe with so many letters: an answer, two reminders, and first letters. */
function withLetters(count = 12, change: (of: PersonWorld) => void = () => undefined) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  giveLetters(of, count);
  change(of);
  return { pretend, of };
}

const main = () => screen.getByRole('main');
const heading = (name: string | RegExp, level = 1) => screen.getByRole('heading', { name, level });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const press = async (name: string | RegExp) => {
  fireEvent.click(button(name));
  await settled();
};
const follow = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('link', { name }));
  await settled();
};
const dialog = () => within(screen.getByRole('dialog'));
const answer = async (name: string | RegExp) => {
  fireEvent.click(dialog().getByRole('button', { name }));
  await settled();
};
const later = async (seconds = 1) => {
  for (let at = 0; at < seconds; at += 1) {
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    await settled();
  }
};
const rows = (group: string | RegExp) =>
  within(screen.getByRole('region', { name: group }))
    .getAllByRole('listitem')
    .map((item) => item.textContent.replace(/\s+/g, ' ').trim());
const setAside = async (company: string) => {
  await follow(new RegExp(`^${company}`));
  await press('Set this one aside');
  await answer('Set aside');
};
/** Presses "Send" and says yes, and waits until it has ended. */
const send = async () => {
  await press(/^Send .*…$/);
  await answer(/^Send/);
  await later(2);
};
const sentBody = (app: OpenedApp, at = -1) =>
  app
    .changes()
    .filter(({ url }) => url.endsWith('/letters/send'))
    .at(at)?.body as
    | {
        readonly letters: readonly { readonly ref: string; readonly mayArriveTwice?: boolean }[];
        readonly setAside: readonly { readonly ref: string }[];
        readonly sendAllTheSame?: boolean;
      }
    | undefined;
const sends = (app: OpenedApp) =>
  app.changes().filter(({ url }) => url.endsWith('/letters/send')).length;

describe('[review-approve] the letters that wait', () => {
  it('are all there with company, address, law and full text, and the button has the true number', async () => {
    const { pretend, of } = withLetters();
    await openApp(page(), pretend);
    expect(heading('12 letters to check')).toHaveFocus();
    expect(rows(/^Answer/)).toEqual([COMPANY.answer]);
    expect(rows(/^Reminders/)).toEqual([COMPANY.reminder, COMPANY.other]);
    expect(rows(/^First letters/)).toHaveLength(9);
    expect(button('Send all 12 letters…')).toBeEnabled();
    for (const { company, law, subject, text, to } of of.letters) {
      await follow(new RegExp(`^${company}`));
      const pane = screen.getByRole('region', { name: 'The letter' });
      expect(within(pane).getByRole('heading', { level: 2 })).toHaveTextContent(company);
      expect(law).toBeDefined();
      for (const fact of [to, subject, law ?? '']) expect(pane).toHaveTextContent(fact);
      const flat = (words: string) => words.replace(/\s+/g, '');
      expect(flat(within(pane).getByRole('article').textContent)).toContain(flat(text));
    }
  });

  it('are all there when there are 700, and no press sends more than was shown', async () => {
    const { pretend } = withLetters(700);
    await openApp(page(), pretend);
    expect(heading('700 letters to check')).toBeInTheDocument();
    expect(rows(/^First letters/)).toHaveLength(697);
    // The most for one day.
    expect(button('Send 50 letters…')).toBeEnabled();
    expect(main()).toHaveTextContent('650 first letters wait for another day');
    await press('Send 50 letters…');
    expect(dialog().getByRole('button', { name: 'Send 50 letters to 50 companies' })).toBeEnabled();
    expect(screen.getByRole('dialog')).toHaveTextContent('47 companies get these details');
    expect(screen.getByRole('dialog')).toHaveTextContent('Some of them may have had no details');
  });

  it('says that all of them go together only when that is so', async () => {
    const { pretend, of } = withLetters(40, (one) => {
      one.today = { limit: 50, left: 4, isOneMoreUsed: false };
    });
    const first = await openApp(page(), pretend);
    expect(main()).not.toHaveTextContent('All of them go together');
    expect(main()).toHaveTextContent('Not all of them can go today. Set aside the ones');
    first.unmount();
    of.today = { limit: 50, left: 0, isOneMoreUsed: true };
    const second = await openApp(page(), pretend);
    expect(main()).not.toHaveTextContent(/All of them go together|Not all of them can go today/);
    second.unmount();
    delete of.today;
    const third = await openApp(page(), pretend);
    expect(main()).toHaveTextContent('All of them go together. Set aside the ones');
    third.unmount();
    // Somebody without a mailbox sends each of them alone.
    of.whyNotSend = 'no-mailbox';
    const fourth = await openApp(page(), pretend);
    expect(main()).not.toHaveTextContent('go together');
    fourth.unmount();
    delete of.whyNotSend;
    of.letters = of.letters.slice(0, 1);
    await openApp(page(), pretend);
    expect(main()).toHaveTextContent('Read it, and set it aside if it should not go.');
    expect(main()).not.toHaveTextContent('All of them');
  });

  it('says of one company that it learns something new, and not of some of them', async () => {
    const { pretend } = withLetters(4);
    await openApp(page(), pretend);
    await press('Send all 4 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      '1 company gets these details for the first time. It may have had no details until now.',
    );
  });

  it('says so when the day has no room, and offers no press', async () => {
    const today = { limit: 50, left: 0, isOneMoreUsed: true };
    const { pretend } = withLetters(12, (of) => {
      of.today = today;
      of.letters = of.letters.slice(3);
    });
    await openApp(page(), pretend);
    expect(main()).toHaveTextContent('Nothing more can go today');
    expect(button(/^Send/)).toBeDisabled();
  });

  it('show what they wrote above an answer, and mark what a letter tells', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    const words = screen.getByRole('region', { name: 'What they wrote on 28 December' });
    expect(words).toHaveTextContent('Please send us your date of birth');
    const marks = () => [...document.querySelectorAll('mark')].map((mark) => mark.textContent);
    expect(marks()).toContain('Zoe Example');
    expect(marks()).toContain('zoe@example.org');
    fireEvent.click(screen.getByRole('switch', { name: 'Mark what it says about you' }));
    expect(marks()).toEqual([]);
  });

  it('say whom they are about to somebody who is not that person', async () => {
    const { pretend, of } = withLetters();
    of.person.mayDo = 'manage';
    await openApp(page(), pretend);
    expect(
      screen.getByRole('switch', { name: 'Mark what it says about the person' }),
    ).toBeVisible();
    expect(main()).not.toHaveTextContent('where you live');
    expect(main()).not.toHaveTextContent('about you');
  });

  it('go one by one with the two buttons, which keep the focus', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    fireEvent.click(button('Next letter'));
    await settled();
    expect(heading(`Reminder to ${COMPANY.reminder}`, 2)).toBeInTheDocument();
    expect(button('Next letter')).toHaveFocus();
    expect(main()).toHaveTextContent('2 of 12');
    fireEvent.click(button('Letter before'));
    fireEvent.click(button('Letter before'));
    await settled();
    expect(main()).toHaveTextContent('12 of 12');
  });

  it('have those that nobody sends from here apart, with the way to their steps', async () => {
    await openApp(page());
    expect(heading('3 letters to check')).toBeInTheDocument();
    expect(rows(/You send these yourself/)).toEqual(['Sample Directory First letter']);
    await follow(/^Sample Directory/);
    expect(heading('First letter to Sample Directory', 2)).toBeInTheDocument();
    expect(window.location.pathname).toBe(`${page()}/by-hand/${refOf(1)}`);
  });
});

describe('[status-mapping] letters that the removal tool has no checked way for', () => {
  /** The two first letters that come last. */
  const without = (count = 12, left = 2) =>
    withLetters(count, (of) => {
      of.letters = of.letters.map((letter, at) =>
        at < count - left ? letter : { ...letter, notCovered: true },
      );
    });

  it('stand apart, are counted with none that go, and lead to their company', async () => {
    const { pretend, of } = without();
    await openApp(page(), pretend);
    expect(heading('10 letters to check')).toBeInTheDocument();
    expect(rows(/^First letters/)).toHaveLength(7);
    const [one, two] = of.letters.slice(-2);
    const apart = rows(/^These do not go now/);
    expect(apart).toEqual([
      `${one?.company ?? ''} First letter`,
      `${two?.company ?? ''} First letter`,
    ]);
    expect(main()).toHaveTextContent(
      'has no checked way to reach these companies for this place, or at the address that they gave',
    );
    expect(
      screen.getAllByRole('link', { name: 'Check and send 10 letters' })[0],
    ).toBeInTheDocument();
    await follow(new RegExp(`^${one?.company ?? ''}`));
    expect(window.location.pathname).toBe(`/people/${ZOE}/${one?.ref ?? ''}`);
  });

  it('say on the page of their company that they do not go', async () => {
    const pretend = new PretendServer();
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((request) => ({
      ...request,
      waiting: request.waiting.map((letter) => ({ ...letter, notCovered: true })),
    }));
    await openApp(`/people/${ZOE}/${of.letters[0]?.ref ?? ''}`, pretend);
    expect(main()).toHaveTextContent('Written. The removal tool does not send it now');
  });

  it('are approved with the others, and are still there after the send', async () => {
    const { pretend, of } = without();
    const app = await openApp(page(), pretend);
    await press('Send all 10 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      '2 more letters wait for companies that the removal tool has no checked way to reach. You approve them too, for this send only: they go if it gets a way before then. If not, they stay here, and none goes later without another approval.',
    );
    await answer(/^Send/);
    await later(2);
    // All that wait, because the tool can find a way until then.
    expect(sentBody(app)?.letters).toHaveLength(12);
    expect(of.letters.map(({ notCovered }) => notCovered)).toEqual([true, true]);
  });

  it('are not approved when they go only by hand', async () => {
    const { pretend, of } = without();
    of.letters = of.letters.map((letter) =>
      letter.ref === of.letters.at(-1)?.ref ? { ...letter, byHandOnly: true } : letter,
    );
    const app = await openApp(page(), pretend);
    expect(rows(/^These do not go now/)).toHaveLength(1);
    await press('Send all 10 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent('1 more letter waits for a company');
    await answer(/^Send/);
    await later(2);
    expect(sentBody(app)?.letters).toHaveLength(11);
  });

  it('leave nothing to send when they are the only ones', async () => {
    const { pretend } = without(4, 4);
    await openApp(page(), pretend);
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    expect(rows(/^These do not go now/)).toHaveLength(4);
  });
});

describe('[review-approve] a reminder to a company that did answer', () => {
  const answered = (...companies: readonly string[]) =>
    withLetters(12, (of) => {
      of.letters = of.letters.map((letter) =>
        companies.includes(letter.company)
          ? { ...letter, answeredUnclearly: { at: '2026-12-12T10:00:00.000Z' } }
          : letter,
      );
    });
  const SAYS =
    'did answer, on 12 December. Read the answer, and check whether the reminder is still right.';

  it('says so beside the letter, with the way to the answer and to set it aside', async () => {
    const { pretend } = answered(COMPANY.reminder);
    await openApp(page(), pretend);
    await follow(new RegExp(`^${COMPANY.reminder}`));
    expect(main()).toHaveTextContent(`This company ${SAYS}`);
    expect(button('Set this one aside')).toBeEnabled();
    expect(screen.getByRole('link', { name: 'Read the answer' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/${refOf(1)}`,
    );
    await follow(new RegExp(`^${COMPANY.other}`));
    expect(main()).not.toHaveTextContent(/did answer/);
    expect(screen.queryByRole('link', { name: 'Read the answer' })).toBeNull();
  });

  it('says so in the last question, and sends it all the same after a yes', async () => {
    const { pretend, of } = answered(COMPANY.reminder);
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    const question = screen.getByRole('dialog');
    expect(question).toHaveTextContent(`${COMPANY.reminder} ${SAYS}`);
    expect(question).not.toHaveTextContent(`${COMPANY.other} did answer`);
    const all = of.letters.length;
    await answer(/^Send/);
    expect(sentBody(app)?.letters).toHaveLength(all);
  });

  it('names each of several, and none that is set aside', async () => {
    const { pretend } = answered(COMPANY.reminder, COMPANY.other);
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      `${COMPANY.reminder} did answer, on 12 December. ${COMPANY.other} did answer, on 12 December. ` +
        'Read the answers, and check whether the reminders are still right.',
    );
    await answer('Go back');
    await setAside(COMPANY.reminder);
    await press(/^Send .*…$/);
    expect(screen.getByRole('dialog')).not.toHaveTextContent(`${COMPANY.reminder} did answer`);
    expect(screen.getByRole('dialog')).toHaveTextContent(`${COMPANY.other} ${SAYS}`);
  });

  it('names five at most, and says how many more did', async () => {
    const { pretend } = withLetters(12, (of) => {
      of.letters = of.letters.map((letter, index) =>
        index < 7
          ? { ...letter, kind: 'reminder', answeredUnclearly: { at: '2026-12-12T10:00:00.000Z' } }
          : letter,
      );
    });
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    const said = screen.getByRole('dialog').textContent;
    expect(said.match(/did answer, on 12 December/g)).toHaveLength(5);
    expect(said).toContain('So did 2 more.');
  });

  it('asks nothing about it when no company has answered like that', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/did answer/i);
  });
});

describe('[review-approve] a letter that goes again, to a new address', () => {
  const ADDRESS = 'privacy@new.example.org';
  /** These went before, and their companies have another address since. */
  const goingAgain = (companies: readonly string[], more: Partial<WaitingLetterAnswer> = {}) =>
    withLetters(12, (of) => {
      of.letters = of.letters.map((letter) =>
        companies.includes(letter.company)
          ? {
              ...{ ...letter, to: ADDRESS, goesAgain: { at: '2026-12-04T10:00:00.000Z' } },
              wentAlready: { at: '2026-12-04T10:00:00.000Z' },
              ...more,
            }
          : letter,
      );
    });
  const firstLetters = (of: PersonWorld) =>
    of.letters.filter(({ kind }) => kind === 'first-letter');

  it('says so in the list and beside the letter, and has no way to set it aside', async () => {
    const { pretend } = goingAgain([COMPANY.first]);
    await openApp(page(), pretend);
    expect(rows(/^First letters/)[0]).toBe(`${COMPANY.first} Goes again`);
    await follow(new RegExp(`^${COMPANY.first}`));
    expect(main()).toHaveTextContent('This letter goes again, to a new address');
    expect(main()).toHaveTextContent(
      `The request went to ${COMPANY.first} on 4 December. They have a new address since, and this letter goes there: ${ADDRESS}.`,
    );
    expect(main()).toHaveTextContent(
      'It cannot be set aside. When you send letters, this one goes',
    );
    // It is the other place that gets it.
    expect(main()).not.toHaveTextContent('they can get it twice');
    expect(screen.queryByRole('button', { name: /aside/i })).toBeNull();
    await follow(new RegExp(`^${COMPANY.fifth}`));
    expect(main()).not.toHaveTextContent(/goes again/);
    expect(button('Set this one aside')).toBeEnabled();
  });

  it('offers no way either when somebody had set it aside before, and that did not work', async () => {
    const { pretend } = goingAgain([COMPANY.first], { didNotWork: 'set-aside' });
    await openApp(page(), pretend);
    await follow(new RegExp(`^${COMPANY.first}`));
    expect(main()).toHaveTextContent('It was not set aside');
    expect(screen.queryByRole('button', { name: /aside/i })).toBeNull();
  });

  it('is named in the last question with its address, and not as news for the company', async () => {
    const { pretend, of } = goingAgain([COMPANY.first]);
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    const question = screen.getByRole('dialog');
    expect(question).toHaveTextContent(
      `The request went to ${COMPANY.first} before. This letter goes to their new address, ${ADDRESS}.`,
    );
    expect(question).toHaveTextContent(
      `${String(firstLetters(of).length - 1)} companies get these`,
    );
    expect(question).not.toHaveTextContent('Perhaps twice');
    await answer(/^Send/);
    expect(sentBody(app)?.letters).toHaveLength(12);
    expect(sentBody(app)?.setAside).toEqual([]);
  });

  it('names five at most, and says how many more there are', async () => {
    const { pretend, of } = withLetters();
    const names = firstLetters(of).map(({ company }) => company);
    const all = goingAgain(names.slice(0, 7));
    await openApp(page(), all.pretend);
    expect(pretend).toBeDefined();
    await press('Send all 12 letters…');
    const said = screen.getByRole('dialog').textContent;
    expect(said.match(/This letter goes to their new address/g)).toHaveLength(5);
    expect(said).toContain('2 letters more go to the new address of a company');
  });

  it('goes with the others when it was set aside here before it became one', async () => {
    const { pretend, of } = withLetters();
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.first);
    expect(button('Send 11 letters…')).toBeEnabled();
    of.letters = of.letters.map((letter) =>
      letter.company === COMPANY.first
        ? { ...letter, goesAgain: { at: '2026-12-04T10:00:00.000Z' } }
        : letter,
    );
    await press('Send 11 letters…');
    await answer(/^Send/);
    // The server refused that, and the page has looked again.
    expect(sends(app)).toBe(1);
    expect(of.sending.state).toBe('none');
    expect(rows(/^First letters/)[0]).toBe(`${COMPANY.first} Goes again`);
    expect(button('Send all 12 letters…')).toBeEnabled();
  });
});

describe('[review-approve] leaving one out', () => {
  it('asks first, and says that the company is not written to from then on', async () => {
    const { pretend } = withLetters();
    const app = await openApp(page(), pretend);
    await follow(COMPANY.first);
    await press('Set this one aside');
    expect(screen.getByRole('dialog', { name: /Set aside the first letter to/ })).toHaveTextContent(
      `Unlisted does not write to ${COMPANY.first} from then on.`,
    );
    await answer('Go back');
    expect(button('Send all 12 letters…')).toBeInTheDocument();
    await press('Set this one aside');
    await answer('Set aside');
    expect(screen.getByRole('link', { name: `${COMPANY.first} Set aside` })).toBeInTheDocument();
    expect(button('Send 11 letters…')).toBeInTheDocument();
    expect(main()).toHaveTextContent('1 letter is set aside.');
    // Nothing is final before "Send".
    expect(app.changes()).toEqual([]);
    await press('Put it back');
    expect(button('Send all 12 letters…')).toBeInTheDocument();
  });

  it.each([
    [COMPANY.answer, 'gets no answer. The request stays open'],
    [COMPANY.reminder, 'gets no reminder until you undo that, on the page of this company.'],
  ])('says what it means for %s', async (company, says) => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    await follow(company);
    await press('Set this one aside');
    expect(screen.getByRole('dialog')).toHaveTextContent(`${company} ${says}`);
  });

  it('leaves nothing to send when all are out', async () => {
    const { pretend } = withLetters(1);
    await openApp(page(), pretend);
    await setAside(COMPANY.answer);
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
  });

  it('can be done for every letter, at once and without a send', async () => {
    const { pretend, of } = withLetters(2);
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.answer);
    expect(screen.queryByRole('button', { name: /^Set all/ })).toBeNull();
    await setAside(COMPANY.reminder);
    expect(main()).toHaveTextContent('All 2 letters are set aside.');
    expect(main()).toHaveTextContent('this is not saved yet');
    expect(app.changes()).toEqual([]);
    await press('Set all 2 aside…');
    expect(screen.getByRole('dialog')).toHaveTextContent('This is done at once');
    await answer('Set aside 2 letters');
    await later();
    expect(app.changes().map(({ url }) => url)).toEqual([
      expect.stringContaining('/letters/set-aside'),
    ]);
    expect(of.letters).toEqual([]);
    expect(heading('No letters to check')).toBeInTheDocument();
    expect(main()).toHaveTextContent(`${COMPANY.answer}, ${COMPANY.reminder} are set aside.`);
  });

  it('says so when they could not be set aside, and offers it again', async () => {
    const { pretend, of } = withLetters(1);
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.answer);
    of.cannotAct = true;
    await press('Set it aside…');
    await answer('Set aside 1 letter');
    await later();
    expect(screen.getAllByRole('alert')[0]).toHaveTextContent('It was not set aside');
    expect(screen.getAllByRole('button', { name: 'Set it aside…' })[0]).toBeEnabled();
    expect(sends(app)).toBe(0);
  });

  it.each([
    ['no-mailbox', true],
    ['on-hold', false],
    ['open-question', false],
  ] as const)('can be done where the server does it: %s', async (why, isThere) => {
    const { pretend } = withLetters(1, (of) => {
      of.whyNotSend = why;
    });
    await openApp(page(), pretend);
    await setAside(COMPANY.answer);
    expect(main()).toHaveTextContent(texts.why[why]);
    expect(screen.queryAllByRole('button', { name: 'Set it aside…' })).toHaveLength(
      isThere ? 1 : 0,
    );
  });

  /** Somebody changes the details in another window, and the letter to this company says so. */
  const reword = (of: PersonWorld, company: string) => {
    of.letters = of.letters.map((letter) =>
      letter.company === company
        ? { ...letter, text: 'Other words.', fingerprint: `newer than ${letter.fingerprint}` }
        : letter,
    );
    of.listVersion += 1;
  };

  it('stays so when the letter says something else, and the page says that', async () => {
    const { pretend, of } = withLetters(4);
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.reminder);
    reword(of, COMPANY.reminder);
    await press('Send 3 letters…');
    await answer(/^Send/);
    // The other one stands beside the letter.
    const [alert] = screen.getAllByRole('alert');
    expect(alert).toHaveTextContent(
      `One that you set aside says something else now: the reminder to ${COMPANY.reminder}.`,
    );
    expect(alert).not.toHaveTextContent('A new letter was written');
    expect(
      screen.getByRole('link', { name: `${COMPANY.reminder} Set aside, new text` }),
    ).toBeInTheDocument();
    expect(main()).toHaveTextContent('It says something else since you set it aside.');
    expect(button('Put it back')).toBeEnabled();
    expect(main()).toHaveTextContent('Read it, and decide again.');
    await press('Send 3 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent('It still does not go.');
    await answer('Send 3 letters to 3 companies');
    expect(sentBody(app)?.letters.map(({ ref }) => ref)).toEqual([refOf(0), refOf(2), refOf(3)]);
    expect(sentBody(app)?.setAside).toEqual([
      expect.objectContaining({ ref: refOf(1), fingerprint: 'newer than letter-1' }),
    ]);
  });

  it('stays so too when the page has looked again by itself', async () => {
    const { pretend, of } = withLetters(4, (one) => {
      one.runs = [{ ...run('run-1', 'act'), state: 'running' }];
    });
    await openApp(page(), pretend);
    await setAside(COMPANY.reminder);
    reword(of, COMPANY.reminder);
    of.runs = [run('run-1', 'act')];
    await later();
    expect(button('Send 3 letters…')).toBeEnabled();
    expect(main()).toHaveTextContent('It says something else since you set it aside.');
  });

  it('is over once it is done, so a later letter to that company is a new one', async () => {
    const { pretend, of } = withLetters(4);
    const [, reminder] = of.letters;
    of.sendEnds = (letters) => ({
      went: letters.slice(0, 2).map(nameOf),
      stillWait: letters.slice(2).map(nameOf),
    });
    await openApp(page(), pretend);
    await setAside(COMPANY.reminder);
    await send();
    if (reminder === undefined) throw new Error('No letter');
    of.letters = [...of.letters, { ...reminder, fingerprint: 'the next one' }];
    of.listVersion += 1;
    await press('Check the 1 letter that waits');
    await press('Send 1 letter…');
    await answer(/^Send/);
    expect(button('Send all 2 letters…')).toBeEnabled();
    expect(rows(/^Reminder/)).toEqual([`${COMPANY.reminder} New since you looked`]);
  });
});

describe('[accessibility] the short message of the page', () => {
  /** What a screen reader has. A part that is not shown is none of it. */
  const announced = () =>
    screen
      .getAllByRole('status')
      .filter((place) => place.className === 'ui-said')
      .map((place) => place.textContent);

  it('goes away after five seconds, and is read out once', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    expect(announced()).toEqual(['']);
    await setAside(COMPANY.first);
    expect(announced()).toEqual([`${COMPANY.first} is set aside. 11 letters go.`]);
    await later(4);
    expect(announced()).toEqual([`${COMPANY.first} is set aside. 11 letters go.`]);
    await later();
    expect(announced()).toEqual(['']);
  });

  it('goes at once when "Send" is pressed', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    await setAside(COMPANY.first);
    await press('Send 11 letters…');
    expect(main()).not.toHaveTextContent('is set aside. 11 letters go.');
    await answer('Go back');
    expect(announced()).toEqual(['']);
  });

  it('does not stay when its number is not true any more', async () => {
    const { pretend, of } = withLetters(4, (one) => {
      one.runs = [{ ...run('run-1', 'act'), state: 'running' }];
    });
    await openApp(page(), pretend);
    await setAside(COMPANY.first);
    expect(announced()).toEqual([`${COMPANY.first} is set aside. 3 letters go.`]);
    // Another letter has gone from somewhere else.
    of.letters = of.letters.slice(1);
    of.listVersion += 1;
    of.runs = [run('run-1', 'act')];
    await later();
    expect(button('Send 2 letters…')).toBeEnabled();
    expect(main()).not.toHaveTextContent('3 letters go.');
  });

  it('is shown on a phone beside the letter that is open, and stands above "Send" in the list', async () => {
    setNarrow(true);
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    await setAside(COMPANY.first);
    expect(announced()).toEqual([`${COMPANY.first} is set aside. 11 letters go.`]);
    await follow(/The letters/);
    expect(announced()).toEqual([`${COMPANY.first} is set aside. 11 letters go.`]);
    // The style sheet puts it above whatever comes next.
    const place = screen.getAllByRole('status').find((one) => one.className === 'ui-said');
    expect(place?.nextElementSibling).toContainElement(button(/^Send/));
  });

  it('comes into a place that was there before, also when the last letter is gone', async () => {
    const { pretend } = withLetters(1);
    await openApp(page(), pretend);
    const place = document.querySelector('.ui-said');
    await setAside(COMPANY.answer);
    await press('Set it aside…');
    await answer('Set aside 1 letter');
    await later();
    expect(heading('No letters to check')).toBeInTheDocument();
    expect(place).toBeInTheDocument();
    expect(place).toHaveTextContent(`${COMPANY.answer} is set aside.`);
  });
});

describe('[review-approve] sending', () => {
  it('asks once more, with how many go to how many companies, and sends exactly what was shown', async () => {
    const { pretend, of } = withLetters();
    const [shown, version] = [of.letters, of.listVersion];
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.first);
    await setAside(COMPANY.reminder);
    await press('Send 10 letters…');
    const question = screen.getByRole('dialog', { name: 'Send 10 letters in Zoe Example’s name?' });
    for (const says of [
      '1 answer, 1 reminder and 8 first letters, to 10 companies, from zoe@example.org.',
      '8 companies get these details for the first time.',
      `${COMPANY.reminder} gets no reminder until you undo that. Unlisted does not write to ${COMPANY.first} from now on.`,
      'nobody can stop it, and no letter can be called back.',
    ]) {
      expect(question).toHaveTextContent(says);
    }
    expect(app.changes()).toEqual([]);
    await answer('Send 10 letters to 10 companies');
    const isOut = ({ company }: { readonly company: string }) =>
      company === COMPANY.first || company === COMPANY.reminder;
    const asShown = ({ ref, followUp, fingerprint }: (typeof shown)[number]) => ({
      ref,
      ...(followUp === undefined ? {} : { followUp }),
      fingerprint,
    });
    const body = sentBody(app);
    expect(body).toMatchObject({ listVersion: String(version) });
    expect(body?.letters).toEqual(shown.filter((one) => !isOut(one)).map(asShown));
    expect(body?.setAside).toEqual(shown.filter(isOut).map(asShown));
    expect(body).not.toHaveProperty('sendAllTheSame');
  });

  it('says of one that went before that it may arrive twice', async () => {
    const { pretend } = withLetters(12, (of) => {
      of.letters = of.letters.map((letter) =>
        letter.company === COMPANY.first
          ? { ...letter, wentAlready: { at: '2026-12-20T10:00:00.000Z' } }
          : letter,
      );
    });
    await openApp(page(), pretend);
    expect(screen.getByRole('link', { name: `${COMPANY.first} Went before` })).toBeInTheDocument();
    await follow(new RegExp(`^${COMPANY.first}`));
    // It can have been another address.
    expect(main()).toHaveTextContent('The same text went to this company on 20 December.');
    expect(main()).not.toHaveTextContent('same address');
    await press('Send all 12 letters…');
    expect(screen.getByRole('dialog')).toHaveTextContent(
      `The same text went to ${COMPANY.first} on 20 December.`,
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('8 companies get these details');
  });

  it('shows how many have gone while they go, and then what came of them', async () => {
    const { pretend, of } = withLetters();
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    of.sendEnds = (letters) => ({ went: letters.map(nameOf), stillWait: [] });
    await answer(/^Send/);
    await later(2);
    expect(heading('All 12 letters went')).toBeInTheDocument();
    expect(rows(/^Went/)).toHaveLength(12);
    expect(heading('All of them went', 2)).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('Still wait');
  });

  /** An answer, two reminders and 37 first letters, of which one can go. */
  const fourOfForty = () =>
    withLetters(40, (of) => {
      of.today = { limit: 50, left: 4, isOneMoreUsed: false };
    });

  it('counts against those that may go today, and says of the others that they wait', async () => {
    const { pretend, of } = fourOfForty();
    await openApp(page(), pretend);
    await press('Send 4 letters…');
    const going = { state: 'running', id: 'send-1', went: [], of: 4, forAnotherDay: 36 } as const;
    pretend.behave({ kind: 'answers', status: 200, body: going }, 'sendLetters');
    pretend.behave({ kind: 'answers', status: 200, body: going }, 'sending');
    await answer('Send 4 letters to 4 companies');
    expect(heading('Sending 4 letters')).toBeInTheDocument();
    expect(main()).toHaveTextContent('0 of 4 have gone');
    expect(main()).toHaveTextContent('36 letters wait for another day, and for another press');
    // It does not know which ones go, so it says of none that it has not gone yet.
    expect(main()).not.toHaveTextContent(/not yet|40/);
    expect(of.sending.state).toBe('none');
  });

  const sendFour = async (change: (of: PersonWorld) => void = () => undefined) => {
    const { pretend, of } = fourOfForty();
    const app = await openApp(page(), pretend);
    await press('Send 4 letters…');
    change(of);
    await answer('Send 4 letters to 4 companies');
    await later(2);
    return { app, of, pretend };
  };

  it('says afterwards that the others had no turn and wait, and not that they did not go', async () => {
    await sendFour();
    expect(heading('4 letters went')).toBeInTheDocument();
    expect(heading('4 letters went', 2)).toBeInTheDocument();
    expect(rows(/^Went/)).toHaveLength(4);
    expect(rows(/^Still wait/)).toHaveLength(36);
    expect(main()).toHaveTextContent(
      '36 letters were not sent yet and still wait, for another press on Send. Only so many can go in one day.',
    );
    expect(main()).not.toHaveTextContent(/did not go|of 40|every letter|All of them went/);
    expect(button('Check the 36 letters that wait')).toBeEnabled();
    expect(main()).toHaveTextContent('No more can go today, so look again on another day.');
  });

  it.each([0, 2, 500])(
    'says the same of that send when %i more can go at a later time',
    async (left) => {
      const { app, of, pretend } = await sendFour();
      const says = () =>
        [
          ...screen.getAllByRole('heading').map(({ textContent }) => textContent),
          ...rows(/^Still wait/),
          /36 letters were not sent yet.*?one day\./.exec(main().textContent)?.[0],
        ].filter((text) => text !== undefined);
      const before = says();
      app.unmount();
      of.today = { limit: 500, left, isOneMoreUsed: false };
      await openApp(page(), pretend);
      await press('What came of the last letters');
      expect(says()).toEqual(before);
    },
  );

  it('names another day only while no more can go today', async () => {
    const { app, of, pretend } = await sendFour();
    of.today = { limit: 50, left: 0, isOneMoreUsed: false };
    const open = async () => {
      app.unmount();
      cleanup();
      await openApp(page(), pretend);
      await press('What came of the last letters');
    };
    await open();
    expect(main()).toHaveTextContent(
      'Nothing happened to them. No more can go today, so look again on another day.',
    );
    // That day has come.
    of.today = { limit: 50, left: 50, isOneMoreUsed: false };
    await open();
    expect(main()).toHaveTextContent(
      'Nothing happened to them. Look again, then press Send once more.',
    );
    expect(main()).not.toHaveTextContent('another day');
  });

  it.each([0, 50])(
    'asks a helper, who cannot send them, for nothing when %i more can go',
    async (left) => {
      const { app, of, pretend } = await sendFour();
      app.unmount();
      of.person.mayDo = 'view';
      of.today = { limit: 50, left, isOneMoreUsed: false };
      await openApp(page(), pretend);
      await press('What came of the last letters');
      expect(main()).toHaveTextContent(
        'Nothing happened to them. Only whoever added this person can send them.',
      );
      expect(main()).not.toHaveTextContent(/look again|press Send/i);
    },
  );

  it('counts only what really did not go among those of today', async () => {
    const { pretend, of } = fourOfForty();
    await openApp(page(), pretend);
    await press('Send 4 letters…');
    of.sendEnds = (letters) => ({
      went: letters.slice(0, 3).map(nameOf),
      refused: letters.slice(3, 4),
      stillWait: letters.slice(4).map(nameOf),
    });
    await answer('Send 4 letters to 4 companies');
    await later(2);
    expect(heading('3 of 4 letters went')).toBeInTheDocument();
    expect(heading('One letter did not go', 2)).toBeInTheDocument();
    expect(main()).toHaveTextContent('3 letters went. Nothing is sent again by itself.');
    expect(main()).toHaveTextContent('36 letters were not sent yet and still wait');
  });

  it('counts only those that have gone, and lets nobody stop them', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.sending = {
        state: 'running',
        id: 'send-1',
        went: one.letters.slice(0, 6).map(nameOf),
        of: 12,
      };
    });
    await openApp(page(), pretend);
    expect(heading('Sending 12 letters')).toBeInTheDocument();
    const bar = screen.getByRole('progressbar', { name: 'Letters that have gone' });
    expect(bar).toHaveAttribute('aria-valuenow', '6');
    expect(main()).toHaveTextContent('6 of 12 have gone');
    expect(screen.queryByRole('button', { name: /Send|Stop/ })).toBeNull();
    of.sending = { ...of.sending, went: of.letters.slice(0, 9).map(nameOf) } as typeof of.sending;
    await later();
    expect(main()).toHaveTextContent('9 of 12 have gone');
    // Without an answer the page keeps asking, and says so.
    pretend.behave({ kind: 'no-connection' }, 'sending');
    await later();
    expect(main()).toHaveTextContent(
      'Unlisted does not answer right now. The letters may still be going, and this page looks again.',
    );
    // It knows neither whether they go on, nor how long that takes.
    expect(document.body).not.toHaveTextContent(/letters go on|They go on|The rest takes about/);
  });

  it('starts nothing twice, however often somebody presses', async () => {
    const { pretend } = withLetters();
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    const yes = dialog().getByRole('button', { name: /^Send/ });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await settled();
    expect(sends(app)).toBe(1);
  });
});

describe('[review-approve] when nothing was sent', () => {
  it('shows what is new, and never presses again by itself', async () => {
    const { pretend, of } = withLetters();
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.fifth);
    of.letters = of.letters.map((letter) =>
      letter.company === COMPANY.first
        ? { ...letter, text: 'Other words.', fingerprint: 'another' }
        : letter,
    );
    of.listVersion += 1;
    await press('Send 11 letters…');
    await answer(/^Send/);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Nothing was sent, because something changed',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(`the first letter to ${COMPANY.first}`);
    expect(
      screen.getByRole('link', { name: `${COMPANY.first} New since you looked` }),
    ).toBeInTheDocument();
    // What somebody set aside stays so.
    expect(button('Send 11 letters…')).toBeEnabled();
    await later(3);
    expect(sends(app)).toBe(1);
  });

  const refusals: readonly (readonly [NonNullable<ErrorAnswer['reason']>, RegExp])[] = [
    ['no-consent', /waiting for your OK/],
    ['open-question', /whether an earlier letter went/],
    // By the time that the page has looked again, it can be over.
    ['still-telling', /That is done now/],
    ['mailbox-not-ready', /has not passed its test/],
    ['look-failed', /a company may have answered/],
    ['nothing-to-send', /Every letter is set aside/],
    ['letters-on-their-way', /on their way right now/],
    ['unreadable', /cannot be read/],
  ];
  it.each(refusals)('has a sentence of its own for %s', async (reason, says) => {
    const { pretend } = withLetters();
    pretend.behave(
      { kind: 'refuses', refusal: { reason, details: {} } as unknown as Refusal },
      'sendLetters',
    );
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    await answer(/^Send/);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('Nothing was sent');
    expect(screen.getByRole('alert')).toHaveTextContent(says);
  });

  it('says how long to wait after too many tries', async () => {
    const { pretend } = withLetters();
    const refusal = { reason: 'wait', details: { seconds: 290 } } as unknown as Refusal;
    pretend.behave({ kind: 'refuses', refusal }, 'sendLetters');
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    await answer(/^Send/);
    expect(screen.getByRole('alert')).toHaveTextContent('Try again in 5 minutes.');
  });

  it('looks whether it began when only the answer got lost', async () => {
    const { pretend, of } = withLetters();
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    pretend.behave({ kind: 'no-connection' }, 'sendLetters');
    of.sending = { state: 'running', id: 'send-9', went: [], of: 12 };
    await answer(/^Send/);
    expect(heading('Sending 12 letters')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that nobody knows if the server does not answer that either', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    pretend.behave({ kind: 'no-connection' });
    await answer(/^Send/);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Unlisted does not know whether sending has begun',
    );
    pretend.behave({ kind: 'works' });
    await press('Look again');
    expect(button('Send all 12 letters…')).toBeInTheDocument();
  });

  it('asks about each letter that may arrive twice by itself', async () => {
    const { pretend, of } = withLetters();
    of.mayArriveTwice = of.letters.slice(1, 3).map(nameOf);
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    await answer(/^Send/);
    expect(
      screen.getByRole('dialog', { name: `Send the reminder to ${COMPANY.reminder} again?` }),
    ).toHaveTextContent('may get it twice');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('letters go.');
    expect(dialog().getByRole('button', { name: 'Leave it out' })).toBeEnabled();
    await answer('Send it, even if it arrives twice');
    expect(sends(app)).toBe(1);
    expect(
      screen.getByRole('dialog', { name: `Send the reminder to ${COMPANY.other} again?` }),
    ).toHaveTextContent('gets no reminder until you undo that');
    // This was the last question, so the answer sends the others.
    expect(screen.getByRole('dialog')).toHaveTextContent('the other 11 letters go.');
    await answer('Leave it out, and send the other 11');
    expect(sends(app)).toBe(2);
    const body = sentBody(app);
    expect(
      body?.letters.filter(({ mayArriveTwice }) => mayArriveTwice).map(({ ref }) => ref),
    ).toEqual([refOf(1)]);
    expect(body?.setAside.map(({ ref }) => ref)).toEqual([refOf(2)]);
  });

  it('sends nothing when the only letter is left out', async () => {
    const { pretend, of } = withLetters(1);
    of.mayArriveTwice = of.letters.map(nameOf);
    const app = await openApp(page(), pretend);
    await send();
    await answer('Leave it out');
    expect(sends(app)).toBe(1);
    expect(main()).toHaveTextContent('Nothing was sent');
    expect(button('Set it aside…')).toBeEnabled();
  });

  it.each(['the last question', 'the question about one'])(
    'does not say that nothing was sent when somebody goes back too late from %s',
    async (which) => {
      const { pretend, of } = withLetters();
      if (which !== 'the last question') of.mayArriveTwice = of.letters.slice(0, 1).map(nameOf);
      const app = await openApp(page(), pretend);
      await press('Send all 12 letters…');
      if (which !== 'the last question') await answer(/^Send/);
      const before = sends(app);
      fireEvent.click(dialog().getByRole('button', { name: /^Send/ }));
      fireEvent.click(dialog().getByRole('button', { name: 'Go back' }));
      expect(main()).not.toHaveTextContent('Nothing was sent');
      expect(main()).toHaveTextContent('Your press is on its way already');
      // It is too late to choose.
      expect(screen.queryByRole('button', { name: 'Set this one aside' })).toBeNull();
      await settled();
      expect(sends(app)).toBe(before + 1);
      expect(heading('All 12 letters went')).toBeInTheDocument();
    },
  );

  it('says that others were on their way when somebody was faster in another window', async () => {
    const { pretend, of } = withLetters(4);
    const app = await openApp(page(), pretend);
    await setAside(COMPANY.reminder);
    await press('Send 3 letters…');
    of.sending = {
      state: 'running',
      id: 'send-9',
      went: of.letters.slice(0, 1).map(nameOf),
      of: 4,
    };
    await answer(/^Send/);
    expect(heading('Sending 4 letters')).toBeInTheDocument();
    expect(main()).toHaveTextContent('so your press sent nothing');
    // The page knows only those that have gone, and names none that it chose itself.
    const list = screen.getByRole('list', { name: 'What happened to each' });
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(sends(app)).toBe(1);
  });

  it('says that on a phone too, where only half of the page is shown', async () => {
    setNarrow(true);
    const { pretend, of } = withLetters(4);
    await openApp(page(), pretend);
    await press('Send all 4 letters…');
    of.sending = { state: 'running', id: 'send-9', went: [], of: 4 };
    await answer(/^Send/);
    expect(main()).toHaveTextContent('so your press sent nothing');
    of.sending = {
      ...{
        state: 'ended',
        id: 'send-9',
        at: '2026-12-30T10:00:00Z',
        stopped: undefined,
        of: 4,
        mayHaveGone: 'none',
      },
      ...{ went: of.letters.map(nameOf), saidToHaveGone: [], notDelivered: [], doubtful: [] },
      ...{ refused: [], refusedWhenAsked: [], setAside: [], stillWait: [], open: [], toTell: [] },
      canCloseAnyway: false,
    };
    await later();
    expect(main()).toHaveTextContent('so your press sent nothing');
  });

  it('names only what has gone when it cannot know whether they are the letters of this press', async () => {
    const { pretend, of } = withLetters(4);
    await openApp(page(), pretend);
    await press('Send all 4 letters…');
    pretend.behave({ kind: 'no-connection' }, 'sendLetters');
    of.sending = { state: 'running', id: 'send-9', went: [], of: 3 };
    await answer(/^Send/);
    expect(heading('Sending 3 letters')).toBeInTheDocument();
    expect(main()).not.toHaveTextContent(COMPANY.first);
  });

  it('sends nothing when somebody goes back from that question', async () => {
    const { pretend, of } = withLetters();
    of.mayArriveTwice = of.letters.slice(1, 2).map(nameOf);
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    await answer(/^Send/);
    await answer('Go back');
    expect(sends(app)).toBe(1);
    expect(of.sending.state).toBe('none');
    expect(button('Send all 12 letters…')).toBeEnabled();
  });
});

describe('[review-approve] why nothing can go', () => {
  const REASONS = Object.keys(texts.why) as WhyNotSend[];
  it.each(REASONS)('says it in place of the button: %s', async (why) => {
    const { pretend } = withLetters(12, (of) => {
      of.whyNotSend = why;
    });
    await openApp(page(), pretend);
    expect(main()).toHaveTextContent(texts.why[why]);
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
  });

  it('has a sentence and one press for details that are not in the letters yet, and sends nothing', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.folderBehind = true;
    });
    const app = await openApp(page(), pretend);
    await settled();
    expect(main()).toHaveTextContent('The newest details are not in the letters yet');
    expect(main()).toHaveTextContent('It can change what the letters say, and sends nothing.');
    // What a letter says can be something else then, and the page marks it.
    of.letters = of.letters.map((letter) =>
      letter.company === COMPANY.first ? { ...letter, fingerprint: 'newer' } : letter,
    );
    await press('Put the newest details in');
    await later();
    expect(app.changes().map(({ url }) => url)).toEqual([
      expect.stringContaining('/letters/not-chosen'),
    ]);
    expect(main()).toHaveTextContent('The newest details are in. Read the letters again');
    expect(
      screen.getByRole('link', { name: `${COMPANY.first} New since you looked` }),
    ).toBeInTheDocument();
    expect(button('Send all 12 letters…')).toBeEnabled();
  });

  it('says so when the newest details could not be put in', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.folderBehind = true;
    });
    await openApp(page(), pretend);
    of.cannotAct = true;
    await press('Put the newest details in');
    await later();
    expect(screen.getByRole('alert')).toHaveTextContent('The newest details were not put in');
    expect(button('Put the newest details in')).toBeEnabled();
  });

  it.each(['update_profile', 'prepare'] as const)(
    'waits while the newest details are being put in, and offers no press: %s',
    async (kind) => {
      const { pretend, of } = withLetters(12, (one) => {
        one.folderBehind = true;
        one.runs = [{ ...run('run-1', kind), state: 'running' }];
      });
      const app = await openApp(page(), pretend);
      await settled();
      expect(main()).toHaveTextContent('Unlisted is putting them in right now.');
      expect(screen.queryByRole('button', { name: /newest details|^Send/ })).toBeNull();
      await later(3);
      expect(main()).toHaveTextContent('Unlisted is putting them in right now.');
      of.runs = [run('run-1', kind)];
      of.folderBehind = false;
      await later();
      expect(button('Send all 12 letters…')).toBeEnabled();
      expect(main()).toHaveTextContent('Look at the letters once more before you send them.');
      expect(app.changes()).toEqual([]);
    },
  );

  it.each([
    ['no-consent', 'Read it and agree', 'set-up'],
    ['no-mailbox', 'Connect a mailbox', 'set-up#your-mailbox'],
    ['no-mailbox', 'Send them yourself', 'letters/by-hand'],
    ['sends-by-hand', 'Send them yourself', 'letters/by-hand'],
    ['sends-by-hand', 'Connect a mailbox', 'set-up#your-mailbox'],
    ['mailbox-not-ready', 'Look at the mailbox', 'set-up#your-mailbox'],
    ['on-hold', 'Go to the overview', ''],
  ] as const)('leads from %s to the repair: %s', async (why, name, to) => {
    const { pretend } = withLetters(12, (of) => {
      of.whyNotSend = why;
    });
    await openApp(page(), pretend);
    expect(within(main()).getByRole('link', { name })).toHaveAttribute(
      'href',
      `/people/${ZOE}${to === '' ? '' : `/${to}`}`,
    );
    expect(main()).not.toHaveTextContent('still being built');
  });

  it.each([
    ['sends-by-hand', ['Send them yourself', 'Connect a mailbox']],
    ['no-mailbox', ['Connect a mailbox', 'Send them yourself']],
  ] as const)('has one main button, and it comes first: %s', async (why, [first, second]) => {
    const { pretend } = withLetters(12, (of) => {
      of.whyNotSend = why;
    });
    await openApp(page(), pretend);
    const links = within(main())
      .getAllByRole('link')
      .filter(({ className }) => className.includes('ui-button'));
    expect(links.map(({ textContent }) => textContent)).toEqual([first, second]);
    expect(links.map(({ className }) => className.includes('ui-button-main'))).toEqual([
      true,
      false,
    ]);
  });

  it('[mailbox] says nothing of a missing mailbox to somebody who chose to send by hand', async () => {
    const { pretend } = withLetters(12, (of) => {
      of.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
      of.sendsByHand = true;
    });
    await openApp(page(), pretend);
    expect(main()).toHaveTextContent('You send every letter yourself.');
    expect(main()).not.toHaveTextContent('No mailbox is connected');
    expect(main()).toHaveTextContent('Read them, and set aside the ones that should not go.');
  });

  it('takes out letters for companies that are not chosen any more', async () => {
    const { pretend, of } = withLetters();
    of.notChosen = of.letters.slice(3, 4).map(nameOf);
    of.whyNotSend = 'not-chosen';
    const app = await openApp(page(), pretend);
    delete of.whyNotSend;
    await press('Take those letters out');
    await later();
    expect(app.changes()).toHaveLength(1);
    expect(heading('11 letters to check')).toBeInTheDocument();
    expect(main()).toHaveTextContent('Look at what is left.');
  });

  it('says that they are being taken out right after a choice, and offers no press', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.whyNotSend = 'not-chosen';
      one.runs = [{ ...run('run-1', 'prepare'), state: 'running' }];
    });
    const app = await openApp(page(), pretend);
    await settled();
    expect(main()).toHaveTextContent('Unlisted is taking them out right now.');
    expect(screen.queryByRole('button', { name: /Take those|^Send/ })).toBeNull();
    of.runs = [run('run-1', 'prepare')];
    of.letters = of.letters.slice(1);
    delete of.whyNotSend;
    await later();
    expect(button('Send all 11 letters…')).toBeEnabled();
    expect(app.changes()).toEqual([]);
  });

  const failed = (id: string, kind: 'act' | 'prepare' | 'update_profile') =>
    ({ ...run(id, kind), state: 'failed' }) as const;

  it.each([
    ['not-chosen', 'prepare', texts.notTakenOut, texts.takeOut],
    ['folder-behind', 'prepare', texts.notPutIn, texts.putIn],
    ['folder-behind', 'update_profile', texts.notPutIn, texts.putIn],
  ] as const)(
    'says that it did not work, and offers the press again: %s, %s',
    async (why, kind, says, again) => {
      const { pretend, of } = withLetters(12, (one) => {
        one.whyNotSend = why;
        one.runs = [{ ...run('run-1', kind), state: 'running' }];
      });
      await openApp(page(), pretend);
      await settled();
      expect(main()).not.toHaveTextContent(says);
      of.runs = [failed('run-1', kind)];
      await later(2);
      expect(main()).toHaveTextContent(says);
      expect(main()).not.toHaveTextContent('That is done');
      expect(button(again)).toBeEnabled();
      expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
      // Another one, such as from another page, does it.
      of.runs = [{ ...run('run-2', 'prepare'), state: 'running' }, ...of.runs];
      await later();
      expect(main()).not.toHaveTextContent(says);
      of.runs = [run('run-2', 'prepare'), failed('run-1', kind)];
      delete of.whyNotSend;
      await later();
      expect(main()).toHaveTextContent(texts.isDoneNow);
      expect(main()).not.toHaveTextContent(says);
    },
  );

  it.each([
    ['still-telling', 'act'],
    ['folder-behind', 'prepare'],
    ['not-chosen', 'prepare'],
  ] as const)(
    'never says that it is done after a failure, also when letters can go again: %s',
    async (why, kind) => {
      const { pretend, of } = withLetters(12, (one) => {
        one.whyNotSend = why;
        one.runs = [{ ...run('run-1', kind), state: 'running' }];
      });
      await openApp(page(), pretend);
      await settled();
      of.runs = [failed('run-1', kind)];
      delete of.whyNotSend;
      await later();
      expect(button('Send all 12 letters…')).toBeEnabled();
      expect(main()).toHaveTextContent(texts.notAllDone);
      expect(main()).not.toHaveTextContent('That is done');
    },
  );

  it('says that something did not work when one of two such jobs failed, whichever came first', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.runs = [
        { ...run('run-2', 'act'), state: 'queued' },
        { ...run('run-1', 'act'), state: 'running' },
      ];
    });
    await openApp(page(), pretend);
    await settled();
    of.runs = [run('run-2', 'act'), failed('run-1', 'act')];
    await later();
    expect(main()).toHaveTextContent(texts.notAllDone);
    expect(main()).not.toHaveTextContent('That is done');
  });

  it.each(['while the page waits', 'before the page has looked again'])(
    'does not say after a press on "Send" that it is done when it failed %s',
    async (when) => {
      const { pretend, of } = withLetters();
      await openApp(page(), pretend);
      const isOver = when !== 'while the page waits';
      const refusal = { reason: 'still-telling', details: {} } as unknown as Refusal;
      if (isOver) pretend.behave({ kind: 'refuses', refusal }, 'sendLetters');
      of.runs = [isOver ? failed('run-1', 'act') : { ...run('run-1', 'act'), state: 'running' }];
      await press('Send all 12 letters…');
      await answer(/^Send/);
      of.runs = [failed('run-1', 'act')];
      await later();
      expect(screen.getByRole('alert')).toHaveTextContent(texts.notAllDone);
      expect(main()).not.toHaveTextContent('That is done');
    },
  );

  it('says that letters cannot be read', async () => {
    const { pretend } = withLetters(12, (of) => {
      of.damagedLetters = 2;
      of.whyNotSend = 'unreadable';
    });
    await openApp(page(), pretend);
    expect(main()).toHaveTextContent('2 letters cannot be read, so nothing can go');
  });

  it.each(['manage', 'view'] as const)(
    'gives a helper (%s) every letter to read, and no button that the server refuses',
    async (mayDo) => {
      const pretend = new PretendServer();
      const ben = pretend.world.of(BEN);
      giveLetters(ben, 12);
      ben.person = { ...ben.person, mayDo };
      await openApp(page(BEN), pretend);
      expect(heading('12 letters to check')).toBeInTheDocument();
      expect(main()).toHaveTextContent('Only whoever added this person can send them.');
      expect(screen.queryByRole('button', { name: /Send|aside/ })).toBeNull();
    },
  );
});

describe('[review-approve] what somebody set aside or sent themselves', () => {
  /** Two letters about which something did not work: one to be set aside, and one that somebody sent. */
  const undone = (change?: (of: PersonWorld) => void) =>
    withLetters(12, (of) => {
      of.letters = of.letters.map((letter) =>
        letter.company === COMPANY.first
          ? { ...letter, didNotWork: 'set-aside' }
          : letter.company === COMPANY.fifth
            ? { ...letter, didNotWork: 'mark-sent' }
            : letter,
      );
      of.mayArriveTwice = of.letters
        .filter(({ didNotWork }) => didNotWork === 'mark-sent')
        .map(nameOf);
      change?.(of);
    });
  const open = async (company: string) => {
    await follow(new RegExp(`^${company}`));
    return within(screen.getByRole('region', { name: 'The letter' }));
  };

  it('waits while it is being done, looks again by itself, and never presses', async () => {
    const { pretend, of } = withLetters(12, (one) => {
      one.runs = [{ ...run('run-1', 'act'), state: 'running' }];
    });
    const app = await openApp(page(), pretend);
    expect(main()).toHaveTextContent('Unlisted is still noting what became of a letter.');
    expect(main()).toHaveTextContent('The page looks again by itself.');
    expect(screen.queryByRole('button', { name: /^Send|See how far/ })).toBeNull();
    await later(3);
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    of.runs = [run('run-1', 'act')];
    of.letters = of.letters.slice(1);
    of.listVersion += 1;
    await later();
    expect(heading('11 letters to check')).toBeInTheDocument();
    expect(button('Send all 11 letters…')).toBeEnabled();
    expect(main()).toHaveTextContent('Look at the letters once more before you send them.');
    expect(app.changes()).toEqual([]);
  });

  it('waits as well when it began after the page was opened', async () => {
    const { pretend, of } = withLetters();
    const app = await openApp(page(), pretend);
    of.runs = [{ ...run('run-1', 'act'), state: 'queued' }];
    await press('Send all 12 letters…');
    await answer(/^Send/);
    expect(screen.queryByRole('dialog')).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Nothing was sent');
    expect(alert).toHaveTextContent('This page looks again by itself.');
    of.runs = [run('run-1', 'act')];
    await later();
    expect(screen.getByRole('alert')).toHaveTextContent('That is done now.');
    expect(button('Send all 12 letters…')).toBeEnabled();
    await later(3);
    expect(sends(app)).toBe(1);
  });

  it('says beside a letter that it was not set aside, and sets it aside at the next press', async () => {
    const { pretend, of } = undone();
    const app = await openApp(page(), pretend);
    expect(screen.getByRole('link', { name: `${COMPANY.first} Not set aside` })).toBeVisible();
    const pane = await open(COMPANY.first);
    expect(pane.getByRole('alert')).toHaveTextContent('that did not work. So it still waits.');
    expect(pane.getByRole('alert')).toHaveTextContent('It goes with the others');
    expect(pane.queryByRole('button', { name: 'Set this one aside' })).toBeNull();
    await press('Set it aside…');
    expect(screen.getByRole('dialog')).toHaveTextContent('This is done at once');
    expect(app.changes()).toEqual([]);
    of.cannotAct = true;
    await answer('Set aside 1 letter');
    await later();
    expect(main()).toHaveTextContent('Try again in a moment.');
    expect(button('Set it aside…')).toBeEnabled();
    of.cannotAct = false;
    await press('Set it aside…');
    await answer('Set aside 1 letter');
    await later();
    expect(app.changes().at(-1)).toMatchObject({
      url: expect.stringContaining('/letters/set-aside') as string,
      body: { letters: [{ ref: refOf(3) }] },
    });
    expect(heading('11 letters to check')).toBeInTheDocument();
    expect(main()).toHaveTextContent(`${COMPANY.first} is set aside.`);
    expect(screen.queryByRole('link', { name: new RegExp(`^${COMPANY.first}`) })).toBeNull();
  });

  it('says beside a letter that it is not noted that somebody sent it, and notes it at the next press', async () => {
    const { pretend, of } = undone();
    const app = await openApp(page(), pretend);
    expect(screen.getByRole('link', { name: `${COMPANY.fifth} Not noted as sent` })).toBeVisible();
    const pane = await open(COMPANY.fifth);
    expect(pane.getByRole('alert')).toHaveTextContent('that they sent this letter themselves');
    expect(pane.getByRole('alert')).toHaveTextContent(`${COMPANY.fifth} can get it twice`);
    of.cannotAct = true;
    await press('I sent it');
    await later();
    expect(main()).toHaveTextContent('Unlisted could not note it.');
    expect(sends(app)).toBe(0);
    of.cannotAct = false;
    await press('I sent it');
    await later();
    expect(app.changes().at(-1)).toMatchObject({
      url: expect.stringMatching(/\/letters\/sent$/) as string,
      body: { ref: refOf(4) },
    });
    expect(heading('11 letters to check')).toBeInTheDocument();
    expect(main()).toHaveTextContent(`Letter to ${COMPANY.fifth} sent by you`);
  });

  it('waits after such a press too, also when another letter is opened meanwhile', async () => {
    const { pretend, of } = undone();
    of.takesLong = true;
    await openApp(page(), pretend);
    await open(COMPANY.fifth);
    await press('I sent it');
    await open(COMPANY.answer);
    expect(main()).toHaveTextContent('Unlisted is still noting what became of a letter.');
    of.finishWork?.();
    await later(2);
    expect(heading('11 letters to check')).toBeInTheDocument();
    expect(button('Send all 11 letters…')).toBeEnabled();
  });

  it('says in the last question what goes although somebody wanted it otherwise', async () => {
    const { pretend } = undone();
    const app = await openApp(page(), pretend);
    await press('Send all 12 letters…');
    const question = screen.getByRole('dialog');
    expect(question).toHaveTextContent(
      `${COMPANY.first} was to be set aside, and that did not work.`,
    );
    expect(question).toHaveTextContent(
      `Somebody said that they sent the letter to ${COMPANY.fifth} themselves.`,
    );
    // That company has had the details already, as somebody said.
    expect(question).toHaveTextContent('8 companies get these details for the first time.');
    await answer(/^Send/);
    const twice = screen.getByRole('dialog', {
      name: `Send the first letter to ${COMPANY.fifth} again?`,
    });
    expect(twice).toHaveTextContent('Somebody has said that they sent this letter themselves.');
    expect(twice).toHaveTextContent('may get it twice. If you sent it, go back');
    expect(twice).toHaveTextContent('press “I sent it” beside the letter');
    await answer('Send it, even if it arrives twice');
    expect(sentBody(app)?.letters.filter(({ mayArriveTwice }) => mayArriveTwice)).toMatchObject([
      { ref: refOf(4) },
    ]);
  });

  it('says that this is what changed, when the page is from before', async () => {
    const { pretend, of } = withLetters();
    await openApp(page(), pretend);
    of.letters = of.letters.map((letter) =>
      letter.company === COMPANY.first ? { ...letter, didNotWork: 'set-aside' } : letter,
    );
    of.listVersion += 1;
    await press('Send all 12 letters…');
    await answer(/^Send/);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'was set aside or sent by somebody, and that did not work',
    );
  });

  it('lets a helper note what they sent, and set nothing aside', async () => {
    const pretend = new PretendServer();
    const ben = pretend.world.of(BEN);
    giveLetters(ben, 2);
    const [first, second] = ben.letters;
    if (first === undefined || second === undefined) throw new Error('No letters');
    ben.letters = [
      { ...first, didNotWork: 'set-aside' },
      { ...second, didNotWork: 'mark-sent' },
    ];
    const app = await openApp(page(BEN), pretend);
    await open(COMPANY.answer);
    expect(main()).toHaveTextContent('that did not work');
    expect(screen.queryByRole('button', { name: /aside/ })).toBeNull();
    await open(COMPANY.reminder);
    expect(button('I sent it')).toBeEnabled();
    app.unmount();
    ben.person = { ...ben.person, mayDo: 'view' };
    await openApp(page(BEN), pretend);
    await open(COMPANY.reminder);
    expect(main()).toHaveTextContent('Not noted as sent');
    expect(screen.queryByRole('button', { name: 'I sent it' })).toBeNull();
  });
});

describe('[review-approve] without letters', () => {
  it('explains it where there are none for the place, and shows no empty list', async () => {
    const { pretend } = withLetters(0, (of) => {
      of.person = { ...of.person, hasLetters: false };
    });
    await openApp(page(), pretend);
    expect(heading('No letters can be written here yet')).toBeInTheDocument();
    expect(main()).toHaveTextContent('nothing goes to any company');
    expect(within(main()).queryByRole('list')).toBeNull();
    expect(within(main()).getByRole('link', { name: 'Look at the details' })).toBeInTheDocument();
  });

  it('says when the next ones are written', async () => {
    const { pretend } = withLetters(0);
    await openApp(page(), pretend);
    expect(heading('No letters to check')).toBeInTheDocument();
    expect(main()).toHaveTextContent('The next ones are written on 9 January: 1 reminder');
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
  });
});

const refusedLast =
  (count: number) =>
  (letters: readonly RefusedLetter[]): Partial<SendingEnded> => ({
    went: letters.slice(0, -count).map(nameOf),
    refused: letters.slice(-count),
    stillWait: [],
  });

describe('[send-result] what came of them', () => {
  const ended = async (ends: PersonWorld['sendEnds'], change?: (of: PersonWorld) => void) => {
    const { pretend, of } = withLetters(12, change);
    if (ends !== undefined) of.sendEnds = ends;
    const app = await openApp(page(), pretend);
    await send();
    return { app, of, pretend };
  };

  it('says "went" only for those of which the server says so', async () => {
    await ended(ENDS.partly);
    expect(heading('10 of 12 letters went')).toBeInTheDocument();
    expect(rows(/^Not delivered/)).toEqual(['Fernfield Data First letter']);
    expect(rows(/^Not taken, still waits/)).toEqual(['Irisfield People Search First letter']);
    expect(rows(/^Went/)).toHaveLength(10);
    expect(heading('Two letters did not go', 2)).toBeInTheDocument();
    expect(heading('Fernfield Data: the address does not work', 3)).toBeInTheDocument();
    await press('See the letter');
    expect(heading('First letter to Irisfield People Search', 2)).toBeInTheDocument();
    expect(
      screen.getByRole('link', { name: 'Irisfield People Search Not taken last time' }),
    ).toBeInTheDocument();
  });

  it('does not say that an address is wrong where it may be right', async () => {
    await ended((letters) => ({
      went: letters.slice(1).map(nameOf),
      notDelivered: letters.slice(0, 1).map(nameOf),
      doubtful: letters.slice(0, 1).map(nameOf),
      stillWait: [],
    }));
    expect(main()).toHaveTextContent('The address may well be right all the same');
    expect(main()).not.toHaveTextContent('the address does not work');
  });

  it('asks what became of the one that nobody knows about, and nothing goes before that', async () => {
    const { app, of } = await ended(ENDS.stopped);
    expect(heading('6 letters went, and nobody knows about 1')).toBeInTheDocument();
    expect(main()).toHaveTextContent(
      '6 letters went and 5 still wait. For one, nobody knows. (MAILBOX-03)',
    );
    expect(heading('Did the first letter to Grovefield Finder go?', 3)).toBeInTheDocument();
    expect(rows(/^Nobody knows/)).toEqual(['Grovefield Finder First letter']);
    await press('It did not go');
    expect(app.changes().at(-1)?.body).toEqual({
      sendId: of.sending.state === 'ended' ? of.sending.id : '',
      letters: [{ ref: refOf(6) }],
      said: 'did-not-go',
    });
    expect(main()).toHaveTextContent('Noted: the letter to Grovefield Finder did not go.');
    expect(screen.queryByRole('region', { name: /^Nobody knows/ })).toBeNull();
    // It goes on from here.
    await press('Check the 6 letters that wait');
    expect(heading('6 letters to check')).toBeInTheDocument();
  });

  it.each([
    ['Send it again', 'send-again'],
    ['Count it as sent', 'count-as-sent'],
  ])('lets somebody who cannot tell choose what counts: %s', async (name, said) => {
    const { app } = await ended(ENDS.stopped);
    await press('I cannot tell');
    expect(main()).toHaveTextContent('Nothing goes before that.');
    expect(screen.queryByRole('button', { name: 'It went' })).toBeNull();
    await press(name);
    expect(app.changes().at(-1)?.body).toMatchObject({ said });
  });

  it('asks about several in one list, and has no answer that is given before', async () => {
    await ended((letters) => ({
      open: letters.slice(0, 2).map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
      stillWait: letters.slice(2).map(nameOf),
      mayHaveGone: 'any',
    }));
    expect(heading('Nobody knows whether they went')).toBeInTheDocument();
    expect(main()).toHaveTextContent('Nobody knows whether 2 letters went. 10 still wait.');
    expect(main()).not.toHaveTextContent('No letter went');
    expect(heading(/^Which of these are in the folder “Sent”/, 3)).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox', { checked: false })).toHaveLength(2);
    expect(screen.queryByRole('checkbox', { checked: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'It went' })).toBeNull();
  });

  /** Unlisted was stopped while it sent: so many are known to have gone, and nobody knows of the others. */
  const cutOff =
    (
      went: number,
      more: (letters: readonly RefusedLetter[]) => Partial<SendingEnded> = () => ({}),
    ) =>
    (letters: readonly RefusedLetter[]): Partial<SendingEnded> => ({
      ...stoppedBy('cut-off', 'APP-01')(letters),
      went: letters.slice(0, went).map(nameOf),
      open: letters.slice(went).map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
      stillWait: [],
      mayHaveGone: 'any',
      ...more(letters),
    });

  it('never says that no letter went when nobody knows that', async () => {
    await ended(cutOff(0));
    expect(heading('Nobody knows whether they went')).toBeInTheDocument();
    expect(main()).toHaveTextContent('Nobody knows whether 12 letters went. (APP-01)');
    expect(main()).not.toHaveTextContent(/No letter went|Nothing went|letters? did not go/);
    expect(main()).toHaveTextContent('Unlisted was stopped in the middle of its work');
  });

  it('says after a send that was cut off how many went, and of how many nobody knows', async () => {
    await ended(cutOff(3));
    // "3 of 12" alone would sound as if the other 9 had not gone.
    expect(heading('3 letters went, and nobody knows about 9')).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('3 of 12');
    expect(main()).toHaveTextContent('3 letters went. For 9, nobody knows. (APP-01)');
    expect(rows(/^Went/)).toHaveLength(3);
    expect(rows(/^Nobody knows/)).toHaveLength(9);
  });

  it.each([
    [
      'is still being noted',
      (letters: readonly RefusedLetter[]) => ({
        open: [],
        toTell: letters.map((letter) => ({ ...nameOf(letter), said: 'went' as const })),
      }),
    ],
    [
      'only counts as sent',
      (letters: readonly RefusedLetter[]) => ({
        open: [],
        went: letters.map(nameOf),
        saidToHaveGone: letters.map((letter) => ({
          ...nameOf(letter),
          said: 'count-as-sent' as const,
        })),
      }),
    ],
  ])('does not say that no letter went when one %s', async (_what, more) => {
    await ended(cutOff(0, more), (of) => {
      of.letters = of.letters.slice(0, 2);
      of.cannotBeTold = true;
    });
    expect(main()).not.toHaveTextContent(/No letter went|Nothing went/);
  });

  it('offers to try again or to close it when it cannot be noted', async () => {
    const { app } = await ended(ENDS.stopped, (of) => {
      of.cannotBeTold = true;
    });
    await press('It went');
    await later(2);
    expect(heading(/could not note that the letter to Grovefield Finder went/, 3)).toBeVisible();
    await press('Try again');
    expect(app.changes().at(-1)?.body).toMatchObject({ said: 'went' });
    await later(2);
    expect(main()).toHaveTextContent('could arrive twice');
    await press('Close the question');
    expect(app.changes().at(-1)?.body).toMatchObject({ said: 'close-anyway' });
    expect(main()).toHaveTextContent('The letter comes up again to check.');
  });

  it('says so when an answer was not noted', async () => {
    const { pretend } = await ended(ENDS.stopped);
    pretend.behave(
      { kind: 'refuses', refusal: { reason: 'letters-changed', details: {} } },
      'sayWhatWent',
    );
    await press('It went');
    expect(screen.getByRole('alert')).toHaveTextContent('Your answer was not noted');
  });

  it('gives a helper the question to read, and no answers', async () => {
    const pretend = new PretendServer();
    const ben = pretend.world.of(BEN);
    giveLetters(ben, 3);
    ben.sending = {
      ...ENDS.stopped(ben.letters.map((letter) => ({ ...nameOf(letter), fingerprint: 'x' }))),
      ...{ state: 'ended', id: 'send-1', at: NOW, went: [], notDelivered: [], doubtful: [] },
      ...{ refused: [], refusedWhenAsked: [], setAside: [], toTell: [], canCloseAnyway: false },
      open: ben.letters.slice(0, 1).map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
      stillWait: [],
      stopped: undefined,
      mayHaveGone: 'one',
    };
    await openApp(page(BEN), pretend);
    expect(heading(/^Did the answer to/, 3)).toBeInTheDocument();
    expect(main()).toHaveTextContent('Only whoever added this person can say so.');
    expect(screen.queryByRole('button', { name: /went|not go|tell/ })).toBeNull();
  });

  it.each(['sender', 'addresses', 'unsure'] as const)(
    'says first that nothing went, and offers one send all the same with its cost: %s',
    async (ends) => {
      const { app, of } = await ended(ENDS[ends]);
      expect(heading('No letter went')).toBeInTheDocument();
      expect(heading('Nothing went, and every letter still waits', 2)).toBeInTheDocument();
      expect(main()).toHaveTextContent('All 12 letters still wait.');
      delete of.sendEnds;
      await press('Send all the same…');
      const question = screen.getByRole('dialog', { name: 'Send all the same?' });
      expect(question).toHaveTextContent('one first letter and up to 3 answers and reminders');
      expect(question).toHaveTextContent('nobody can stop it');
      expect(sends(app)).toBe(1);
      await answer('Send 12 letters to 12 companies');
      expect(sentBody(app)?.sendAllTheSame).toBe(true);
    },
  );

  it('does not offer to send all the same while the work is on hold, and says why', async () => {
    const { pretend, of } = withLetters();
    of.sendEnds = ENDS.sender;
    await openApp(page(), pretend);
    await press('Send all 12 letters…');
    of.whyNotSend = 'on-hold';
    await answer(/^Send/);
    await later(2);
    expect(heading('Nothing went, and every letter still waits', 2)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /all the same/ })).toBeNull();
    expect(main()).toHaveTextContent('The work is on hold, so nothing can go.');
  });

  /** Somebody sends letters by hand that the mail server refused, and looks at the page again. */
  const byHandSince = async (count: number, all: number) => {
    const { pretend, of } = withLetters(all);
    of.sendEnds = refusedLast(count);
    const app = await openApp(page(), pretend);
    await send();
    app.unmount();
    of.letters = [];
    of.listVersion += 1;
    await openApp(page(), pretend);
    await press('What came of the last letters');
  };

  it('never says that all went when the mail server refused one that was sent by hand since', async () => {
    await byHandSince(1, 1);
    expect(heading('No letter went')).toBeInTheDocument();
    expect(heading('One letter did not go', 2)).toBeInTheDocument();
    expect(main()).toHaveTextContent('it was sent by hand, set aside or taken out.');
    expect(main()).not.toHaveTextContent(/All of them went|every letter/);
  });

  it('counts those as well that were refused and do not wait any more', async () => {
    await byHandSince(2, 12);
    expect(heading('10 of 12 letters went')).toBeInTheDocument();
    expect(heading('Two letters did not go', 2)).toBeInTheDocument();
    expect(main()).toHaveTextContent('2 letters did not go with these, and do not wait any more');
    expect(main()).not.toHaveTextContent(/All of them went|every letter/);
  });

  it('does not say that every letter still waits when one was sent by hand since', async () => {
    const { pretend, of } = withLetters(3);
    of.sendEnds = ENDS.sender;
    const app = await openApp(page(), pretend);
    await send();
    app.unmount();
    of.letters = of.letters.slice(1);
    of.listVersion += 1;
    await openApp(page(), pretend);
    await press('What came of the last letters');
    expect(heading('No letter went', 2)).toBeInTheDocument();
    expect(main()).toHaveTextContent('2 still wait.');
    expect(main()).not.toHaveTextContent('every letter still waits');
  });

  it('does not say that the mail server took every letter when it cannot know that', async () => {
    await ended(
      (letters) =>
        ({
          went: letters.map(nameOf),
          stillWait: [],
          of: undefined,
        }) as unknown as Partial<SendingEnded>,
    );
    expect(heading('12 letters went')).toBeInTheDocument();
    expect(main()).not.toHaveTextContent(/All of them went|every letter/);
  });

  it('does not count one as gone that is still being noted, or offer to close its question yet', async () => {
    const { app, of, pretend } = await ended(ENDS.stopped);
    if (of.sending.state !== 'ended') throw new Error('It has not ended');
    const toTell = of.sending.open.map((letter) => ({ ...nameOf(letter), said: 'went' }));
    const body = { ...of.sending, open: [], toTell, canCloseAnyway: false };
    pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    app.unmount();
    await openApp(page(), pretend);
    expect(heading('6 letters went')).toBeInTheDocument();
    expect(rows(/^Being noted, as somebody said/)).toEqual(['Grovefield Finder First letter']);
    expect(rows(/^Went/)).toHaveLength(6);
    expect(heading('Noting that the letter to Grovefield Finder went', 3)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Close the question|Try again/ })).toBeNull();
    const failed = { ...body, canCloseAnyway: true };
    pretend.behave({ kind: 'answers', status: 200, body: failed }, 'sending');
    await later();
    expect(button('Close the question')).toBeEnabled();
  });

  /** Two letters of which nobody knows. */
  const twoOpen = () =>
    ended(
      (letters) => ({
        open: letters.map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
        stillWait: [],
        mayHaveGone: 'any',
      }),
      (of) => {
        of.letters = of.letters.slice(0, 2);
      },
    );
  const tick = (name: string) => {
    fireEvent.click(screen.getByRole('checkbox', { name }));
  };

  it('says of one that only counts as sent that the company may never have got it', async () => {
    const { app } = await twoOpen();
    tick(COMPANY.answer);
    await press('I am not sure about some of them');
    tick(`Not sure about ${COMPANY.reminder}`);
    await press('Note: 1 went, 1 not sure');
    await press('Count it as sent');
    await later(3);
    expect(heading('1 letter went')).toBeInTheDocument();
    expect(rows(/^Went/)).toEqual([`${COMPANY.answer} Answer`]);
    expect(rows(/^Counted as sent/)).toEqual([`${COMPANY.reminder} Reminder`]);
    expect(main()).toHaveTextContent('the company may never have got it.');
    // It is still so when somebody opens the page later.
    app.unmount();
    await openApp(page(), app.pretend);
    await press('What came of the last letters');
    expect(main()).toHaveTextContent('the company may never have got it.');
  });

  it('keeps apart what somebody said went and what the mail server took', async () => {
    await twoOpen();
    tick(COMPANY.answer);
    tick(COMPANY.reminder);
    await press('Note: 2 went');
    await later(3);
    expect(heading('2 letters went')).toBeInTheDocument();
    expect(main()).toHaveTextContent('Of 2 letters, somebody said that they went.');
    expect(main()).not.toHaveTextContent(/All of them went|every letter/);
  });

  it('tries to note the same answer again, and not another one', async () => {
    const { app, of } = await ended(ENDS.stopped);
    of.cannotBeTold = true;
    await press('I cannot tell');
    await press('Count it as sent');
    await later(2);
    await press('Try again');
    expect(app.changes().at(-1)?.body).toMatchObject({ said: 'count-as-sent' });
  });

  it('says of each one what it is, first letters too, while they go and after', async () => {
    const { pretend, of } = withLetters(4);
    const list = () =>
      within(screen.getByRole('list', { name: 'What happened to each' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent);
    await openApp(page(), pretend);
    await press('Send all 4 letters…');
    const sending = {
      ...{ state: 'running', id: 'send-1', of: 4 },
      went: [of.letters[0], of.letters[3]].flatMap((one) =>
        one === undefined ? [] : [nameOf(one)],
      ),
    };
    pretend.behave({ kind: 'answers', status: 200, body: sending }, 'sendLetters');
    pretend.behave({ kind: 'answers', status: 200, body: sending }, 'sending');
    await answer(/^Send/);
    expect(list()).toEqual([
      `${COMPANY.answer} Answer, went`,
      `${COMPANY.first} First letter, went`,
      `${COMPANY.reminder} Reminder, not yet`,
      expect.stringMatching(/ Reminder, not yet$/),
    ]);
    cleanup();
    await ended(ENDS.partly);
    for (const item of screen
      .getAllByRole('listitem')
      .filter((one) => one.querySelector('a.ui-row'))) {
      expect(item).toHaveTextContent(/(Answer|Reminder|Final notice|First letter)$/);
    }
    expect(rows(/^Went/)).toContain(`${COMPANY.first} First letter`);
  });

  it('does not say from which address they went, because it can be another one by now', async () => {
    await ended(ENDS.partly);
    expect(main()).not.toHaveTextContent('zoe@example.org');
  });

  it('sets all aside that the mail server refused, with one press and one question', async () => {
    const { app, of } = await ended(refusedLast(3));
    await press('Set all 3 aside…');
    expect(screen.getByRole('dialog')).toHaveTextContent('Unlisted does not write to');
    await answer('Set aside 3 letters');
    await later();
    const change = app.changes().at(-1);
    expect(change?.url).toContain('/letters/set-aside');
    expect((change?.body as { letters: readonly unknown[] }).letters).toHaveLength(3);
    expect(of.letters).toEqual([]);
    expect(main()).toHaveTextContent('They are set aside.');
  });

  it('sets only those aside that can be, when the mail server refused one that goes again', async () => {
    const { app, of } = await ended(refusedLast(3), (one) => {
      // Of the three that are refused.
      const again = one.letters.at(-1)?.ref;
      one.letters = one.letters.map((letter) =>
        letter.ref === again
          ? { ...letter, goesAgain: { at: '2026-12-04T10:00:00.000Z' } }
          : letter,
      );
    });
    const name = of.letters.at(-1)?.company ?? 'none';
    expect(main()).toHaveTextContent(
      `The letter to ${name} goes again to a new address, and cannot be set aside.`,
    );
    await press('Set all 2 aside…');
    await answer('Set aside 2 letters');
    await later();
    expect((app.changes().at(-1)?.body as { letters: readonly unknown[] }).letters).toHaveLength(2);
    expect(of.letters.map(({ company }) => company)).toEqual([name]);
  });

  it('offers it also when the mail server took another company, and does not blame the address of the person', async () => {
    const { app, of } = await ended(ENDS['some-addresses']);
    const before = of.letters.length;
    expect(main()).toHaveTextContent('The mail server refuses 3 companies');
    expect(main()).toHaveTextContent('Unlisted leaves these companies out then.');
    expect(main()).toHaveTextContent('It took another company when it was asked');
    await press('Set all 3 aside…');
    // Nothing happens without the answer to that.
    expect(app.changes().at(-1)?.url).not.toContain('/letters/set-aside');
    await answer('Set aside 3 letters');
    await later();
    expect(of.letters).toHaveLength(before - 3);
    expect(main()).toHaveTextContent('They are set aside.');
    expect(main()).not.toHaveTextContent('it does not accept your own address');
  });

  it('still says that it may be the address of the person when the mail server took nobody', async () => {
    await ended(ENDS.addresses);
    expect(main()).toHaveTextContent('it does not accept your own address');
  });

  it('shows the letters as they are when they could not be set aside', async () => {
    const { of } = await ended(refusedLast(3));
    of.cannotAct = true;
    of.takesLong = true;
    await press('Set all 3 aside…');
    await answer('Set aside 3 letters');
    await later();
    // It goes on, and only its end says that it did not work.
    act(() => of.finishWork?.());
    await later();
    expect(main()).toHaveTextContent('They were not set aside');
    await press('Check the 3 letters that wait');
    expect(screen.getAllByRole('link', { name: /Not set aside$/ })).toHaveLength(3);
  });

  const STOPS = Object.keys(texts.stop) as SendStop[];
  it.each(STOPS)('has a title and a sentence of its own for %s', async (why) => {
    await ended(stoppedBy(why));
    expect(main()).toHaveTextContent(texts.stop[why].title);
    expect(main()).toHaveTextContent(texts.stop[why].text);
    expect(heading('No letter went')).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('All of them went');
  });

  it('says for a server that cannot be used to try again later first, in case it worked before', async () => {
    await ended(stoppedBy('server-not-usable'));
    expect(main()).toHaveTextContent('If it worked before, try again later. If this stays so,');
  });

  it('says that sending stopped for a reason that this page does not know', async () => {
    await ended(stoppedBy('something-new' as SendStop));
    expect(main()).toHaveTextContent('This page does not know the reason.');
  });

  it('is one press away later, and the letters that wait come first then', async () => {
    const { pretend, app } = await ended(ENDS.partly);
    app.unmount();
    await openApp(page(), pretend);
    expect(heading('1 letter to check')).toBeInTheDocument();
    await press('What came of the last letters');
    expect(heading('10 of 12 letters went')).toBeInTheDocument();
    await press('Check the 1 letter that waits');
    expect(heading('1 letter to check')).toBeInTheDocument();
  });

  it('says what comes next, from the requests', async () => {
    await ended((letters) => ({
      went: [...letters.map(nameOf)],
      stillWait: [],
    }));
    const next = screen.getByRole('region', { name: 'What comes next' });
    expect(next).toHaveTextContent('9 January in 9 days 1 company: a reminder is written');
  });
});

describe('[accessibility] checking and sending', () => {
  it('shows one of the two on a phone, and goes from one to the other', async () => {
    setNarrow(true);
    const { pretend, of } = withLetters();
    of.sendEnds = ENDS.partly;
    await openApp(page(), pretend);
    expect(screen.queryByRole('region', { name: 'The letter' })).toBeNull();
    await follow(COMPANY.first);
    expect(heading(`First letter to ${COMPANY.first}`)).toHaveFocus();
    expect(screen.queryByRole('button', { name: /^Send/ })).toBeNull();
    await follow(/The letters/);
    expect(heading('12 letters to check')).toHaveFocus();
    await send();
    // What to do comes first, and what happened to each is one press away.
    expect(heading('Two letters did not go')).toHaveFocus();
    expect(window.location.pathname).toBe(`${page()}/${WHAT_HAPPENED}`);
    await follow(/What happened to each/);
    expect(heading('10 of 12 letters went')).toHaveFocus();
    await follow('What happened, and what now');
    expect(heading('Two letters did not go')).toBeInTheDocument();
  });

  it('takes the focus to the new title when the button is gone', async () => {
    const { pretend } = withLetters();
    await openApp(page(), pretend);
    button('Send all 12 letters…').focus();
    await send();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.tagName).toMatch(/^H[12]$/);
  });

  it('names every letter, button and place', async () => {
    const { pretend } = withLetters();
    const app = await openApp(page(), pretend);
    for (const one of screen.getAllByRole('link')) expect(one).toHaveAccessibleName();
    for (const one of screen.getAllByRole('button')) expect(one).toHaveAccessibleName();
    expect(screen.getByRole('region', { name: 'The letter' })).toBeInTheDocument();
    app.unmount();
  });
});
