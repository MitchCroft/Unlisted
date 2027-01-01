import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Refusal } from '@unlisted/core';
import { giveLetters } from '../server/pretend/many-requests.js';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, type PersonWorld } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const MYSELF = 'I looked myself, there is no answer (for all reminders)';

/** Zoe with an answer, two reminders and nine first letters, after a look that failed. */
function waiting(change: (of: PersonWorld) => void = () => undefined) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  giveLetters(of, 12);
  of.remindersWait = true;
  change(of);
  return { pretend, of };
}
const open = (pretend: PretendServer) => openApp(`/people/${ZOE}/letters`, pretend);
const main = () => screen.getByRole('main');
const button = (name: string) => screen.queryByRole('button', { name });
const press = async (name: string) => {
  const button = screen.getByRole('button', { name });
  // As a browser does.
  button.focus();
  fireEvent.click(button);
  await settled();
};
const later = async () => {
  act(() => {
    vi.advanceTimersByTime(5000);
  });
  await settled();
};

describe('[reminders-wait] [review-approve] reminders after a look that failed', () => {
  it('says why they wait, and lets the owner say that there is no answer', async () => {
    const app = await open(waiting().pretend);
    expect(main()).toHaveTextContent('Reminders wait');
    expect(main()).toHaveTextContent('a company may have answered');
    await press(MYSELF);
    expect(app.changes()).toEqual([
      expect.objectContaining({
        url: `/api/people/${ZOE}/replies/looked-myself`,
        body: { look: 'look-that-failed' },
      }),
    ]);
    expect(button(MYSELF)).toBeNull();
    const said = screen.getByText('The reminders do not wait any more.');
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('[failure-contract] does not count for another look, and shows what is so now', async () => {
    const { pretend, of } = waiting();
    await open(pretend);
    const refusal = { reason: 'another-look', details: {} } as unknown as Refusal;
    pretend.behave({ kind: 'refuses', refusal }, 'lookedMyself');
    of.remindersWait = false;
    await press(MYSELF);
    expect(screen.getByRole('alert')).toHaveTextContent('So that does not count for it.');
    expect(main()).not.toHaveTextContent('Reminders wait');
    expect(main()).not.toHaveTextContent('do not wait any more');
  });

  it('[failure-contract] shows with its code why it could not be noted', async () => {
    const { pretend } = waiting();
    await open(pretend);
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'lookedMyself');
    await press(MYSELF);
    expect(screen.getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(button(MYSELF)).toBeEnabled();
  });

  it('[failure-contract] sees that it is noted when only the answer got lost', async () => {
    const { pretend } = waiting();
    await open(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'lookedMyself');
    await press(MYSELF);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(main()).toHaveTextContent('The reminders do not wait any more.');
  });

  it('[failure-contract] says that it is not known, and asks until it is', async () => {
    const { pretend } = waiting();
    await open(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'lookedMyself');
    pretend.behave({ kind: 'no-connection' }, 'letters');
    await press(MYSELF);
    expect(main()).toHaveTextContent('does not know whether it is noted that you looked');
    expect(main()).not.toHaveTextContent('It is not noted');
    expect(main()).toHaveTextContent('could not ask just now whether reminders still wait');
    pretend.behave({ kind: 'works' }, 'letters');
    await later();
    expect(main()).not.toHaveTextContent('does not know whether');
    expect(main()).toHaveTextContent('The reminders do not wait any more.');
  });

  it('[failure-contract] does not say that it did not look beside a look that is on', async () => {
    const { pretend, of } = waiting((it) => (it.takesLong = true));
    await open(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'lookForReplies');
    await press('Check now');
    expect(main()).toHaveTextContent('Unlisted is looking for replies.');
    expect(main()).not.toHaveTextContent('Unlisted did not look');
    expect(main()).not.toHaveTextContent('does not know whether');
    of.lookEnds = { state: 'failed', outcome: 'It broke off.', problemCode: 'MAILBOX-01' };
    of.finishWork?.();
    await later();
    expect(main()).toHaveTextContent('The last look for replies did not work');
    expect(main()).not.toHaveTextContent('does not know whether');
  });

  it('only says that a look is on, as long as it is, and then that they can go', async () => {
    const { pretend, of } = waiting((it) => (it.takesLong = true));
    await open(pretend);
    await press('Check now');
    expect(main()).toHaveTextContent('Unlisted is looking for replies. Reminders wait until then.');
    expect(main()).not.toHaveTextContent('did not work');
    expect(button(MYSELF)).toBeNull();
    expect(button('Check now')).toBeNull();
    await later();
    expect(main()).toHaveTextContent('Unlisted is looking for replies.');
    of.finishWork?.();
    await later();
    expect(main()).toHaveTextContent('The reminders do not wait any more.');
  });

  it('marks a letter that came while the look was on', async () => {
    const { pretend, of } = waiting((it) => (it.takesLong = true));
    const [first, ...others] = of.letters;
    if (first === undefined) throw new Error('There is no letter');
    of.letters = others;
    await open(pretend);
    await press('Check now');
    expect(main()).not.toHaveTextContent('New since you looked');
    of.letters = [first, ...others];
    of.finishWork?.();
    await later();
    expect(screen.getAllByText('New since you looked')).toHaveLength(1);
  });

  it('says it again when the next look fails too', async () => {
    const { pretend, of } = waiting((it) => {
      it.takesLong = true;
      it.lookEnds = { state: 'failed', outcome: 'It did not work.', problemCode: 'MAILBOX-01' };
    });
    await open(pretend);
    await press('Check now');
    of.finishWork?.();
    await later();
    expect(main()).toHaveTextContent('The last look for replies did not work');
    expect(button(MYSELF)).toBeEnabled();
  });

  it('leaves saying so to the owner, and the look to whoever manages', async () => {
    const { pretend, of } = waiting((it) => (it.person.mayDo = 'manage'));
    const { unmount } = await open(pretend);
    expect(button(MYSELF)).toBeNull();
    expect(button('Check now')).toBeEnabled();
    unmount();
    of.person.mayDo = 'view';
    await open(pretend);
    expect(main()).toHaveTextContent('Reminders wait');
    expect(button('Check now')).toBeNull();
  });

  it('is only there beside reminders', async () => {
    const { pretend, of } = waiting();
    of.letters = of.letters.filter(({ kind }) => kind !== 'reminder');
    await open(pretend);
    expect(main()).not.toHaveTextContent('Reminders wait');
  });
});
