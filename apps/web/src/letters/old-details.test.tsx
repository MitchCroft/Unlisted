import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OldDetails, RequestAnswer, WaitingLetterAnswer } from '@unlisted/core';
import { giveLetters } from '../server/pretend/many-requests.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import {
  BEN,
  NOW,
  ZOE,
  day,
  refOf,
  run,
  waitingLetter,
  type PersonWorld,
} from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const OLD: OldDetails = { isCertain: true, changed: ['name'] };
const UNSURE: OldDetails = { isCertain: false, changed: [] };
const MARKED = 'Written with your old details';
const ANSWER = 'Amberfield People Search';
const REMINDER = 'Birchfield Records';
const OTHER = 'Cedarfield Directory';
const FIRST = 'Doverfield Lists';

const main = () => screen.getByRole('main');
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const follow = async (name: string | RegExp) => {
  fireEvent.click(within(main()).getByRole('link', { name }));
  await settled();
};
const row = (company: string) =>
  within(main()).getByRole('link', { name: new RegExp(`^${company}`) }).textContent;
const later = async () => {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  await settled();
};

function zoeWith(change: (of: PersonWorld) => void) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  change(of);
  return { pretend, of };
}
/** An answer, two reminders and first letters, some of them with what is known about their details. */
const letters = (
  old: Partial<Record<string, OldDetails>>,
  more: Partial<WaitingLetterAnswer> = {},
) =>
  zoeWith((of) => {
    giveLetters(of, 12);
    of.letters = of.letters.map((letter) => {
      const oldDetails = old[letter.company];
      return oldDetails === undefined ? letter : { ...letter, oldDetails, ...more };
    });
  });
const request = (at: number, more: (one: RequestAnswer) => Partial<RequestAnswer>) =>
  zoeWith((of) => {
    of.requests = of.requests.map((one) =>
      one.ref === refOf(at) ? { ...one, ...more(one) } : one,
    );
  });
const toCheck = `/people/${ZOE}/letters`;
const companyAt = (at: number, person = ZOE) => `/people/${person}/companies/${refOf(at)}`;
const setUp = (person = ZOE) => `/people/${person}/set-up`;

describe('[review-approve] a letter that was written with the old details', () => {
  it('is marked, with what changed and the way to set it aside, and one written after the change is not', async () => {
    const { pretend } = letters({
      [ANSWER]: { isCertain: true, changed: ['name', 'addresses', 'place'] },
    });
    await openApp(toCheck, pretend);
    expect(row(ANSWER)).toContain('Old details');
    expect(row(REMINDER)).not.toContain('details');
    await follow(new RegExp(`^${ANSWER}`));
    expect(main()).toHaveTextContent(MARKED);
    expect(main()).toHaveTextContent(
      'This has changed since it was written: your name, your email addresses and where you live.',
    );
    expect(main()).toHaveTextContent('Set it aside if it should not go like this.');
    expect(screen.getByRole('button', { name: 'Set this one aside' })).toBeEnabled();
    await follow(new RegExp(`^${REMINDER}`));
    expect(main()).not.toHaveTextContent(/old details/);
  });

  it('is marked as not known where nobody can tell, and is not said to be old', async () => {
    const { pretend } = letters({ [REMINDER]: UNSURE });
    await openApp(toCheck, pretend);
    expect(row(REMINDER)).toContain('Perhaps old details');
    await follow(new RegExp(`^${REMINDER}`));
    expect(main()).toHaveTextContent('Perhaps written with your old details');
    expect(main()).toHaveTextContent('Unlisted cannot tell.');
    expect(main()).not.toHaveTextContent(MARKED);
    expect(main()).not.toHaveTextContent('This has changed');
  });

  it('has no way to set it aside when it goes again, because it would go all the same', async () => {
    const goesAgain = { at: day(4) };
    const { pretend } = letters({ [FIRST]: OLD }, { goesAgain });
    await openApp(toCheck, pretend);
    expect(row(FIRST)).toContain('Goes again, old details');
    await follow(new RegExp(`^${FIRST}`));
    expect(main()).toHaveTextContent(MARKED);
    expect(main()).toHaveTextContent('It cannot be set aside.');
    expect(main()).not.toHaveTextContent('Set it aside if');
  });

  it('goes as it is, after the last question has named it', async () => {
    const { pretend, of } = letters({ [ANSWER]: OLD, [REMINDER]: UNSURE, [OTHER]: UNSURE });
    await openApp(toCheck, pretend);
    await press('Send all 12 letters…');
    const question = screen.getByRole('dialog');
    expect(question).toHaveTextContent(`The answer to ${ANSWER} has the old details.`);
    expect(question).toHaveTextContent('Unlisted cannot tell for 2 other letters.');
    fireEvent.click(within(question).getByRole('button', { name: /^Send/ }));
    await settled();
    expect(of.sending.state).not.toBe('none');
  });

  it('names five at most in the last question, and is not there when it is set aside', async () => {
    const { pretend } = zoeWith((of) => {
      giveLetters(of, 12);
      of.letters = of.letters.map((letter, at) =>
        at < 7 ? { ...letter, oldDetails: OLD } : letter,
      );
    });
    await openApp(toCheck, pretend);
    await follow(new RegExp(`^${ANSWER}`));
    await press('Set this one aside');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Set aside' }));
    await settled();
    expect(main()).not.toHaveTextContent('Set it aside if');
    await press(/^Send 11 letters/);
    const said = screen.getByRole('dialog').textContent;
    expect(said).not.toContain(`answer to ${ANSWER} has`);
    expect(said.match(/has the old details/g)).toHaveLength(5);
    expect(said).toContain('So has 1 letter more.');
  });

  it('can be corrected by whoever sends it from their own mail', async () => {
    const { pretend } = zoeWith((of) => {
      of.letters = [waitingLetter(1, { byHandOnly: true, oldDetails: OLD })];
    });
    await openApp(`${toCheck}/by-hand/${refOf(1)}`, pretend);
    expect(main()).toHaveTextContent(MARKED);
    expect(main()).toHaveTextContent('You can correct it in your mail program before you send it.');
  });
});

describe('[review-approve] the page of a request', () => {
  it('says that the letter which waits has the old details, and where it can be set aside', async () => {
    const { pretend } = request(4, () => ({
      waiting: [waitingLetter(4, { kind: 'answer', followUp: 'answer-1', oldDetails: OLD })],
    }));
    await openApp(companyAt(4), pretend);
    expect(main()).toHaveTextContent(MARKED);
    expect(main()).toHaveTextContent('You can set it aside where the letters are checked');
  });

  it('says it once where the steps to send it are', async () => {
    const { pretend } = request(1, () => ({
      waiting: [waitingLetter(1, { byHandOnly: true, oldDetails: OLD })],
    }));
    await openApp(companyAt(1), pretend);
    expect(screen.getAllByText(MARKED)).toHaveLength(1);
  });

  it('says of the text for a form that it can be corrected by hand, and nothing when it is new', async () => {
    const { pretend } = request(2, ({ form }) => ({ form: form && { ...form, oldDetails: OLD } }));
    const { unmount } = await openApp(companyAt(2), pretend);
    expect(main()).toHaveTextContent(MARKED);
    expect(main()).toHaveTextContent('This has changed since it was written: your name.');
    expect(main()).toHaveTextContent(
      'You can correct the text by hand before you submit the form.',
    );
    unmount();
    await openApp(companyAt(2));
    expect(main()).not.toHaveTextContent(/old details/);
  });

  it('names the answer that did not go because the person lives somewhere else now', async () => {
    const { pretend } = request(10, () => ({ setAsideByMove: { kind: 'answer', at: day(28) } }));
    await openApp(companyAt(10), pretend);
    expect(main()).toHaveTextContent('An answer did not go');
    expect(main()).toHaveTextContent(
      'The place in your details changed on 28 December. The tool that Unlisted uses does not write to Quiet Example Lists for the new place, so it set the letter aside.',
    );
  });
});

describe('[review-approve] the page with the details', () => {
  const withOld = (of: PersonWorld) => {
    of.requests = of.requests.map((one, at) => ({
      ...one,
      ...(at === 4
        ? { waiting: [waitingLetter(4, { kind: 'answer', followUp: 'answer-1', oldDetails: OLD })] }
        : at === 6
          ? { waiting: [waitingLetter(6, { oldDetails: UNSURE })] }
          : at === 10
            ? { setAsideByMove: { kind: 'answer', at: day(28) } as const }
            : {}),
    }));
  };
  const links = (title: string) => {
    const note = screen.getByText(title).parentElement;
    if (note === null) throw new Error(title);
    return within(note)
      .getAllByRole('link')
      .map((link) => link.getAttribute('href'));
  };

  it('leads to each text that still has the old ones, and to what did not go after a move', async () => {
    await openApp(setUp(), zoeWith(withOld).pretend);
    const at = (number: number) => [`/people/${ZOE}/${refOf(number)}`];
    expect(links(MARKED)).toEqual(at(4));
    expect(links('Perhaps written with your old details')).toEqual(at(6));
    expect(links('Some letters did not go because the place is another one')).toEqual(at(10));
  });

  it('says nothing where there is nothing of it', async () => {
    await openApp(setUp());
    expect(main()).not.toHaveTextContent(/old details|did not go/);
  });

  it('says it as soon as the changed details are with the removal tool', async () => {
    const { pretend, of } = zoeWith(() => undefined);
    await openApp(setUp(), pretend);
    of.runs = [{ ...run('run-9', 'update_profile'), state: 'running' }];
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Zoe Changed' } });
    await press('Save');
    await later();
    expect(main()).not.toHaveTextContent(MARKED);
    withOld(of);
    of.runs = [run('run-9', 'update_profile')];
    await later();
    await later();
    expect(main()).toHaveTextContent(MARKED);
  });

  it('speaks of the person where it is somebody else, and names ten companies at most', async () => {
    const pretend = new PretendServer();
    const [zoe, ben] = [pretend.world.of(ZOE), pretend.world.of(BEN)];
    ben.person = { ...zoe.person, ...{ id: BEN, displayName: 'Ben Example' } };
    ben.requests = Array.from({ length: 12 }, (_, at) => {
      const [one] = zoe.requests;
      if (one === undefined) throw new Error('No request');
      const letter = waitingLetter(at, { company: `Made-up ${String(at)}`, oldDetails: OLD });
      return { ...one, ref: refOf(at), company: letter.company, waiting: [letter] };
    });
    await openApp(setUp(BEN), pretend);
    expect(links('Written with the old details')).toHaveLength(10);
    expect(main()).toHaveTextContent('2 companies more.');
  });
});
