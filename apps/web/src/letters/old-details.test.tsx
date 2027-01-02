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
import { partOf } from './letters.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const OLD: OldDetails = { isCertain: true, changed: ['name'] };
const UNSURE: OldDetails = { isCertain: false, changed: [] };
const BEHIND: OldDetails = { isCertain: false, changed: [], isBehind: true };
const MARKED = 'Written with your old details';
const MAY_BE = 'Perhaps written with your old details';
const NOT_THERE_YET = 'The tool that Unlisted uses may not have the newest details yet';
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

  it('names the law and the authority when those changed, and not where the person lives', async () => {
    const { pretend } = letters({
      [ANSWER]: { isCertain: true, changed: ['law'] },
      [REMINDER]: { isCertain: true, changed: ['authority'] },
    });
    await openApp(toCheck, pretend);
    for (const [company, what] of [
      [ANSWER, 'the privacy law that counts for you'],
      [REMINDER, 'the authority for a complaint'],
    ]) {
      await follow(new RegExp(`^${company ?? ''}`));
      expect(main()).toHaveTextContent(`This has changed since it was written: ${what ?? ''}.`);
    }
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

describe('[review-approve] a text while the newest details are not with the removal tool', () => {
  it('may have the old ones, and whoever sends it from their own mail can correct it', async () => {
    const { pretend } = zoeWith((of) => {
      of.letters = [waitingLetter(1, { byHandOnly: true, oldDetails: BEHIND })];
    });
    await openApp(`${toCheck}/by-hand/${refOf(1)}`, pretend);
    expect(main()).toHaveTextContent(MAY_BE);
    expect(main()).toHaveTextContent(NOT_THERE_YET);
    expect(main()).toHaveTextContent('You can correct it in your mail program before you send it.');
    expect(main()).not.toHaveTextContent('Unlisted cannot tell');
  });

  it('may have them on the page of the company and in a form, and nobody is told to set it aside', async () => {
    const { pretend, of } = request(4, () => ({
      waiting: [waitingLetter(4, { kind: 'answer', followUp: 'answer-1', oldDetails: BEHIND })],
    }));
    of.requests = of.requests.map((one) =>
      one.ref === refOf(2)
        ? { ...one, form: one.form && { ...one.form, oldDetails: BEHIND } }
        : one,
    );
    const { unmount } = await openApp(companyAt(4), pretend);
    expect(main()).toHaveTextContent(NOT_THERE_YET);
    expect(main()).not.toHaveTextContent('You can set it aside');
    unmount();
    await openApp(companyAt(2), pretend);
    expect(main()).toHaveTextContent(NOT_THERE_YET);
    expect(main()).toHaveTextContent('You can correct the text by hand');
  });

  it('says it beside the letter, and not once more in each line of the list', async () => {
    const { pretend } = letters({ [REMINDER]: BEHIND });
    await openApp(toCheck, pretend);
    expect(row(REMINDER)).not.toContain('details');
    await follow(new RegExp(`^${REMINDER}`));
    expect(main()).toHaveTextContent(NOT_THERE_YET);
    expect(main()).not.toHaveTextContent('Set it aside if');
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

describe('[review-approve] a follow-up whose subject has the old name', () => {
  const YOURS = 'The subject still has your old name, because it continues the earlier letters.';
  const subject = { subjectHasOldName: true } as const;
  const reminder = (at: number, more: Partial<WaitingLetterAnswer> = {}) =>
    waitingLetter(at, { kind: 'reminder', followUp: 'reminder', ...subject, ...more });

  it('says so beside the letter, and offers nothing for it', async () => {
    const { pretend } = zoeWith((of) => {
      giveLetters(of, 12);
      of.letters = of.letters.map((letter) =>
        letter.company === REMINDER ? { ...letter, ...subject } : letter,
      );
    });
    await openApp(toCheck, pretend);
    expect(row(REMINDER)).not.toContain('old');
    await follow(new RegExp(`^${REMINDER}`));
    expect(screen.getAllByText(YOURS)).toHaveLength(1);
    expect(main()).not.toHaveTextContent(/old details|if it should not go like this/);
    await follow(new RegExp(`^${ANSWER}`));
    expect(main()).not.toHaveTextContent('old name');
  });

  it('says so once on the page of the company, with and without the steps to send it', async () => {
    for (const byHandOnly of [false, true]) {
      const at = byHandOnly ? 1 : 4;
      const { pretend } = request(at, () => ({ waiting: [reminder(at, { byHandOnly })] }));
      const { unmount } = await openApp(companyAt(at), pretend);
      expect(screen.getAllByText(YOURS)).toHaveLength(1);
      expect(main()).not.toHaveTextContent(/old details|set it aside|correct it/i);
      unmount();
    }
  });

  it('says so with the steps to send it by hand, and does not advise to correct it', async () => {
    const { pretend } = zoeWith((of) => {
      of.letters = [reminder(1, { byHandOnly: true })];
    });
    await openApp(`${toCheck}/by-hand/${partOf(reminder(1))}`, pretend);
    expect(screen.getAllByText(YOURS)).toHaveLength(1);
    expect(main()).not.toHaveTextContent('You can correct it');
  });

  it('speaks of the old name where it is somebody else', async () => {
    const pretend = new PretendServer();
    const [zoe, ben] = [pretend.world.of(ZOE), pretend.world.of(BEN)];
    ben.person = { ...zoe.person, ...{ id: BEN, displayName: 'Ben Example' } };
    ben.requests = zoe.requests.map((one) =>
      one.ref === refOf(4) ? { ...one, waiting: [reminder(4)] } : one,
    );
    await openApp(companyAt(4, BEN), pretend);
    expect(main()).toHaveTextContent(YOURS.replace('your', 'the'));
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

  it('says right after "Save" that the letters may not have the newest details yet, until they have', async () => {
    const { pretend, of } = zoeWith(() => undefined);
    await openApp(setUp(), pretend);
    const title = 'The newest details may not be in the letters yet';
    expect(main()).not.toHaveTextContent(title);
    const before = of.requests;
    of.runs = [{ ...run('run-9', 'update_profile'), state: 'running' }];
    of.requests = before.map((one, at) =>
      at === 4 ? { ...one, waiting: [waitingLetter(4, { oldDetails: BEHIND })] } : one,
    );
    fireEvent.change(screen.getByLabelText('Full name'), { target: { value: 'Zoe Changed' } });
    await press('Save');
    expect(main()).toHaveTextContent(title);
    expect(main()).toHaveTextContent(
      'What waits for 1 company can still say what was there before',
    );
    expect(main()).not.toHaveTextContent(MAY_BE);
    of.requests = before;
    of.runs = [run('run-9', 'update_profile')];
    await later();
    await later();
    expect(main()).not.toHaveTextContent(title);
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
