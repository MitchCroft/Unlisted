import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countSomeAsSent } from '../server/pretend/counted.js';
import { openApp } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { NOW, ZOE, day, refOf, waitingLetter } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const SAYS = 'Counted as sent. Nobody knows whether it went.';
const pane = () => screen.getByRole('region', { name: /you chose$|^The letter/ });
/** Of the companies 6, 10 and 11, the letters only count as sent. */
const withCounted = (change: (pretend: PretendServer) => void = () => undefined) => {
  const pretend = new PretendServer();
  countSomeAsSent(pretend.world.of(ZOE));
  change(pretend);
  return pretend;
};
const company = (at: number) => `/people/${ZOE}/companies/${refOf(at)}`;
const rowOf = (name: RegExp | string) => screen.getByRole('link', { name });

describe('[review-approve] a letter that only counts as sent, in "Sent letters"', () => {
  it('says so in its row, above its text and in the number of letters', async () => {
    await openApp(`/people/${ZOE}/sent`, withCounted());
    expect(
      screen.getByRole('heading', { name: '3 letters sent, 4 counted as sent' }),
    ).toBeVisible();
    expect(rowOf(/^Reminded Example.*Reminder, counted as sent$/)).toBeVisible();
    expect(rowOf(/^Quiet Example Lists.*First letter, counted as sent$/)).toBeVisible();
    expect(rowOf(/^Imaginary Background Checks/)).not.toHaveTextContent('counted');
    expect(pane()).toHaveTextContent(SAYS);
    expect(within(pane()).getByText('Counted as sent')).toBeVisible();
    expect(within(pane()).queryByText('Sent')).toBeNull();
  });

  it('is not said of one that went', async () => {
    await openApp(`/people/${ZOE}/sent`, withCounted());
    fireEvent.click(rowOf(/^Imaginary Background Checks/));
    expect(await within(pane()).findByText('Sent')).toBeVisible();
    expect(pane()).not.toHaveTextContent(/count/i);
  });

  it('has a title of its own when no letter went for certain', async () => {
    const pretend = withCounted(({ world }) => {
      const of = world.of(ZOE);
      of.sent = of.sent.filter(({ ref }) => ref === refOf(10));
    });
    await openApp(`/people/${ZOE}/sent`, pretend);
    expect(screen.getByRole('heading', { name: '1 letter counted as sent' })).toBeVisible();
  });
});

describe('[review-approve] a letter that only counts as sent, on the page of its company', () => {
  const complete = () => {
    fireEvent.click(within(pane()).getByRole('radio', { name: 'Complete' }));
  };

  it('says so in the state, on the line and in what happened', async () => {
    await openApp(company(10), withCounted());
    expect(pane()).toHaveTextContent('Counted as sent, and waiting');
    expect(pane()).toHaveTextContent('Counted as sent 10 Dec');
    expect(pane()).toHaveTextContent(`The first letter${SAYS} To privacy10@example.org`);
    expect(pane()).toHaveTextContent('on 9 January: a reminder is written');
    complete();
    expect(pane()).toHaveTextContent(`The first letter${SAYS}`);
    expect(pane().textContent).not.toMatch(/\bwent \d|letter went|has gone/i);
  });

  it('says what is left when the reminder only counts as well, and has no date for a complaint', async () => {
    await openApp(company(11), withCounted());
    expect(pane()).toHaveTextContent(
      'Nobody knows whether the first letter or the reminder went. Unlisted writes no other reminder, but you can still complain by yourself.',
    );
    complete();
    expect(pane()).toHaveTextContent(`A reminder${SAYS}`);
    expect(pane()).not.toHaveTextContent('You can complain');
    expect(pane().textContent).not.toMatch(/letter went|reminder went|has gone/i);
  });

  it('says of the notes of the tool that they do not tell it', async () => {
    await openApp(company(10), withCounted());
    const says = 'The tool notes a letter that only counts as sent in the same words';
    expect(pane()).toHaveTextContent(says);
  });

  it('says nothing of it for a company whose letter went', async () => {
    await openApp(company(10));
    expect(pane()).toHaveTextContent('The first letter went');
    expect(pane()).toHaveTextContent('Went 10 Dec');
    expect(pane()).not.toHaveTextContent(/counts? as sent|counted/i);
  });
});

describe('[review-approve] a letter that only counts as sent, on the overview and in the list', () => {
  it('is not among those that have the letter', async () => {
    await openApp(`/people/${ZOE}`, withCounted());
    expect(document.body).toHaveTextContent(
      '2 have time to answer. The letters to them only count as sent. Nobody knows whether they went.',
    );
    expect(document.body).not.toHaveTextContent('have the letter');
  });

  it('says it of the one that it is about', async () => {
    const pretend = withCounted(({ world }) => {
      const of = world.of(ZOE);
      of.requests = of.requests.map((request) => {
        const { countedAsSent: _, ...went } = request;
        return request.ref === refOf(11) ? went : request;
      });
    });
    await openApp(`/people/${ZOE}`, pretend);
    expect(document.body).toHaveTextContent(
      '2 have time to answer. The letter to 1 of them only counts as sent. Nobody knows whether it went.',
    );
  });

  it('stands at the end of its row, and the hint of the group does not say that it has gone', async () => {
    await openApp(`/people/${ZOE}/companies`, withCounted());
    expect(rowOf(/^Quiet Example Lists/)).toHaveTextContent('counted as sent 10 Dec');
    expect(document.body).toHaveTextContent('or counts as sent where nobody knows whether it went');
  });

  it('has a sign of its own on the lines, which is explained only where it is', async () => {
    const signs = () =>
      within(screen.getByRole('list', { name: 'What the signs on the lines mean' })).queryByText(
        /^Counted as sent/,
      );
    const { unmount } = await openApp(`/people/${ZOE}/companies`);
    fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    expect(signs()).toBeNull();
    unmount();
    await openApp(`/people/${ZOE}/companies`, withCounted());
    fireEvent.click(screen.getByRole('radio', { name: 'Timeline' }));
    expect(signs()).toBeVisible();
    const row = rowOf(/^Quiet Example Lists/);
    expect(row.querySelector('.ui-mark-counted')).not.toBeNull();
    expect(row.querySelector('.ui-mark-went')).toBeNull();
  });
});

describe('[review-approve] the same letter once more, where the first only counts as sent', () => {
  const again = { at: day(6), countedAsSent: true } as const;
  const twice = 'Nobody knows whether it went. If it goes now, they may get it twice.';

  it('says so beside the letter and in its row', async () => {
    await openApp(`/people/${ZOE}/letters/${refOf(6)}`, withCounted());
    expect(pane()).toHaveTextContent(`counts as sent to this company since 6 December. ${twice}`);
    expect(rowOf(/^Specimen Contacts/)).toHaveTextContent('Counts as sent');
    expect(document.body).not.toHaveTextContent('went to this company');
  });

  it('says so to somebody who sends it by hand, and on the page of the company', async () => {
    const letter = waitingLetter(1, { byHandOnly: true, wentAlready: again });
    const pretend = withCounted(({ world }) => {
      const of = world.of(ZOE);
      of.requests = of.requests.map((request) =>
        request.ref === refOf(1) ? { ...request, waiting: [letter] } : request,
      );
    });
    await openApp(company(1), pretend);
    expect(pane()).toHaveTextContent(twice);
  });

  it('says so of one that goes to a new address', async () => {
    const pretend = withCounted(({ world }) => {
      const of = world.of(ZOE);
      const letter = waitingLetter(0, { goesAgain: again });
      of.letters = [letter];
      of.requests = of.requests.map((request) =>
        request.ref === refOf(0) ? { ...request, waiting: [letter] } : request,
      );
    });
    const { unmount } = await openApp(`/people/${ZOE}/letters/${refOf(0)}`, pretend);
    const says = 'counts as sent since 6 December, and nobody knows whether it went';
    expect(pane()).toHaveTextContent(says);
    unmount();
    await openApp(company(0), pretend);
    expect(pane()).toHaveTextContent('The request to them counts as sent, and nobody knows');
  });
});
