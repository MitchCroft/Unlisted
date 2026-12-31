import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ErrorAnswer,
  Refusal,
  RefusedLetter,
  SendingEnded,
  SendStop,
  WhyNotSend,
} from '@unlisted/core';
import { WHAT_HAPPENED } from '../navigation/people.js';
import { ENDS, stoppedBy } from '../server/pretend/made-up-sends.js';
import { giveLetters } from '../server/pretend/many-requests.js';
import { openApp, settled, type OpenedApp } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, nameOf, refOf, type PersonWorld } from '../server/pretend/world.js';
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
    expect(rows(/You send these yourself/)).toEqual(['Sample Directory']);
    await follow('Sample Directory');
    expect(heading('First letter to Sample Directory', 2)).toBeInTheDocument();
    expect(window.location.pathname).toBe(`${page()}/by-hand/${refOf(1)}`);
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
    [COMPANY.reminder, 'gets no reminder this time.'],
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
    expect(button(/^Send/)).toBeDisabled();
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
      `${COMPANY.reminder} gets no reminder this time. Unlisted does not write to ${COMPANY.first} from now on.`,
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
    expect(main()).toHaveTextContent('Unlisted does not answer right now.');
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
    ['still-telling', /still noting that an earlier letter went/],
    ['mailbox-not-ready', /has not passed its test/],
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
    await answer('Send it, even if it arrives twice');
    expect(sends(app)).toBe(1);
    expect(
      screen.getByRole('dialog', { name: `Send the reminder to ${COMPANY.other} again?` }),
    ).toHaveTextContent('gets no reminder this time');
    await answer('Leave it out');
    expect(sends(app)).toBe(2);
    const body = sentBody(app);
    expect(
      body?.letters.filter(({ mayArriveTwice }) => mayArriveTwice).map(({ ref }) => ref),
    ).toEqual([refOf(1)]);
    expect(body?.setAside.map(({ ref }) => ref)).toEqual([refOf(2)]);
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

  it.each([
    ['no-consent', 'Read it and agree', 'set-up'],
    ['no-mailbox', 'Connect a mailbox', 'settings/mailbox'],
    ['no-mailbox', 'Send them yourself', 'letters/by-hand'],
    ['mailbox-not-ready', 'Look at the mailbox', 'settings/mailbox'],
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
    expect(rows(/^Not delivered/)).toEqual(['Fernfield Data']);
    expect(rows(/^Not taken, still waits/)).toEqual(['Irisfield People Search']);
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
    expect(heading('6 of 12 letters went')).toBeInTheDocument();
    expect(main()).toHaveTextContent(
      '6 letters went and 5 still wait. For one, nobody knows. (MAILBOX-03)',
    );
    expect(heading('Did the first letter to Grovefield Finder go?', 3)).toBeInTheDocument();
    expect(rows(/^Nobody knows/)).toEqual(['Grovefield Finder']);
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

  it('gives each letter a question of its own, and no answer for all', async () => {
    await ended((letters) => ({
      open: letters.slice(0, 2).map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
      stillWait: letters.slice(2).map(nameOf),
      mayHaveGone: 'any',
    }));
    expect(heading('Nobody knows whether they went')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'It went' })).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /all/i })).toBeNull();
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

  const STOPS = Object.keys(texts.stop) as SendStop[];
  it.each(STOPS)('has a title and a sentence of its own for %s', async (why) => {
    await ended(stoppedBy(why));
    expect(main()).toHaveTextContent(texts.stop[why].title);
    expect(main()).toHaveTextContent(texts.stop[why].text);
    expect(heading('No letter went')).toBeInTheDocument();
    expect(main()).not.toHaveTextContent('All of them went');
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
