import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Refusal } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, refOf, waitingLetter, type PersonWorld } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const TEXT = 'By post, 30 December:\nYour records are deleted.';
const pane = () => screen.getByRole('region', { name: 'The company you chose' });
const inPane = () => within(pane());
const address = (at: number) => `/people/${ZOE}/companies/${refOf(at)}`;
const press = async (name: string | RegExp) => {
  fireEvent.click(inPane().getByRole('button', { name }));
  await settled();
};
const dialog = () => within(screen.getByRole('dialog'));
const answer = async (name: string) => {
  fireEvent.click(dialog().getByRole('button', { name }));
  await settled();
};
const field = () => inPane().getByRole('textbox', { name: 'What they wrote or said' });
const noField = () => inPane().queryByRole('textbox', { name: 'What they wrote or said' });
const type = (text: string) => {
  fireEvent.change(field(), { target: { value: text } });
};

/** Opens a request with the form for an answer, and the text in it. */
async function adding(
  at = 10,
  change: (of: PersonWorld, pretend: PretendServer) => void = () => undefined,
  text = TEXT,
) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  change(of, pretend);
  const app = await openApp(address(at), pretend);
  await press('Add an answer');
  type(text);
  const sent = () =>
    app
      .changes()
      .filter(({ url }) => url.endsWith('/reply'))
      .map(({ url, body }) => ({ ref: url.split('/').at(-2), body }));
  return { ...app, of, sent };
}
const wait = async () => {
  vi.advanceTimersByTime(5000);
  await settled();
};
const add = () => press('Add this answer');
const leave = async () => {
  const [link] = screen.getAllByRole('link', { name: /Overview/ });
  if (link === undefined) throw new Error('There is no way out');
  fireEvent.click(link);
  await settled();
};

describe('[add-answer] an answer that Unlisted did not find', () => {
  it('goes to its request as it was typed, and the page says what was made of it', async () => {
    const { sent } = await adding();
    await add();
    expect(sent()).toEqual([{ ref: refOf(10), body: { text: TEXT } }]);
    expect(pane()).toHaveTextContent('The answer is noted');
    expect(pane()).toHaveTextContent('Unlisted takes it to mean: “They say it is done”.');
    expect(pane()).toHaveTextContent('They say deleted');
    expect(noField()).toBeNull();
    expect(pane()).toContainElement(document.activeElement as HTMLElement);
  });

  it('can be added from the card of a request where their time is over', async () => {
    await openApp(address(6));
    await press('They did answer? Add it');
    expect(field()).toHaveFocus();
  });

  it('is for helpers too, and not for somebody who may only look', async () => {
    const pretend = new PretendServer();
    pretend.world.of(ZOE).person.mayDo = 'manage';
    const { unmount } = await openApp(address(10), pretend);
    await press('Add an answer');
    expect(field()).toBeVisible();
    unmount();
    pretend.world.of(ZOE).person.mayDo = 'view';
    await openApp(address(6), pretend);
    expect(inPane().queryByRole('button', { name: /Add/ })).toBeNull();
  });

  it('offers a look into the mailbox first, and shows what that brought', async () => {
    const { pretend, asked } = await adding();
    expect(pane()).toHaveTextContent('Did it come by email? Look for it first');
    const before = asked.filter(({ url }) => url.endsWith(`/requests/${refOf(10)}`)).length;
    await press('Check now');
    const after = asked.filter(({ url }) => url.endsWith(`/requests/${refOf(10)}`)).length;
    expect(after).toBeGreaterThan(before);
    // The words are still there.
    expect(field()).toHaveValue(TEXT);
    expect(pretend.world.of(ZOE).runs[0]?.kind).toBe('read_replies');
  });

  it.each([
    ['without a mailbox', { stuck: 'no-mailbox' }],
    ['to somebody who sends every letter by hand', { sendsByHand: true }],
  ] as const)('offers no look %s', async (_who, work) => {
    await adding(10, (of) => {
      of.work = work;
    });
    expect(pane()).not.toHaveTextContent('Look for it first');
    expect(inPane().queryByRole('button', { name: 'Check now' })).toBeNull();
  });

  it('says that the text is not kept where that was chosen', async () => {
    const { unmount } = await adding(10, (of) => {
      of.person.replyTexts = 'nothing';
    });
    expect(pane()).toHaveTextContent('The text itself is not kept');
    expect(pane()).not.toHaveTextContent('can read them');
    unmount();
    await adding();
    expect(pane()).not.toHaveTextContent('The text itself is not kept');
    expect(pane()).toHaveTextContent('Everybody who may see this person can read them.');
  });

  it.each([
    ['  \n ', 'Paste or type what they wrote first.'],
    ['x'.repeat(100_001), 'This is too long.'],
    ['a\u0001b', 'There is a character in it that is not text.'],
  ])('asks for something else before anything is sent', async (text, says) => {
    const { sent } = await adding(10, undefined, text);
    await add();
    expect(pane()).toHaveTextContent(says);
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(field()).toHaveValue(text);
    expect(sent()).toEqual([]);
  });
});

describe('[add-answer] [reply-classes] a letter that still waits', () => {
  it('is shown whole, and a yes is about exactly that letter', async () => {
    const { sent, of } = await adding(0);
    const letter = waitingLetter(0);
    await add();
    expect(screen.getByRole('dialog')).toHaveAccessibleName(
      'Did you send exactly this letter yourself?',
    );
    for (const words of [letter.to, letter.subject, 'Please delete what you hold about me.']) {
      expect(screen.getByRole('dialog')).toHaveTextContent(words);
    }
    await answer('Yes, I sent this letter');
    expect(sent()).toEqual([
      { ref: refOf(0), body: { text: TEXT } },
      { ref: refOf(0), body: { text: TEXT, sentMyself: letter.fingerprint } },
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pane()).toHaveTextContent('The answer is noted');
    expect(of.letters.some(({ ref }) => ref === refOf(0))).toBe(false);
  });

  it('stays as it is after a no, and so do the words', async () => {
    const { sent, of } = await adding(0);
    await add();
    await answer('No, I did not');
    expect(sent()).toHaveLength(1);
    expect(of.letters.some(({ ref }) => ref === refOf(0))).toBe(true);
    expect(pane()).toHaveTextContent('Nothing is noted');
    expect(pane()).toHaveTextContent('It may answer another company');
    expect(inPane().getByRole('link', { name: 'Find the company' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/companies`,
    );
    expect(field()).toHaveValue(TEXT);
  });

  it('does not say that they had nothing to answer, when the letter goes again to a new address', async () => {
    const { sent } = await adding(0, (of) => {
      const again = waitingLetter(0, { goesAgain: { at: '2026-12-04T10:00:00.000Z' } });
      of.requests = of.requests.map((one) =>
        one.ref === refOf(0) ? { ...one, waiting: [again] } : one,
      );
    });
    await add();
    expect(screen.getByRole('dialog')).toHaveTextContent('The request went to them before.');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('something that they got');
    await answer('No, I did not');
    expect(sent()).toHaveLength(1);
    expect(pane()).toHaveTextContent('The letter to their new address still waits');
    expect(pane()).not.toHaveTextContent('had nothing to answer');
    expect(field()).toHaveValue(TEXT);
  });

  it('can be the text of a form', async () => {
    const { sent } = await adding(2);
    await add();
    expect(screen.getByRole('dialog')).toHaveAccessibleName(
      'Did you send this text through their form yourself?',
    );
    await answer('Yes, I sent it');
    expect(sent()[1]?.body).toEqual({ text: TEXT, sentMyself: 'form-1' });
  });

  it('is asked about as it is now, not as it was when the page was opened', async () => {
    const { sent, of } = await adding(0);
    const newer = waitingLetter(0, { fingerprint: 'newer', text: 'Another text by now' });
    of.requests = of.requests.map((one) =>
      one.ref === refOf(0) ? { ...one, waiting: [newer] } : one,
    );
    await add();
    expect(screen.getByRole('dialog')).toHaveTextContent('Another text by now');
    await answer('Yes, I sent this letter');
    expect(sent()[1]?.body).toEqual({ text: TEXT, sentMyself: 'newer' });
  });

  it('is the letter that they answered, and not an answer that waits beside it', async () => {
    const { sent } = await adding(0, (of) => {
      const answer = waitingLetter(0, {
        ...{ kind: 'answer', followUp: 'answer-1', fingerprint: 'an-answer', text: 'Not this' },
      });
      of.requests = of.requests.map((one) =>
        one.ref === refOf(0) ? { ...one, waiting: [answer, ...one.waiting] } : one,
      );
    });
    await add();
    expect(screen.getByRole('dialog')).toHaveTextContent('Please delete what you hold about me.');
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Not this');
    await answer('Yes, I sent this letter');
    expect(sent()[1]?.body).toEqual({ text: TEXT, sentMyself: 'letter-0' });
  });

  it('is the one in the question after a yes, also when another one waits by then', async () => {
    const { sent, of } = await adding(0);
    await add();
    const newer = waitingLetter(0, { fingerprint: 'newer', text: 'Another text by now' });
    of.requests = of.requests.map((one) =>
      one.ref === refOf(0) ? { ...one, waiting: [newer] } : one,
    );
    fireEvent.click(inPane().getByRole('button', { name: 'Check now' }));
    await settled();
    expect(screen.getByRole('dialog')).not.toHaveTextContent('Another text by now');
    await answer('Yes, I sent this letter');
    expect(sent()[1]?.body).toEqual({ text: TEXT, sentMyself: 'letter-0' });
    expect(of.replies.some(({ ref }) => ref === refOf(0))).toBe(false);
    expect(field()).toHaveValue(TEXT);
  });

  it('can be set aside while the question is open, and then nothing is noted', async () => {
    const { of } = await adding(0);
    await add();
    of.requests = of.requests.filter(({ ref }) => ref !== refOf(0));
    await answer('Yes, I sent this letter');
    expect(inPane().getByRole('alert')).toHaveTextContent('The answer is not noted');
    expect(inPane().getByRole('alert')).toHaveTextContent('Its letter was set aside');
    expect(pane()).not.toHaveTextContent('Something went wrong');
    expect(field()).toHaveValue(TEXT);
  });

  it('is no question where it cannot be shown', async () => {
    const { sent } = await adding(10, (of) => {
      of.cannotShowWaiting = true;
    });
    await add();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(pane()).toHaveTextContent('cannot show it right now');
    expect(field()).toHaveValue(TEXT);
    expect(sent()).toHaveLength(1);
  });

  it('is asked about too when only the work found it', async () => {
    await adding(0, (of) => {
      of.requests = of.requests.map((one) =>
        one.ref === refOf(0) ? { ...one, waiting: [] } : one,
      );
      of.cannotAct = true;
      of.actEnds = { needs: { reason: 'still-waits' } };
    }).then(async ({ of }) => {
      const waiting = [waitingLetter(0)];
      const { requests } = of;
      await settled();
      of.runs = [];
      of.takesLong = true;
      await add();
      of.requests = requests.map((one) => (one.ref === refOf(0) ? { ...one, waiting } : one));
      of.finishWork?.();
      vi.advanceTimersByTime(1000);
      await settled();
    });
    expect(screen.getByRole('dialog')).toHaveAccessibleName(/exactly this letter/);
  });
});

describe('[add-answer] "The answer is noted"', () => {
  it('goes when the next thing is done', async () => {
    await adding(2, undefined, 'They want a made-up thing.');
    await add();
    await answer('Yes, I sent it');
    expect(pane()).toHaveTextContent('The answer is noted');
    await press(/Mark as read/);
    expect(pane()).not.toHaveTextContent('The answer is noted');
  });

  it('has no empty lines for who wrote it and about what', async () => {
    await adding(2, undefined, 'They want a made-up thing.');
    await add();
    await answer('Yes, I sent it');
    const words = inPane().getByRole('region', { name: /What they wrote on/ });
    expect(words).toHaveTextContent('They want a made-up thing.');
    expect(words).not.toHaveTextContent(/From|Subject/);
  });
});

describe('[add-answer] what is not noted', () => {
  const refused = (refusal: Refusal) => (_: PersonWorld, pretend: PretendServer) => {
    pretend.behave({ kind: 'refuses', refusal }, 'addReply');
  };

  it('names the company that a text is for, and leads there', async () => {
    await adding(10, undefined, `About ${refOf(11)}: we have it.`);
    await add();
    expect(pane()).toHaveTextContent('This looks like an answer about another request');
    expect(inPane().getByRole('link', { name: 'Reminded Example' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/${refOf(11)}`,
    );
    expect(pane()).toHaveTextContent('Copy the text first');
    expect(field()).toHaveValue(`About ${refOf(11)}: we have it.`);
  });

  it.each([
    [{ reason: 'same-answer', details: {} }, 'Unlisted has this answer already'],
    [{ reason: 'letters-changed', details: {} }, 'Something changed since this page was opened'],
    [{ reason: 'letters-on-their-way', details: {} }, 'Letters are on their way right now'],
    [{ reason: 'open-question', details: {} }, 'whether an earlier letter went'],
    [{ reason: 'still-telling', details: {} }, 'still noting what became of a letter'],
    [{ reason: 'wait', details: { seconds: 300 } }, 'Try again in 5 minutes'],
  ] satisfies [Refusal, string][])('says why in a sentence of its own: %s', async (why, says) => {
    await adding(10, refused(why));
    await add();
    expect(inPane().getByRole('alert')).toHaveTextContent(says);
    expect(field()).toHaveValue(TEXT);
  });

  it('[failure-contract] does not say that nothing happened when only the answer got lost', async () => {
    const { pretend, of } = await adding(10, (_, pretend) => {
      pretend.behave({ kind: 'loses-answer' }, 'addReply');
    });
    await add();
    expect(inPane().getByRole('alert')).toHaveTextContent(
      'Unlisted does not know whether it has the answer',
    );
    expect(inPane().getByRole('alert')).toHaveTextContent('it counts once');
    expect(pane()).not.toHaveTextContent(/not noted|Nothing is noted/);
    expect(field()).toHaveValue(TEXT);
    pretend.behave({ kind: 'works' }, 'addReply');
    await add();
    expect(pane()).toHaveTextContent('Unlisted has this answer already');
    expect(of.replies.filter(({ ref }) => ref === refOf(10))).toHaveLength(1);
  });

  it('[failure-contract] asks by itself what became of an answer that got lost', async () => {
    const { asked, of } = await adding(10, (of, pretend) => {
      of.takesLong = true;
      pretend.behave({ kind: 'loses-answer' }, 'addReply');
    });
    await add();
    expect(inPane().getByRole('alert')).toHaveTextContent('Look at the timeline');
    expect(pane()).not.toHaveTextContent('They say deleted');
    of.finishWork?.();
    await wait();
    expect(pane()).toHaveTextContent('They say deleted');
    expect(inPane().getByRole('alert')).toHaveTextContent('A new answer is in the timeline now');
    expect(field()).toHaveValue(TEXT);
    // The list beside it knows it too.
    expect(screen.getByRole('link', { name: /Quiet Example Lists/ })).toHaveTextContent(
      'answered 31 Dec',
    );
    const before = asked.length;
    await wait();
    expect(asked).toHaveLength(before);
  });

  it('keeps the words when the work did not get to its end, and says what to do', async () => {
    await adding(10, (of) => {
      of.cannotAct = true;
      of.actEnds = { outcome: 'This did not get to its end. Look at the history.' };
    });
    await add();
    expect(inPane().getByRole('alert')).toHaveTextContent('The answer is not in the timeline');
    expect(inPane().getByRole('alert')).toHaveTextContent('This did not get to its end.');
    expect(field()).toHaveValue(TEXT);
  });
});

describe('[add-answer] the words that somebody typed', () => {
  it('are asked about before somebody leaves, and are nowhere once they are noted', async () => {
    await adding();
    await leave();
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Leave without saving?');
    await answer('Go back');
    await add();
    const stored = [localStorage, sessionStorage].flatMap((all) => Object.values(all) as unknown[]);
    expect(stored.join()).not.toContain('By post');
    await press('Add an answer');
    expect(field()).toHaveValue('');
    await leave();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('go only after a question', async () => {
    await adding();
    await press('Cancel');
    expect(screen.getByRole('dialog')).toHaveAccessibleName('Throw this text away?');
    await answer('Go back');
    expect(field()).toHaveValue(TEXT);
    await press('Cancel');
    await answer('Throw it away');
    expect(noField()).toBeNull();
    expect(inPane().getByRole('button', { name: 'Add an answer' })).toBeVisible();
    // Without words there is nothing to ask.
    await press('Add an answer');
    await press('Cancel');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(noField()).toBeNull();
  });
});
