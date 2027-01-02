import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { keepRemindersBack } from '../server/pretend/request-answers.js';
import { NOW, ZOE, refOf, waitingLetter } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The company that has its letter, and whose reminder Zoe set aside. */
const AT = `/people/${ZOE}/companies/${refOf(10)}`;
const UNDO = 'Undo that';
const pane = () => screen.getByRole('region', { name: /you chose$/ });
const inPane = () => within(pane());
const press = async (name: string) => {
  fireEvent.click(inPane().getByRole('button', { name }));
  await settled();
};
const leftOut = (why?: 'unclear' | 'said'): PretendServer => {
  const pretend = new PretendServer();
  const reminder = waitingLetter(10, { kind: 'reminder', followUp: 'reminder' });
  keepRemindersBack(pretend.world.of(ZOE), [reminder], why);
  return pretend;
};

describe('[review-approve] a reminder that somebody set aside', () => {
  it('can be wanted again on the page of the company, and says what comes then', async () => {
    const { changes } = await openApp(AT, leftOut());
    expect(pane()).toHaveTextContent('None goes to this company until you undo that.');
    expect(inPane().getByRole('heading', { name: 'You set the reminder aside' })).toBeVisible();
    expect(pane()).toHaveTextContent('You set the reminder aside, so none went');
    await press(UNDO);
    expect(changes()).toEqual([
      {
        method: 'DELETE',
        url: `/api/people/${ZOE}/requests/${refOf(10)}/reminder-left-out`,
        body: undefined,
      },
    ]);
    expect(
      screen.getByText(
        /can get a reminder again. Unlisted writes one the next time it looks for what is due. It waits for your check before it goes.$/,
      ),
    ).toBeInTheDocument();
    expect(inPane().queryByRole('button', { name: UNDO })).toBeNull();
    expect(pane()).not.toHaveTextContent('You set the reminder aside');
  });

  it('says so in other words when nobody can tell any more', async () => {
    const pretend = leftOut('unclear');
    const { changes } = await openApp(AT, pretend);
    expect(
      inPane().getByRole('heading', { name: 'No reminder goes to this company' }),
    ).toBeVisible();
    expect(pane()).toHaveTextContent('We cannot tell any more whether you set the reminder aside.');
    expect(pane()).not.toHaveTextContent('You set the reminder aside');
    await press('Let the reminder go');
    expect(changes()).toHaveLength(1);
  });

  it('is only for whoever decides what goes', async () => {
    for (const mayDo of ['manage', 'view'] as const) {
      const pretend = leftOut();
      pretend.world.of(ZOE).person.mayDo = mayDo;
      const { unmount } = await openApp(AT, pretend);
      expect(pane()).toHaveTextContent(
        'The reminder was set aside. Only the owner of these requests can undo that.',
      );
      expect(pane()).toHaveTextContent('The reminder was set aside, so none went');
      expect(pane()).not.toHaveTextContent(/you set the reminder aside|until you/i);
      expect(inPane().queryByRole('button', { name: UNDO })).toBeNull();
      unmount();
    }
  });

  it('[reply-classes] promises no reminder while what somebody said about an answer keeps it back', async () => {
    const pretend = leftOut();
    const zoe = pretend.world.of(ZOE);
    const said = { meaning: 'refused', by: { is: 'you' }, at: NOW, replyId: 'reply-1' } as const;
    zoe.requests = zoe.requests.map((one) => (one.ref === refOf(10) ? { ...one, said } : one));
    const { unmount } = await openApp(AT, pretend);
    await press(UNDO);
    expect(screen.getByText(/^That is undone. No reminder goes to .* all the same/)).toBeVisible();
    expect(screen.queryByText(/can get a reminder again/)).toBeNull();
    unmount();

    // With nothing but that, there is nothing to undo here.
    await openApp(AT, leftOut('said'));
    expect(inPane().queryByRole('button', { name: UNDO })).toBeNull();
    expect(pane()).not.toHaveTextContent(/set the reminder aside/i);
  });

  it('says that it did not work, and stays', async () => {
    const pretend = leftOut();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'letReminderGo');
    await openApp(AT, pretend);
    await press(UNDO);
    expect(inPane().getByRole('alert')).toHaveTextContent('DATABASE-02');
    pretend.behave({ kind: 'works' }, 'letReminderGo');
    await press(UNDO);
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(inPane().queryByRole('button', { name: UNDO })).toBeNull();
  });
});
