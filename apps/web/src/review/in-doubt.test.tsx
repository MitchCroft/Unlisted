import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ROUTES, type RefusedLetter, type SendingEnded } from '@unlisted/core';
import { nameOnly } from '../letters/letters.js';
import { Server } from '../server/send.js';
import { ENDS } from '../server/pretend/made-up-sends.js';
import { giveLetters } from '../server/pretend/many-requests.js';
import { openApp, settled, type OpenedApp } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, nameOf, type PersonWorld } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const PAGE = `/people/${ZOE}/letters`;
const QUESTION = 'Which of these are in the folder “Sent” of your mailbox?';
/** In the order in which they were to go. */
const [ANSWER, REMINDER, OTHER, FIRST] = [
  'Amberfield People Search',
  'Birchfield Records',
  'Cedarfield Directory',
  'Doverfield Lists',
] as const;

const main = () => screen.getByRole('main');
const list = () => {
  const card = screen.getByRole('heading', { name: QUESTION, level: 3 }).parentElement;
  if (card === null) throw new Error('The question stands nowhere');
  return card;
};
/** The second list. */
const AGAIN = 'Which of these should go again?';
const again = () => {
  const card = screen.getByRole('heading', { name: AGAIN, level: 3 }).parentElement;
  if (card === null) throw new Error('The question stands nowhere');
  return card;
};
const boxes = () => within(list()).getAllByRole('checkbox');
const box = (name: string | RegExp) => within(list()).getByRole('checkbox', { name });
const tick = (...names: readonly (string | RegExp)[]) => {
  for (const name of names) fireEvent.click(box(name));
};
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const note = () => press(/^(Note: |None of )/);
const question = () => screen.getByRole('dialog');
const answer = async (name: string | RegExp) => {
  fireEvent.click(within(question()).getByRole('button', { name }));
  await settled();
};
const later = async () => {
  act(() => {
    vi.advanceTimersByTime(1000);
  });
  await settled();
};
const ANSWERS = /\/letters\/open(\/list|\/unsure)?$/;
/** What somebody has said about letters in doubt. */
const said = (app: OpenedApp) =>
  app
    .changes()
    .filter(({ url }) => ANSWERS.test(url))
    .map(({ body }) => body);

/** What another tab, or another admin, does in between. */
const elsewhere = async (pretend: PretendServer) => {
  const server = new Server({ fetch: pretend.fetch, onWhoChanged: vi.fn() });
  await server.send(ROUTES.whoIsSignedIn, {});
  return server;
};

/** A send of Zoe that was cut off before anything of it was known. */
async function cutOff(
  count: number,
  more: Partial<SendingEnded> = {},
  change: (of: PersonWorld) => void = () => undefined,
) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  giveLetters(of, count);
  change(of);
  of.sendEnds = (letters: readonly RefusedLetter[]) => ({
    ...ENDS['cut-off-at-once'](letters),
    ...more,
  });
  const app = await openApp(PAGE, pretend);
  await press(/^Send .*…$/);
  await answer(/^Send/);
  await later();
  await later();
  const sendId = of.sending.state === 'ended' ? of.sending.id : '';
  const letters = of.sending.state === 'ended' ? of.sending.open.map(nameOnly) : [];
  /** As a request names them, by their places in the list. */
  const named = (...places: readonly number[]) => letters.filter((_, at) => places.includes(at));
  return { app, named, of, pretend, sendId };
}

describe('[review-approve] several letters of which nobody knows whether they went', () => {
  it('are in one list with what helps to find each, and nothing is ticked', async () => {
    const { of } = await cutOff(4);
    const all = [...of.letters];
    expect(boxes()).toHaveLength(4);
    for (const each of boxes()) expect(each).not.toBeChecked();
    for (const [at, { company, subject, to }] of all.entries()) {
      // In the order in which they were to go.
      const its = box(company);
      expect(boxes()[at]).toBe(its);
      expect(its).toHaveAccessibleDescription(expect.stringContaining(to) as string);
      expect(its).toHaveAccessibleDescription(expect.stringContaining(subject) as string);
    }
    expect(list()).toHaveTextContent('in the order in which they were to go');
    expect(list()).toHaveTextContent(/letters from today, \d+:\d\d .m or later/);
    // No question for each of them any more.
    expect(screen.queryByRole('heading', { name: /^Did / })).toBeNull();
    expect(screen.queryByRole('button', { name: /^It (went|did not go)/ })).toBeNull();
  });

  it('say that a mailbox can have no copy, and name one that went for certain to compare with', async () => {
    await cutOff(4);
    expect(list()).toHaveTextContent('Some mail providers keep no copy');
    expect(list()).toHaveTextContent('If no letter from Unlisted is there at all');
  });

  it('name one that went for certain to compare with, and never one of which somebody only said so', async () => {
    const { app, of, pretend } = await cutOff(6, {}, (one) => {
      one.cannotBeTold = false;
    });
    if (of.sending.state !== 'ended') throw new Error('It has not ended');
    const { open } = of.sending;
    const went = open.slice(0, 2).map(nameOf);
    const saidToHaveGone = went.slice(0, 1).map((letter) => ({ ...letter, said: 'went' }));
    const body = { ...of.sending, went, saidToHaveGone, open: open.slice(2) };
    pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    app.unmount();
    await openApp(PAGE, pretend);
    expect(list()).toHaveTextContent(`If the letter to ${REMINDER}, which went for certain,`);
    expect(list()).not.toHaveTextContent(ANSWER);
    await press('None of them went…');
    expect(question()).toHaveTextContent(`If the letter to ${REMINDER}, which went for certain,`);
    expect(question()).toHaveTextContent('look again and say that you are not sure');
  });

  it.each([
    [4, { openAtMost: 2 }, 'At most 2 of them can have gone.'],
    [4, { openAtMost: 1 }, 'At most 1 of them can have gone.'],
    [4, { openAtMost: 4 }, 'All 4 can have gone.'],
    [2, { openAtMost: 2 }, 'Both can have gone.'],
    [4, { openAtMost: 0 }, 'By what Unlisted has noted, none of them can have gone.'],
  ])('say how many can have gone at most: of %i, %j', async (count, more, says) => {
    await cutOff(count, more);
    expect(list()).toHaveTextContent(says);
  });

  it('name no number when nobody can tell, and take any answer without a word about it', async () => {
    const { app, of, pretend } = await cutOff(3);
    const { openAtMost, ...body } = of.sending as SendingEnded;
    expect(openAtMost).toBe(3);
    pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    app.unmount();
    const again = await openApp(PAGE, pretend);
    expect(list()).toHaveTextContent('Unlisted cannot tell how many of them can have gone.');
    expect(list()).not.toHaveTextContent(/at most|\d of them/i);
    tick(ANSWER, REMINDER, OTHER);
    await note();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(again)).toHaveLength(1);
  });

  it('say so of one whose address and subject cannot be read', async () => {
    const { app, of, pretend } = await cutOff(3);
    const ended = of.sending as SendingEnded;
    const open = ended.open.map(({ subject: _, to: __, ...rest }) => rest);
    pretend.behave({ kind: 'answers', status: 200, body: { ...ended, open } }, 'sending');
    app.unmount();
    await openApp(PAGE, pretend);
    expect(box(ANSWER)).toHaveAccessibleDescription(
      'Answer. Its address and subject cannot be read any more.',
    );
  });

  it('are noted with one press: those that are ticked went, and the others did not go', async () => {
    const { app, named, sendId } = await cutOff(4);
    tick(ANSWER, OTHER);
    await press('Note: 2 went, 2 did not go');
    // Something is ticked, so nothing is asked once more.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(app)).toEqual([
      { sendId, went: named(0, 2), didNotGo: named(1, 3), cannotTell: [] },
    ]);
    expect(main()).toHaveTextContent(
      'Noted: 2 letters went, and 2 did not go and wait with the others.',
    );
    expect(screen.queryByRole('heading', { name: QUESTION })).toBeNull();
    // It goes on from here with the keys.
    expect(screen.getByText(/^Noted: /).closest('[tabindex="-1"]')).toHaveFocus();
    await later();
    await later();
    expect(screen.getByRole('heading', { name: '2 of 4 letters went', level: 1 })).toBeVisible();
    await press('Check the 2 letters that wait');
    expect(screen.getByRole('heading', { name: '2 letters to check' })).toBeVisible();
  });

  it('have one card for all that went while the removal tool learns it', async () => {
    const { app, of, pretend } = await cutOff(3);
    const ended = of.sending as SendingEnded;
    const toTell = ended.open.map((letter) => ({ ...nameOf(letter), said: 'went' as const }));
    const body = { ...ended, open: [], toTell, canCloseAnyway: false };
    pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    app.unmount();
    await openApp(PAGE, pretend);
    expect(screen.getByRole('heading', { name: 'Noting that 3 letters went' })).toBeVisible();
    expect(screen.getAllByRole('heading', { name: /^Noting/ })).toHaveLength(1);
  });

  it('take a tick back', async () => {
    const { app, named } = await cutOff(3);
    tick(ANSWER, REMINDER, ANSWER);
    await note();
    expect(said(app)).toMatchObject([{ went: named(1), didNotGo: named(0, 2) }]);
  });

  it('ask once more when nothing is ticked, with what follows, and note nothing before a yes', async () => {
    const { app, named, sendId } = await cutOff(3);
    await press('None of them went…');
    expect(screen.getByRole('dialog', { name: 'None of them went?' })).toBe(question());
    expect(question()).toHaveTextContent(
      'They wait with the others, and go when somebody presses Send the next time and says yes.',
    );
    expect(question()).toHaveTextContent('the company gets it twice');
    expect(question()).toHaveTextContent('no letter from Unlisted');
    await answer('Look again');
    expect(said(app)).toEqual([]);
    expect(boxes()).toHaveLength(3);
    await press('None of them went…');
    const yes = within(question()).getByRole('button', { name: 'None of them went' });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await settled();
    expect(said(app)).toEqual([{ sendId, went: [], didNotGo: named(0, 1, 2), cannotTell: [] }]);
    expect(main()).toHaveTextContent('Noted: 3 letters did not go and wait with the others.');
    // They wait, and nothing went by that.
    expect(app.changes().filter(({ url }) => url.endsWith('/letters/send'))).toHaveLength(1);
  });

  it('ask once more when more are ticked than can have gone, and then take it', async () => {
    const { app, named } = await cutOff(4, { openAtMost: 1 });
    tick(ANSWER, REMINDER);
    await press('Note: 2 went, 2 did not go…');
    expect(screen.getByRole('dialog', { name: 'Did 2 of them go?' })).toBe(question());
    expect(question()).toHaveTextContent('at most 1 of them can have gone');
    expect(question()).toHaveTextContent('look at the day and the time');
    await answer('Look again');
    expect(said(app)).toEqual([]);
    // What was ticked is still there.
    expect(box(ANSWER)).toBeChecked();
    await note();
    await answer('Note: 2 went, 2 did not go');
    expect(said(app)).toMatchObject([{ went: named(0, 1), didNotGo: named(2, 3) }]);
  });

  it('do not ask that when exactly as many are ticked', async () => {
    const { app } = await cutOff(4, { openAtMost: 2 });
    tick(ANSWER, REMINDER);
    await note();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(app)).toHaveLength(1);
  });

  it('let somebody be unsure about some without a stop for the others', async () => {
    const { app, named, of, sendId } = await cutOff(4);
    await press('I am not sure about some of them');
    expect(list()).toHaveTextContent('goes nowhere by itself');
    tick(ANSWER, `Not sure about ${REMINDER}`, `Not sure about ${OTHER}`);
    // It is the one or the other.
    tick(OTHER);
    expect(box(`Not sure about ${OTHER}`)).not.toBeChecked();
    tick(`Not sure about ${OTHER}`);
    expect(box(OTHER)).not.toBeChecked();
    await press('Note: 1 went, 1 did not go, 2 not sure');
    expect(said(app)).toEqual([
      { sendId, went: named(0), didNotGo: named(3), cannotTell: named(1, 2) },
    ]);
    expect(main()).toHaveTextContent(
      'Noted: 1 letter went, 1 did not go and waits with the others, and you are not sure about 2.',
    );
    // One question for those two, and nothing goes before that.
    expect(within(again()).getAllByRole('checkbox', { checked: false })).toHaveLength(2);
    for (const company of [REMINDER, OTHER]) {
      expect(within(again()).getByRole('checkbox', { name: company })).toBeVisible();
    }
    expect(screen.queryByRole('button', { name: /^(Send it again|Count it as sent)$/ })).toBeNull();
    expect(again()).toHaveTextContent('no letter goes for this person');
    expect(of.sending).toMatchObject({ open: { length: 2 } });
  });

  it('note that somebody is not sure about any of them with one press, and ask nothing', async () => {
    const { app, named, sendId } = await cutOff(3);
    await press('I am not sure about some of them');
    await press('I am not sure about the others');
    for (const company of [ANSWER, REMINDER, OTHER]) {
      expect(box(`Not sure about ${company}`)).toBeChecked();
    }
    await press('Note: 3 not sure');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(app)).toEqual([{ sendId, went: [], didNotGo: [], cannotTell: named(0, 1, 2) }]);
  });

  it('leave those as they are that are ticked when the others are not sure', async () => {
    await cutOff(3);
    tick(REMINDER);
    await press('I am not sure about some of them');
    await press('I am not sure about the others');
    expect(box(REMINDER)).toBeChecked();
    expect(box(`Not sure about ${REMINDER}`)).not.toBeChecked();
    expect(box(`Not sure about ${ANSWER}`)).toBeChecked();
  });

  it('ask once more when none is ticked and somebody is not sure about one', async () => {
    const { app, named } = await cutOff(3);
    await press('I am not sure about some of them');
    tick(`Not sure about ${ANSWER}`);
    await press('Note: 2 did not go, 1 not sure…');
    expect(question()).toHaveTextContent('None of the others went?');
    await answer('None of the others went');
    expect(said(app)).toMatchObject([{ went: [], didNotGo: named(1, 2), cannotTell: named(0) }]);
  });

  it('note none of it when somebody was faster, and say so where it can be seen', async () => {
    const { app, named, pretend, sendId } = await cutOff(4);
    tick(REMINDER);
    const other = await elsewhere(pretend);
    const faster = { sendId, went: named(1), didNotGo: named(0, 2), cannotTell: [] };
    const params = { personId: ZOE };
    expect(await other.send(ROUTES.sayWhichWent, { params, body: faster })).toMatchObject({
      ok: true,
    });
    await note();
    expect(said(app)).toHaveLength(1);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Your answer was not noted');
    expect(alert).toHaveTextContent('What you see now is up to date.');
    expect(alert.closest('[tabindex="-1"]')).toHaveFocus();
    expect(screen.queryByText(/^Noted: /)).toBeNull();
    // Only the one that the other tab has left is asked about, and that reads like one.
    expect(screen.queryByRole('heading', { name: QUESTION })).toBeNull();
    expect(
      screen.getByRole('heading', { name: `Did the first letter to ${FIRST} go?` }),
    ).toBeVisible();
  });

  it('keep what is ticked when the list has changed in between', async () => {
    const { app, named, pretend, sendId } = await cutOff(5);
    tick(REMINDER, FIRST);
    const other = await elsewhere(pretend);
    const faster = { sendId, went: named(1), didNotGo: named(0), cannotTell: [] };
    await other.send(ROUTES.sayWhichWent, { params: { personId: ZOE }, body: faster });
    await note();
    expect(screen.getByRole('alert')).toHaveTextContent('Your answer was not noted');
    expect(boxes()).toHaveLength(3);
    expect(box(FIRST)).toBeChecked();
    await press('Note: 1 went, 2 did not go');
    expect(said(app).at(-1)).toEqual({
      ...{ sendId, went: named(3), didNotGo: named(2, 4), cannotTell: [] },
    });
  });

  it('do not say that an answer was not noted when only the word about it got lost', async () => {
    const { pretend } = await cutOff(3);
    pretend.behave({ kind: 'loses-answer' }, 'sayWhichWent');
    tick(ANSWER);
    await note();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Unlisted did not say whether your answer was noted');
    expect(alert).not.toHaveTextContent('was not noted');
    expect(alert).toHaveTextContent('What you see now is up to date');
    // It was noted, so nothing is asked any more.
    expect(screen.queryByRole('heading', { name: QUESTION })).toBeNull();
    expect(screen.getByRole('heading', { name: '1 of 3 letters went', level: 1 })).toBeVisible();
  });

  it('do not call the page up to date without a connection, and take the same answer again', async () => {
    const { app, pretend } = await cutOff(3);
    tick(ANSWER);
    pretend.behave({ kind: 'no-connection' });
    await note();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Unlisted did not say whether your answer was noted');
    expect(alert).not.toHaveTextContent('up to date');
    expect(alert).toHaveTextContent('No answer counts twice');
    expect(box(ANSWER)).toBeChecked();
    pretend.behave({ kind: 'works' });
    await note();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(main()).toHaveTextContent('Noted: 1 letter went, and 2 did not go');
    expect(said(app)).toHaveLength(2);
  });

  it.each(['manage', 'view'] as const)(
    'are a question to read for somebody who may only %s, without answers',
    async (mayDo) => {
      const pretend = new PretendServer();
      const ben = pretend.world.of(BEN);
      ben.person.mayDo = mayDo;
      giveLetters(ben, 4);
      ben.sending = {
        ...{ state: 'ended', id: 'send-1', at: NOW, went: [], notDelivered: [], doubtful: [] },
        ...{ refused: [], refusedWhenAsked: [], setAside: [], toTell: [], canCloseAnyway: false },
        open: ben.letters.map((letter) => ({ ...nameOf(letter), said: 'nothing' })),
        ...{ stillWait: [], stopped: undefined, mayHaveGone: 'any', openAtMost: 3 },
      };
      await openApp(`/people/${BEN}/letters`, pretend);
      expect(screen.getByRole('heading', { name: 'Did these 4 letters go?' })).toBeVisible();
      expect(main()).toHaveTextContent('At most 3 of them can have gone.');
      expect(main()).toHaveTextContent('Only whoever added this person can say so.');
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByRole('button', { name: /^Note|went|sure/ })).toBeNull();
    },
  );
});

describe('[review-approve] one letter of which nobody knows whether it went', () => {
  it('is a question and no list, with what helps to find it', async () => {
    const { of } = await cutOff(1);
    const [letter] = of.letters;
    expect(
      screen.getByRole('heading', { name: `Did the answer to ${ANSWER} go?`, level: 3 }),
    ).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('heading', { name: QUESTION })).toBeNull();
    expect(main()).toHaveTextContent(`to ${letter?.to ?? ''}`);
    expect(main()).toHaveTextContent(`with the subject “${letter?.subject ?? ''}”`);
    expect(main()).toHaveTextContent(/Sending began today, \d+:\d\d .m\./);
    expect(main()).toHaveTextContent('Some mail providers keep no copy');
    expect(main()).not.toHaveTextContent(/them can have gone|can have gone\./);
  });

  it('asks once more when it cannot have gone by what is noted, and then takes it', async () => {
    const { app, named, sendId } = await cutOff(1, { openAtMost: 0 });
    expect(main()).toHaveTextContent('By what Unlisted has noted, it cannot have gone.');
    await press('It went');
    expect(screen.getByRole('dialog', { name: 'Did it go all the same?' })).toBe(question());
    await answer('Look again');
    expect(said(app)).toEqual([]);
    await press('It went');
    await answer('It went');
    expect(said(app)).toEqual([{ sendId, letters: named(0), said: 'went' }]);
  });

  it('takes the other answers at once', async () => {
    const { app } = await cutOff(1, { openAtMost: 0 });
    await press('It did not go');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(app)).toMatchObject([{ said: 'did-not-go' }]);
  });
});

describe('[review-approve] several letters of which somebody cannot tell whether they went', () => {
  const tickAgain = (...names: readonly string[]) => {
    for (const name of names) {
      fireEvent.click(within(again()).getByRole('checkbox', { name }));
    }
  };
  const ask = () => press(/go(es)? again|as sent/);
  const params = { personId: ZOE };
  /** Somebody has looked, and is not sure about any of them. */
  const unsure = async (count: number, more: Partial<SendingEnded> = {}) => {
    const its = await cutOff(count, more);
    await press('I am not sure about some of them');
    await press('I am not sure about the others');
    await note();
    return its;
  };
  /** Only what was said about what counts. */
  const counted = (app: OpenedApp) =>
    said(app).filter((body) => typeof body === 'object' && body !== null && 'sendAgain' in body);

  it('are in one list with what helps to tell them apart, and nothing is ticked', async () => {
    const { of } = await unsure(4);
    const all = of.sending.state === 'ended' ? of.sending.open : [];
    const ticks = within(again()).getAllByRole('checkbox');
    expect(ticks).toHaveLength(4);
    for (const [at, each] of ticks.entries()) {
      expect(each).not.toBeChecked();
      expect(each).toHaveAccessibleName(all[at]?.company);
      expect(each).toHaveAccessibleDescription(
        expect.stringContaining(all[at]?.to ?? 'no address') as string,
      );
    }
    expect(screen.queryByRole('heading', { name: /^Did / })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Send it again' })).toBeNull();
  });

  it('say that somebody can leave, and that nothing goes until there is an answer', async () => {
    const { app, of, pretend } = await unsure(4);
    expect(again()).toHaveTextContent('You can leave this page without an answer.');
    expect(again()).toHaveTextContent('Until there is one, no letter goes for this person.');
    const before = JSON.stringify(of.sending);
    app.unmount();
    const later = await openApp(PAGE, pretend);
    expect(later.changes()).toEqual([]);
    expect(JSON.stringify(of.sending)).toBe(before);
    expect(within(again()).getAllByRole('checkbox', { checked: false })).toHaveLength(4);
  });

  it.each([
    [4, { openAtMost: 2 }, 'At most 2 of them can have gone.'],
    [4, { openAtMost: 1 }, 'At most 1 of them can have gone.'],
    [4, { openAtMost: 4 }, 'All 4 can have gone.'],
    [2, { openAtMost: 2 }, 'Both can have gone.'],
    [4, { openAtMost: 0 }, 'By what Unlisted has noted, none of them can have gone.'],
  ])('say how many can have gone at most: of %i, %j', async (count, more, says) => {
    await unsure(count, more);
    expect(again()).toHaveTextContent(says);
    expect(again()).not.toHaveTextContent('Look all the same');
  });

  it('say nothing of a number when it cannot be known, neither before nor in the question', async () => {
    const { app, of, pretend } = await unsure(4);
    const { unsureAtMost, ...body } = of.sending as SendingEnded;
    expect(unsureAtMost).toBe(4);
    pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    app.unmount();
    await openApp(PAGE, pretend);
    expect(again()).not.toHaveTextContent(/can have gone|at most|cannot tell how many/i);
    await ask();
    expect(question()).not.toHaveTextContent(/can have gone|at most|at least/i);
  });

  it('are noted after one question that says what follows, with both numbers', async () => {
    const { app, named, sendId } = await unsure(4, { openAtMost: 1 });
    tickAgain(ANSWER);
    await press('1 goes again, 3 count as sent…');
    expect(screen.getByRole('dialog', { name: '1 goes again, and 3 do not?' })).toBe(question());
    expect(question()).toHaveTextContent(
      '1 letter waits with the others. It goes when somebody presses Send the next time and says yes, and it may arrive twice.',
    );
    expect(question()).toHaveTextContent(
      '3 letters count as sent. They do not go again, and the companies may never have got them.',
    );
    expect(question()).toHaveTextContent(
      'By what Unlisted has noted, at least 2 of these 3 never went.',
    );
    expect(question()).toHaveTextContent('Nothing goes now.');
    expect(counted(app)).toEqual([]);
    const yes = within(question()).getByRole('button', {
      name: 'Note: 1 goes again, 3 count as sent',
    });
    fireEvent.click(yes);
    fireEvent.click(yes);
    await settled();
    expect(counted(app)).toEqual([{ sendId, sendAgain: named(0), countAsSent: named(1, 2, 3) }]);
    expect(main()).toHaveTextContent(
      'Noted: 1 letter waits with the others and may arrive twice, and 3 count as sent.',
    );
    expect(screen.getByText(/^Noted: /).closest('[tabindex="-1"]')).toHaveFocus();
    expect(screen.queryByRole('heading', { name: AGAIN })).toBeNull();
    // Nothing went by that.
    expect(app.changes().filter(({ url }) => url.endsWith('/letters/send'))).toHaveLength(1);
  });

  it('ask the same when none is ticked, with what it means for the companies', async () => {
    const { app, named, sendId } = await unsure(4, { openAtMost: 1 });
    await press('All 4 count as sent…');
    expect(screen.getByRole('dialog', { name: 'None of them goes again?' })).toBe(question());
    expect(question()).toHaveTextContent('No letter goes again, so none arrives twice.');
    expect(question()).toHaveTextContent('All 4 letters count as sent.');
    expect(question()).toHaveTextContent('the companies may never have got them');
    expect(question()).toHaveTextContent('at least 3 of these 4 never went');
    await answer('Choose again');
    expect(counted(app)).toEqual([]);
    await press('All 4 count as sent…');
    await answer('Note: all 4 count as sent');
    expect(counted(app)).toEqual([{ sendId, sendAgain: [], countAsSent: named(0, 1, 2, 3) }]);
    expect(main()).toHaveTextContent('Noted: 4 letters count as sent, and none goes again.');
  });

  it('ask the same when all are ticked, with what it means for the companies', async () => {
    const { app, named, sendId } = await unsure(3);
    await press('Tick all');
    expect(within(again()).getAllByRole('checkbox', { checked: true })).toHaveLength(3);
    await press('All 3 go again…');
    expect(screen.getByRole('dialog', { name: 'All 3 go again?' })).toBe(question());
    expect(question()).toHaveTextContent(
      'All 3 letters wait with the others. They go when somebody presses Send the next time and says yes, and they may arrive twice.',
    );
    expect(question()).toHaveTextContent('No letter counts as sent.');
    expect(question()).not.toHaveTextContent('never');
    await answer('Note: all 3 go again');
    expect(counted(app)).toEqual([{ sendId, sendAgain: named(0, 1, 2), countAsSent: [] }]);
    expect(main()).toHaveTextContent(
      'Noted: 3 letters wait with the others, and may arrive twice.',
    );
    await press('Check the 3 letters that wait');
    expect(screen.getByRole('heading', { name: '3 letters to check' })).toBeVisible();
  });

  it('take all ticks back with one press, and one by one', async () => {
    const { app, named } = await unsure(3);
    await press('Tick all');
    await press('Untick all');
    expect(within(again()).getAllByRole('checkbox', { checked: false })).toHaveLength(3);
    tickAgain(ANSWER, REMINDER, ANSWER);
    await ask();
    await answer(/^Note: /);
    expect(counted(app)).toMatchObject([{ sendAgain: named(1), countAsSent: named(0, 2) }]);
  });

  it('read well when there are two of them', async () => {
    await unsure(2);
    await press('Both count as sent…');
    expect(question()).toHaveTextContent('Both letters count as sent.');
    await answer('Choose again');
    await press('Tick all');
    await press('Both go again…');
    expect(screen.getByRole('dialog', { name: 'Both go again?' })).toBe(question());
    await answer('Choose again');
    tickAgain(ANSWER);
    await press('1 goes again, 1 counts as sent…');
    expect(screen.getByRole('dialog', { name: '1 goes again, and 1 does not?' })).toBe(question());
    expect(question()).toHaveTextContent(
      '1 letter counts as sent. It does not go again, and the company may never have got it.',
    );
  });

  it('stay "counted as sent" and do not turn into "went" when it could not be noted, and after', async () => {
    const { app, of } = await unsure(3);
    of.cannotBeTold = true;
    tickAgain(ANSWER);
    await ask();
    await answer(/^Note: /);
    for (const company of [REMINDER, OTHER]) {
      expect(
        screen.getByRole('heading', {
          name: `Unlisted could not note that the letter to ${company} counts as sent`,
        }),
      ).toBeVisible();
    }
    expect(main()).not.toHaveTextContent(/letters? (to .*)?went/);
    of.cannotBeTold = false;
    const [tryAgain] = screen.getAllByRole('button', { name: 'Try again' });
    if (tryAgain === undefined) throw new Error('No button');
    fireEvent.click(tryAgain);
    await settled();
    expect(said(app).at(-1)).toMatchObject({ said: 'count-as-sent' });
    await later();
    await later();
    expect(screen.getByRole('region', { name: /^Counted as sent/ })).toBeVisible();
    expect(screen.queryByRole('region', { name: /^Went/ })).toBeNull();
  });

  it.each([
    ['count-as-sent', 'count-as-sent', 'Noting that 2 letters count as sent'],
    ['went', 'count-as-sent', 'Noting that 1 letter went, and 1 counts as sent'],
    ['went', undefined, 'Noting that 2 letters went'],
  ] as const)(
    'are called what they are while the removal tool learns it: %s, %s',
    async (...[one, two, title]) => {
      const { app, of, pretend } = await cutOff(2);
      const ended = of.sending as SendingEnded;
      const words = [one, two];
      const toTell = ended.open.map((letter, at) => {
        const word = words[at];
        return { ...nameOf(letter), ...(word === undefined ? {} : { said: word }) };
      });
      const body = { ...ended, open: [], toTell, canCloseAnyway: false };
      pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
      app.unmount();
      await openApp(PAGE, pretend);
      expect(screen.getByRole('heading', { name: title })).toBeVisible();
    },
  );

  it('send exactly those that the question was about, also when the page has looked again since', async () => {
    const { app: first, named, of, pretend, sendId } = await cutOff(5);
    const ended = of.sending as SendingEnded;
    const unsureOf = ended.open
      .slice(0, 4)
      .map((letter) => ({ ...letter, said: 'cannot-tell' as const }));
    const told = ended.open
      .slice(4)
      .map((letter) => ({ ...nameOf(letter), said: 'went' as const }));
    of.sending = { ...ended, open: unsureOf };
    // While the removal tool learns of another one, the page looks again each second.
    const shows = () => {
      const body = { ...of.sending, toTell: told };
      pretend.behave({ kind: 'answers', status: 200, body }, 'sending');
    };
    shows();
    first.unmount();
    const app = await openApp(PAGE, pretend);
    tickAgain(ANSWER);
    await ask();
    const says = question().textContent;
    // Somebody else answers for one, and this page learns it while the question is there.
    const other = await elsewhere(pretend);
    const faster = { sendId, letters: named(1), said: 'did-not-go' as const };
    await other.send(ROUTES.sayWhatWent, { params, body: faster });
    shows();
    await later();
    expect(within(again()).getAllByRole('checkbox', { hidden: true })).toHaveLength(3);
    expect(question().textContent).toBe(says);
    await answer(/^Note: /);
    expect(counted(app)).toEqual([{ sendId, sendAgain: named(0), countAsSent: named(1, 2, 3) }]);
    expect(screen.getByRole('alert')).toHaveTextContent('Your answer was not noted');
    // Nothing of it was noted, and what was ticked is still there.
    expect(within(again()).getAllByRole('checkbox')).toHaveLength(3);
    expect(within(again()).getByRole('checkbox', { name: ANSWER })).toBeChecked();
    await press('1 goes again, 2 count as sent…');
    await answer(/^Note: /);
    expect(counted(app).at(-1)).toEqual({ sendId, sendAgain: named(0), countAsSent: named(2, 3) });
  });

  it('do not say that an answer was not noted when only the word about it got lost', async () => {
    const { pretend } = await unsure(3);
    pretend.behave({ kind: 'loses-answer' }, 'sayWhatCounts');
    tickAgain(ANSWER);
    await ask();
    await answer(/^Note: /);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Unlisted did not say whether your answer was noted');
    expect(alert).toHaveTextContent('What you see now is up to date');
    expect(screen.queryByRole('heading', { name: AGAIN })).toBeNull();
  });

  it('stand beside the first question when some have no answer yet', async () => {
    const { app, named, of } = await cutOff(5);
    if (of.sending.state !== 'ended') throw new Error('It has not ended');
    const open = of.sending.open.map((letter, at) =>
      at < 3 ? { ...letter, said: 'cannot-tell' as const } : letter,
    );
    of.sending = { ...of.sending, open };
    app.unmount();
    const its = await openApp(PAGE, app.pretend);
    expect(boxes()).toHaveLength(2);
    expect(within(again()).getAllByRole('checkbox')).toHaveLength(3);
    await ask();
    await answer(/^Note: /);
    expect(counted(its)).toMatchObject([{ sendAgain: [], countAsSent: named(0, 1, 2) }]);
    expect(boxes()).toHaveLength(2);
  });

  it.each(['manage', 'view'] as const)(
    'are one question to read for somebody who may only %s, without answers',
    async (mayDo) => {
      const pretend = new PretendServer();
      const ben = pretend.world.of(BEN);
      ben.person.mayDo = mayDo;
      giveLetters(ben, 4);
      ben.sending = {
        ...{ state: 'ended', id: 'send-1', at: NOW, went: [], notDelivered: [], doubtful: [] },
        ...{ refused: [], refusedWhenAsked: [], setAside: [], toTell: [], canCloseAnyway: false },
        open: ben.letters.map((letter) => ({ ...nameOf(letter), said: 'cannot-tell' })),
        ...{ stillWait: [], stopped: undefined, mayHaveGone: 'any', unsureAtMost: 3 },
      };
      await openApp(`/people/${BEN}/letters`, pretend);
      expect(
        screen.getByRole('heading', { name: 'Should these 4 letters go again?' }),
      ).toBeVisible();
      expect(main()).toHaveTextContent('At most 3 of them can have gone.');
      expect(main()).toHaveTextContent('Only whoever added this person can say so.');
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByRole('button', { name: /again|as sent|Tick/ })).toBeNull();
    },
  );

  it('are a plain question with two buttons when it is one', async () => {
    const { app, named, sendId } = await cutOff(1);
    await press('I cannot tell');
    expect(screen.queryByRole('heading', { name: AGAIN })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getByRole('button', { name: 'Count it as sent' })).toBeVisible();
    await press('Send it again');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(said(app).at(-1)).toEqual({ sendId, letters: named(0), said: 'send-again' });
  });

  it('say of one that it cannot have gone, when that is known', async () => {
    await cutOff(1, { openAtMost: 0 });
    await press('I cannot tell');
    expect(main()).toHaveTextContent('By what Unlisted has noted, it cannot have gone.');
  });
});

describe('[review-approve] letters of a send that was cut off while the folder cannot be read', () => {
  const unreadable = async (count: number, change: (of: PersonWorld) => void = () => undefined) => {
    const its = await cutOff(count, {}, change);
    its.of.folderUnreadable = true;
    its.app.unmount();
    const app = await openApp(PAGE, its.pretend);
    return { ...its, app };
  };
  const CARD = 'The folder of this person cannot be read right now';

  it.each([1, 2, 4])(
    'are not called unknown, and nobody is asked about them: %i',
    async (count) => {
      const { of } = await unreadable(count);
      expect(screen.getByRole('heading', { name: CARD, level: 3 })).toBeVisible();
      expect(main()).toHaveTextContent('may have gone for certain');
      expect(main()).toHaveTextContent('no letter goes for this person');
      expect(main()).not.toHaveTextContent(/nobody knows/i);
      expect(main()).not.toHaveTextContent(/can have gone/);
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(
        screen.queryByRole('button', { name: /^(It |I |Note|None|Send it|Count)/ }),
      ).toBeNull();
      expect(screen.queryByRole('heading', { name: /^(Did|Which|Should) / })).toBeNull();
      // The list beside it does not say so either.
      expect(document.body).not.toHaveTextContent(/nobody knows/i);
      expect(screen.getByRole('region', { name: /^Cannot be read right now/ })).toBeVisible();
      // It asks by itself, and goes on from there.
      of.folderUnreadable = false;
      for (let second = 0; second < 5; second += 1) await later();
      expect(screen.queryByRole('heading', { name: CARD })).toBeNull();
      expect(screen.getByRole('heading', { name: count === 1 ? /^Did / : QUESTION })).toBeVisible();
    },
  );

  it('are not asked about either when somebody could not tell before', async () => {
    const { app, of, pretend } = await cutOff(3);
    if (of.sending.state !== 'ended') throw new Error('It has not ended');
    const open = of.sending.open.map((letter) => ({ ...letter, said: 'cannot-tell' as const }));
    of.sending = { ...of.sending, open };
    of.folderUnreadable = true;
    app.unmount();
    await openApp(PAGE, pretend);
    expect(screen.getByRole('heading', { name: CARD })).toBeVisible();
    expect(screen.queryByRole('heading', { name: AGAIN })).toBeNull();
  });

  it('take no answer from a page that was there before, and keep what is ticked', async () => {
    const { app, of } = await cutOff(3);
    tick(ANSWER);
    of.folderUnreadable = true;
    await note();
    expect(said(app)).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('Your answer was not noted');
    expect(screen.getByRole('alert')).toHaveTextContent('cannot be read right now');
    expect(screen.getByRole('heading', { name: CARD })).toBeVisible();
    expect(of.sending).toMatchObject({ open: { length: 3 }, toTell: [] });
    of.folderUnreadable = false;
    for (let second = 0; second < 5; second += 1) await later();
    expect(box(ANSWER)).toBeChecked();
    expect(box(REMINDER)).not.toBeChecked();
  });
});
