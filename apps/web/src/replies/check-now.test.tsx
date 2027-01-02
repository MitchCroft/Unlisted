import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Refusal, Stuck } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, ZOE, day, run, type PersonWorld } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

function zoe(change: (of: PersonWorld) => void = () => undefined) {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  change(of);
  return { pretend, of };
}
const open = (pretend: PretendServer) => openApp(`/people/${ZOE}`, pretend);
/** The note with this title, which says what Unlisted did not do. */
const notLooked = () => {
  const note = screen.getByText('Unlisted did not look').closest<HTMLElement>('[role]');
  if (note === null) throw new Error('There is no note');
  return note;
};
const main = () => screen.getByRole('main');
const checkNow = () => screen.queryByRole('button', { name: 'Check now' });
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
const refusing = (reason: string, details: object = {}) => {
  const { pretend } = zoe();
  const refusal = { reason, details } as unknown as Refusal;
  pretend.behave({ kind: 'refuses', refusal }, 'lookForReplies');
  return pretend;
};

describe('[check-now] [dashboard] looking for replies', () => {
  it('says when the last look was, what it brought, and looks at one press', async () => {
    const app = await open(zoe().pretend);
    expect(main()).toHaveTextContent(
      'Last look for replies: yesterday, 6:00 pm. There is no new reply.',
    );
    await press('Check now');
    expect(app.changes()).toEqual([
      expect.objectContaining({ method: 'POST', url: `/api/people/${ZOE}/replies/look` }),
    ]);
    expect(main()).toHaveTextContent('Last look for replies: today, 9:30 am.');
  });

  it('shows that it is on, then reads out what came, and the new things to do', async () => {
    const { pretend, of } = zoe((it) => {
      it.takesLong = true;
      it.lookEnds = { state: 'done', outcome: 'There is 1 new reply.', problemCode: undefined };
    });
    const [first] = of.requests;
    of.requests = of.requests.filter((one) => one !== first);
    await open(pretend);
    await press('Check now');
    expect(screen.getByText('Unlisted is looking for replies')).toBeVisible();
    expect(checkNow()).toBeNull();
    // The button that had the keys is gone, and they stay at its place.
    expect(document.activeElement).not.toBe(document.body);
    expect(main()).toContainElement(document.activeElement as HTMLElement);
    await later();
    expect(screen.getByText('Unlisted is looking for replies')).toBeVisible();

    of.finishWork?.();
    if (first !== undefined) of.requests = [first, ...of.requests];
    await later();
    await settled();
    const said = screen.getByText(/There is 1 new reply\./);
    expect(said.closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByText('Unlisted is looking for replies')).toBeNull();
    expect(checkNow()).toBeEnabled();
    expect(screen.getByRole('link', { name: /Check the letter/ })).toBeVisible();
  });

  it('says so while it waits for other work', async () => {
    const { pretend } = zoe((it) => {
      it.work = { running: { ...run('run-8', 'prepare'), state: 'running', outcome: undefined } };
      it.runs = [{ ...run('run-9', 'read_replies'), state: 'queued', outcome: undefined }];
    });
    await open(pretend);
    expect(main()).toHaveTextContent('Unlisted looks for replies as soon as it is done with that.');
    expect(checkNow()).toBeNull();
  });

  it('says that a look did not work, and offers the next one', async () => {
    const { pretend } = zoe((it) => {
      it.runs = [
        {
          ...run('run-9', 'read_replies'),
          state: 'failed',
          outcome: 'The mail server did not answer.',
          problemCode: 'MAILBOX-01',
        },
      ];
    });
    await open(pretend);
    const note = screen.getByText(/The last look for replies did not work/).closest('[role]');
    expect(note).toHaveTextContent('(MAILBOX-01)');
    expect(note).toHaveTextContent('The mail server did not answer.');
    await press('Check now');
    expect(screen.queryByText(/did not work/)).toBeNull();
    expect(main()).toHaveTextContent('There is no new reply.');
  });

  it('[failure-contract] says what to do where the set-up is not finished', async () => {
    await open(refusing('set-up-not-finished'));
    await press('Check now');
    const note = notLooked();
    expect(note).toHaveTextContent('The set-up is not finished yet.');
    expect(within(note).getByRole('link', { name: 'Go on with the set-up' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/set-up`,
    );
  });

  it('[failure-contract] leads the owner to a mailbox that is not ready', async () => {
    await open(refusing('mailbox-not-ready'));
    await press('Check now');
    const note = notLooked();
    expect(note).toHaveTextContent('No mailbox is connected that has passed its test.');
    expect(within(note).getByRole('link', { name: 'Look at the mailbox' })).toHaveAttribute(
      'href',
      `/people/${ZOE}/set-up#your-mailbox`,
    );
  });

  it('[failure-contract] tells a helper who can repair the mailbox', async () => {
    const pretend = refusing('mailbox-not-ready');
    pretend.world.of(ZOE).person.mayDo = 'manage';
    await open(pretend);
    await press('Check now');
    expect(main()).toHaveTextContent('Only whoever added Zoe Example can change that.');
    expect(screen.queryByRole('link', { name: 'Look at the mailbox' })).toBeNull();
  });

  it('[failure-contract] says how long to wait, and shows any other failure with its code', async () => {
    const pretend = refusing('wait', { seconds: 870 });
    await open(pretend);
    await press('Check now');
    expect(main()).toHaveTextContent('You can check again in 15 minutes.');
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'lookForReplies');
    await press('Check now');
    expect(screen.getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(main()).not.toHaveTextContent('You can check again in');
  });

  it.each<Stuck>([
    'no-details',
    'no-mailbox',
    'mailbox-refused',
    'reconnect-mailbox',
    'mailbox-not-ready',
    'on-hold',
  ])('offers no look that could not work: %s', async (stuck) => {
    await open(zoe((it) => (it.work = { stuck })).pretend);
    expect(checkNow()).toBeNull();
  });

  it('[mailbox] offers none to somebody who sends every letter by hand', async () => {
    await open(zoe((it) => (it.work = { sendsByHand: true, canFindReplies: true })).pretend);
    expect(checkNow()).toBeNull();
  });

  it('does not explain twice why the mailbox does not work', async () => {
    const { pretend } = zoe((it) => {
      it.work = { stuck: 'mailbox-refused' };
      it.runs = it.runs.filter(({ id }) => id !== 'run-4');
    });
    await open(pretend);
    expect(main()).toHaveTextContent(
      'Last look for replies: yesterday, 10:00 am. It did not work.',
    );
    expect(main()).not.toHaveTextContent('MAILBOX-02');
  });

  it('leaves somebody who may only look the line, without the button', async () => {
    const { pretend } = zoe((it) => (it.person.mayDo = 'view'));
    await open(pretend);
    expect(main()).toHaveTextContent('Last look for replies: yesterday');
    expect(checkNow()).toBeNull();
  });

  it('is not there before the first letters', async () => {
    await openApp(`/people/${BEN}`);
    expect(main()).not.toHaveTextContent('look for replies:');
    expect(checkNow()).toBeNull();
  });

  it('[failure-contract] keeps no result of the look before when a request gets lost', async () => {
    const { pretend, of } = zoe((it) => {
      it.takesLong = true;
      it.lookEnds = { state: 'failed', outcome: 'It broke off.', problemCode: 'MAILBOX-01' };
    });
    await open(pretend);
    pretend.behave({ kind: 'no-connection' }, 'replies');
    await press('Check now');
    of.finishWork?.();
    await later();
    await later();
    expect(main()).not.toHaveTextContent('There is no new reply');
    expect(main()).toHaveTextContent('Unlisted could not ask just now what the last look');
    expect(checkNow()).toBeNull();
    pretend.behave({ kind: 'works' }, 'replies');
    await later();
    expect(main()).toHaveTextContent('The last look for replies did not work');
    expect(main()).not.toHaveTextContent('could not ask');
  });

  it('[failure-contract] does so too for a look that somebody else asked for', async () => {
    const { pretend, of } = zoe((it) => {
      it.work = { running: { ...run('run-8', 'prepare'), state: 'running' } };
    });
    await open(pretend);
    pretend.behave({ kind: 'no-connection' }, 'replies');
    const theirs = { ...run('run-9', 'read_replies'), state: 'running' } as const;
    of.runs = [theirs, ...of.runs];
    of.work = { running: theirs };
    await later();
    of.runs = [{ ...theirs, state: 'failed', outcome: 'It broke off.' }, ...of.runs.slice(1)];
    of.work = {};
    await later();
    expect(main()).not.toHaveTextContent('There is no new reply');
    pretend.behave({ kind: 'works' }, 'replies');
    await later();
    expect(main()).toHaveTextContent('It broke off.');
  });

  it('[failure-contract] says so when the last look could not be loaded, and tries again', async () => {
    const { pretend } = zoe();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'replies');
    await open(pretend);
    const note = screen.getByRole('alert');
    expect(note).toHaveTextContent('Unlisted could not load the last look for replies');
    expect(note).toHaveTextContent('DATABASE-02');
    pretend.behave({ kind: 'works' }, 'replies');
    await press('Try again');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(main()).toHaveTextContent('There is no new reply.');
    expect(checkNow()).toBeEnabled();
    expect(document.activeElement).not.toBe(document.body);
  });

  it('[failure-contract] does not say that it did not look when only the answer got lost', async () => {
    const { pretend, of } = zoe((it) => (it.takesLong = true));
    await open(pretend);
    pretend.behave({ kind: 'loses-answer' }, 'lookForReplies');
    await press('Check now');
    expect(screen.getByText('Unlisted is looking for replies')).toBeVisible();
    expect(main()).not.toHaveTextContent('Unlisted did not look');
    expect(main()).not.toHaveTextContent('does not know whether');
    of.finishWork?.();
    await later();
    await settled();
    expect(main()).toHaveTextContent('Last look for replies: today, 9:30 am.');
    expect(main()).not.toHaveTextContent('does not know whether');
  });

  it('[failure-contract] says that it is not known while nothing shows that it looks', async () => {
    const { pretend } = zoe();
    await open(pretend);
    pretend.behave({ kind: 'no-connection' }, 'lookForReplies');
    await press('Check now');
    expect(main()).toHaveTextContent('Unlisted does not know whether it has begun to look');
    expect(main()).not.toHaveTextContent('Unlisted did not look');
    pretend.behave({ kind: 'works' }, 'lookForReplies');
    await press('Check now');
    expect(main()).not.toHaveTextContent('does not know whether');
    expect(main()).toHaveTextContent('Last look for replies: today, 9:30 am.');
  });

  it.each([
    [
      'before any letter went',
      (it: PersonWorld) => {
        it.requests = it.requests.map((one) => ({ ...one, sentAt: undefined }));
      },
    ],
    [
      'without a mailbox',
      (it: PersonWorld) => {
        it.mailbox = { state: 'none', settings: undefined, test: { state: 'never' } };
      },
    ],
  ])('[overview] says nothing of a look, and offers none, %s', async (_when, change) => {
    await open(
      zoe((it) => {
        it.runs = [];
        change(it);
      }).pretend,
    );
    expect(screen.getByRole('link', { name: /Check the letter/ })).toBeVisible();
    expect(main()).not.toHaveTextContent(/look(ed)? for replies/);
    expect(checkNow()).toBeNull();
  });

  it('[overview] still says what comes of a look that somebody asked for elsewhere', async () => {
    const { pretend } = zoe((it) => {
      it.requests = it.requests.map((one) => ({ ...one, sentAt: undefined }));
      it.work = { running: { ...run('run-8', 'prepare'), state: 'running', outcome: undefined } };
      it.runs = [{ ...run('run-9', 'read_replies'), state: 'queued', outcome: undefined }];
    });
    await open(pretend);
    expect(main()).toHaveTextContent('Unlisted looks for replies as soon as it is done with that.');
  });

  it('says so where there was no look lately', async () => {
    await open(zoe((it) => (it.runs = [])).pretend);
    expect(main()).toHaveTextContent('Unlisted has not looked for replies lately.');
    expect(checkNow()).toBeEnabled();
  });
});

describe('[unclear-mail] mail that belongs to no request', () => {
  const box = () => screen.getByText(/belongs? to no request$/).closest('details') as HTMLElement;

  it('has the number, the time of the look and the subjects, closed at first', async () => {
    const subjects = ['About <b>you</b>', ''];
    await open(zoe((it) => (it.unclearMail = { count: 4, subjects })).pretend);
    expect(box()).not.toHaveAttribute('open');
    expect(box()).toHaveTextContent('4 mails belong to no request');
    expect(box()).toHaveTextContent('The look of yesterday, 6:00 pm found them in the mailbox.');
    expect(
      within(box())
        .getAllByRole('listitem')
        .map(({ textContent }) => textContent),
    ).toEqual(['About <b>you</b>', 'No subject']);
    expect(box()).toHaveTextContent('And 2 more.');
    expect(box().querySelector('b')).toBeNull();
  });

  it('[isolation-rule-2] tells nobody but the owner what it is about', async () => {
    await open(zoe((it) => (it.person.mayDo = 'manage')).pretend);
    expect(box()).toHaveTextContent('1 mail belongs to no request');
    expect(box()).toHaveTextContent('Only whoever added Zoe Example sees the subjects.');
    expect(box()).not.toHaveTextContent('newsletter');
  });

  it('says so when the subjects are not known any more', async () => {
    await open(zoe((it) => (it.unclearMail = { count: 2, subjects: undefined })).pretend);
    expect(box()).toHaveTextContent('Their subjects are not here any more.');
  });

  it('gives no time after a look that failed, because an earlier one found it', async () => {
    const failed = { ...run('run-9', 'read_replies'), state: 'failed' } as const;
    await open(zoe((it) => (it.runs = [failed, ...it.runs])).pretend);
    expect(box()).toHaveTextContent('1 mail belongs to no request');
    expect(box()).not.toHaveTextContent('The look of');
  });

  it('is not there without such mail, and not while a look is on', async () => {
    const { unmount } = await open(
      zoe((it) => (it.unclearMail = { count: 0, subjects: [] })).pretend,
    );
    expect(screen.queryByText(/to no request$/)).toBeNull();
    unmount();
    const on = { ...run('run-9', 'read_replies', day(31)), state: 'running' } as const;
    await open(zoe((it) => (it.runs = [on, ...it.runs])).pretend);
    expect(screen.queryByText(/to no request$/)).toBeNull();
  });
});
