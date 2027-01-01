import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, refOf } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

/** The company that Zoe can complain about. */
const AT = `/people/${ZOE}/companies/${refOf(6)}`;
const OVERVIEW = `/people/${ZOE}`;
const PUT_AWAY = 'Put this away';
const BRING_BACK = 'Bring it back';

const pane = () => screen.getByRole('region', { name: /you chose$/ });
const inPane = () => within(pane());
const press = async (name: string) => {
  fireEvent.click(inPane().getByRole('button', { name }));
  await settled();
};
/** What the page says, without the line about the last look into the mailbox, which is always there. */
const said = () =>
  screen
    .getAllByRole('status')
    .map(({ textContent }) => textContent)
    .filter((text) => text !== '' && !text.startsWith('Last look for replies'));
/** The pretend server where all that Zoe has is a complaint. */
const onlyComplaint = () => {
  const pretend = new PretendServer();
  const of = pretend.world.of(ZOE);
  of.requests = of.requests.filter(({ toDo }) => toDo === 'complain');
  return pretend;
};

describe('[dashboard] putting a complaint away', () => {
  it('takes it out of what there is to do, and leaves the company where it was', async () => {
    const { changes } = await openApp(`${OVERVIEW}/${refOf(6)}`);
    expect(screen.getByRole('link', { name: /Complain about/ })).toBeInTheDocument();
    await press(PUT_AWAY);
    expect(changes()).toEqual([
      {
        method: 'PUT',
        url: `/api/people/${ZOE}/requests/${refOf(6)}/complaint`,
        body: { isPutAway: true },
      },
    ]);
    expect(screen.queryByRole('link', { name: /Complain about/ })).toBeNull();
    expect(said()).toEqual(['Specimen Contacts is put away. You find it under “Companies”.']);
    expect(pane()).toHaveTextContent('No result after the reminder');
    expect(inPane().getByRole('heading', { name: 'The complaint is put away' })).toBeVisible();
    expect(screen.getByRole('link', { name: /For 1 somebody can complain/ })).toBeInTheDocument();
  });

  it('can be undone in the same place, with the keys', async () => {
    const { changes } = await openApp(AT);
    inPane().getByRole('button', { name: PUT_AWAY }).focus();
    await press(PUT_AWAY);
    const back = inPane().getByRole('button', { name: BRING_BACK });
    expect(back).toHaveFocus();
    await press(BRING_BACK);
    expect(changes().map(({ body }) => body)).toEqual([{ isPutAway: true }, { isPutAway: false }]);
    expect(inPane().getByRole('button', { name: PUT_AWAY })).toHaveFocus();
    expect(said()).toEqual(['Specimen Contacts is among the things to do again.']);
  });

  it('stays beside the overview too, where nobody chose it and nothing is left to do', async () => {
    await openApp(OVERVIEW, onlyComplaint());
    await press(PUT_AWAY);
    expect(inPane().getByRole('button', { name: BRING_BACK })).toBeVisible();
    expect(said()).toEqual(['Specimen Contacts is put away. You find it under “Companies”.']);
  });

  it('is for helpers who may manage, and not for those who only look', async () => {
    const pretend = new PretendServer();
    const { person } = pretend.world.of(ZOE);
    person.mayDo = 'manage';
    const { unmount } = await openApp(AT, pretend);
    await press(PUT_AWAY);
    expect(inPane().getByRole('button', { name: BRING_BACK })).toBeInTheDocument();
    unmount();
    person.mayDo = 'view';
    await openApp(AT, pretend);
    expect(inPane().queryByRole('button', { name: BRING_BACK })).toBeNull();
    expect(pane()).toHaveTextContent('No result after the reminder');
  });

  it('says that it did not work, and leaves it where it is', async () => {
    const pretend = new PretendServer();
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'putComplaintAway');
    await openApp(AT, pretend);
    await press(PUT_AWAY);
    expect(inPane().getByRole('alert')).toHaveTextContent('DATABASE-02');
    expect(said()).toEqual([]);
    pretend.behave({ kind: 'works' }, 'putComplaintAway');
    await press(PUT_AWAY);
    expect(inPane().queryByRole('alert')).toBeNull();
    expect(inPane().getByRole('button', { name: BRING_BACK })).toBeInTheDocument();
  });

  it('shows the request as it is now when something has happened since', async () => {
    const pretend = new PretendServer();
    await openApp(AT, pretend);
    const of = pretend.world.of(ZOE);
    of.requests = of.requests.map((one) =>
      one.ref === refOf(6) ? { ...one, toDo: undefined } : one,
    );
    await press(PUT_AWAY);
    expect(said()).toEqual(['Something has changed here since. This is how it is now.']);
    expect(inPane().queryByRole('button', { name: PUT_AWAY })).toBeNull();
    expect(inPane().queryByRole('button', { name: BRING_BACK })).toBeNull();
  });
});
