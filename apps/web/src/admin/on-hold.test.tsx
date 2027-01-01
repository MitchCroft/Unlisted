import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OnHoldAnswer } from '@unlisted/core';
import { openApp, settled } from '../server/pretend/open-app.js';
import { PretendServer } from '../server/pretend/pretend-server.js';
import { BEN, NOW, onHold } from '../server/pretend/world.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { texts, type Why } from './texts.js';

beforeEach(() => {
  setNarrow(false);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
});
afterEach(() => {
  vi.useRealTimers();
});

const LIST = '/admin/on-hold';
const PAGE = `${LIST}/${BEN}`;
const holding = (...people: readonly OnHoldAnswer[]) => {
  const pretend = new PretendServer();
  pretend.world.onHold = people;
  return pretend;
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await settled();
};
const title = () => screen.getByRole('heading', { level: 1 });
const page = () => screen.getByRole('main');

describe('[isolation-rule-7] the page "On hold" of an admin', () => {
  it('is in the menu, and leads to each person with the reason', async () => {
    await openApp('/');
    const [menu] = screen.getAllByRole('navigation');
    if (menu === undefined) throw new Error('Expected a menu');
    fireEvent.click(within(menu).getByRole('link', { name: 'On hold' }));
    await settled();
    expect(title()).toHaveTextContent('On hold');
    const row = within(page()).getByRole('link', { name: /Ben Example/ });
    expect(row).toHaveTextContent(/An older copy is in the folder.*Since 29 December/);
    fireEvent.click(row);
    await settled();
    expect(title()).toHaveTextContent('Ben Example');
  });

  it.each(Object.keys(texts.cases) as Why[])(
    'has the reason right under the name, then what to do, and then the rest: %s',
    async (why) => {
      await openApp(PAGE, holding(onHold({ why })));
      const { title: reason, check, text } = texts.cases[why];
      const [name, first, ...others] = within(page()).getAllByRole('heading');
      expect([name?.tagName, name?.textContent]).toEqual(['H1', 'Ben Example']);
      expect([first?.tagName, first?.textContent]).toEqual(['H2', reason]);
      // No level is left out, and no other heading looks like the reason.
      expect(others.map(({ tagName }) => tagName)).toEqual(others.map(() => 'H2'));
      expect(first?.parentElement).toHaveClass('ui-topic');
      expect(document.querySelectorAll('.ui-topic')).toHaveLength(1);
      expect(first?.nextElementSibling).toHaveTextContent(`${texts.checkFirst}: ${check}`);
      const words = page().textContent;
      const places = [reason, check, text, texts.folder, 'Noticed on'].map((part) =>
        words.indexOf(part),
      );
      expect(places).not.toContain(-1);
      expect(places).toEqual([...places].sort((a, b) => a - b));
    },
  );

  it('shows in the list why for each of several people, as what counts there', async () => {
    const why = Object.keys(texts.cases) as Why[];
    const id = (at: number) => `8a1d2c63-1b2c-4d3e-8f90-2d3e4f5a6b0${String(at)}`;
    await openApp(LIST, holding(...why.map((each, at) => onHold({ why: each, id: id(at) }))));
    const rows = within(page()).getAllByRole('link');
    expect(rows).toHaveLength(why.length);
    for (const [at, each] of why.entries()) {
      expect(rows[at]).toHaveTextContent(`Ben Example ${texts.cases[each].title} Since`);
      expect(rows[at]).toHaveClass('ui-row-told');
    }
  });

  it('says where the copy belongs, how old the one there is, and what follows, before any press', async () => {
    await openApp(PAGE);
    expect(page()).toHaveTextContent(`/data/people/${BEN}`);
    expect(page()).toHaveTextContent('The newest entry is from 20 December');
    expect(page()).toHaveTextContent('Letters that wait have to be checked again.');
    expect(page()).toHaveTextContent('may get a second one.');
    expect(page()).toHaveTextContent('Noticed on 29 December');
    expect(page()).toHaveTextContent('(RECORD-02)');
  });

  it.each(['older', 'other', 'lost', 'cannot-read'] as const)(
    'says that the newest copy normally lets the work go on, and what is left if not: %s',
    async (why) => {
      await openApp(PAGE, holding(onHold({ why })));
      expect(page()).toHaveTextContent('normally goes on by itself');
      expect(page()).toHaveTextContent('“Use what is there” is the last step');
    },
  );

  it.each(['cut-off', 'unknown', 'damaged'] as const)(
    'never says that a copy is enough where it is not: %s',
    async (why) => {
      await openApp(PAGE, holding(onHold({ why })));
      expect(page()).not.toHaveTextContent('normally goes on by itself');
      expect(screen.getByRole('heading', { name: 'The last step' })).toBeInTheDocument();
      expect(screen.queryByRole('heading', { name: 'If there is no other copy' })).toBeNull();
    },
  );

  it('asks for no copy from before the work that was cut off', async () => {
    await openApp(PAGE, holding(onHold({ why: 'cut-off' })));
    expect(page()).toHaveTextContent('nothing newer exists');
    expect(page()).toHaveTextContent('Do not put back a copy from before the last work');
    expect(page()).not.toHaveTextContent('how to put a copy back');
    expect(page()).toHaveTextContent('(RECORD-02)');
  });

  it('says that everybody is written to again whenever nothing is there', async () => {
    const held = onHold({ why: 'cut-off', fingerprint: undefined, lastEntryOn: undefined });
    await openApp(PAGE, holding(held));
    expect(page()).toHaveTextContent('Every company is written to again');
    expect(page()).not.toHaveTextContent('A few companies');
  });

  it('sends one request, however often somebody presses', async () => {
    let answerNow: () => void = () => undefined;
    const pretend = new PretendServer(() => new Promise((resolve) => (answerNow = resolve)));
    pretend.world.onHold = [onHold()];
    // The answer waits for the test, so that a slow machine changes nothing.
    pretend.behave({ kind: 'slow', ms: 20 }, 'useWhatIsThere');
    const { changes } = await openApp(PAGE, pretend);
    await press('Use what is there…');
    await press('Use what is there');
    expect(changes()).toHaveLength(1);
    const yes = screen.getByRole('button', { name: 'Use what is there' });
    expect(yes).toBeDisabled();
    fireEvent.click(yes);
    answerNow();
    await waitFor(() => {
      expect(title()).toHaveTextContent('goes on');
    });
    expect(changes()).toHaveLength(1);
  });

  it('puts the focus on what has changed after "Look at the folder again"', async () => {
    const pretend = holding(onHold());
    await openApp(PAGE, pretend);
    const button = 'Look at the folder again';
    await press(button);
    expect(document.activeElement).toHaveTextContent(/^Looked just now/);
    pretend.world.onHold = [onHold({ why: 'cut-off' })];
    await press(button);
    expect(document.activeElement).toHaveTextContent(/^The last work was cut off/);
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'peopleOnHold');
    await press(button);
    expect(document.activeElement).toContainElement(screen.getByRole('alert'));
    pretend.behave({ kind: 'works' }, 'peopleOnHold');
    pretend.world.onHold = [];
    await press(button);
    expect(document.activeElement).toBe(title());
  });

  it('puts the focus on what has changed after "Use what is there"', async () => {
    const pretend = holding(onHold());
    await openApp(PAGE, pretend);
    await press('Use what is there…');
    pretend.world.onHold = [onHold({ fingerprint: 'made-up-2' })];
    await press('Use what is there');
    expect(document.activeElement).toContainElement(screen.getByRole('alert'));
    await press('Use what is there…');
    await press('Use what is there');
    expect(title()).toHaveTextContent('goes on');
    expect(document.activeElement).toBe(title());
  });

  it('uses what was on the page after one question', async () => {
    const { changes } = await openApp(PAGE);
    await press('Use what is there…');
    expect(changes()).toEqual([]);
    expect(screen.getByRole('dialog')).toHaveTextContent('This cannot be undone');
    await press('Use what is there');
    expect(changes()).toEqual([
      {
        method: 'POST',
        url: `/api/admin/on-hold/${BEN}/use`,
        body: { fingerprint: 'made-up-1' },
      },
    ]);
    expect(title()).toHaveTextContent('The work for Ben Example goes on');
  });

  it('asks once more when nothing is there, because everybody is written to again', async () => {
    const lost = onHold({ why: 'lost', fingerprint: undefined, lastEntryOn: undefined });
    const { changes } = await openApp(PAGE, holding(lost));
    expect(page()).toHaveTextContent('Every company is written to again');
    await press('Use what is there…');
    await press('Go on…');
    expect(changes()).toEqual([]);
    expect(screen.getByRole('dialog')).toHaveTextContent('Really start from nothing?');
    await press('Start from nothing');
    expect(changes()).toMatchObject([{ body: { fromNothing: true } }]);
    expect(title()).toHaveTextContent('goes on');
  });

  it('does nothing and shows the new state when the folder changed in the meantime', async () => {
    const pretend = holding(onHold());
    await openApp(PAGE, pretend);
    await press('Use what is there…');
    pretend.world.onHold = [onHold({ fingerprint: 'made-up-2', lastEntryOn: '2026-12-24' })];
    await press('Use what is there');
    expect(screen.getByRole('alert')).toHaveTextContent('The folder changed while you were');
    expect(screen.getByRole('alert')).toHaveTextContent('nothing was done');
    expect(page()).toHaveTextContent('The newest entry is from 24 December');
    expect(pretend.world.onHold).toHaveLength(1);
  });

  it.each([
    ['work-not-over', 'The last work is not over yet'],
    ['folder-unreadable', 'A copy has to be put back first'],
  ] as const)('says why nothing was done: %s', async (reason, words) => {
    const pretend = holding(onHold());
    pretend.behave({ kind: 'refuses', refusal: { reason, details: {} } }, 'useWhatIsThere');
    await openApp(PAGE, pretend);
    await press('Use what is there…');
    await press('Use what is there');
    expect(screen.getByRole('alert')).toHaveTextContent(words);
  });

  it('shows a failure with its code, and stays', async () => {
    const pretend = holding(onHold());
    pretend.behave({ kind: 'fails', problemCode: 'DATABASE-02' }, 'useWhatIsThere');
    await openApp(PAGE, pretend);
    await press('Use what is there…');
    await press('Use what is there');
    expect(screen.getByRole('alert')).toHaveTextContent('(DATABASE-02)');
    expect(title()).toHaveTextContent('Ben Example');
  });

  it('looks at the folder again, and says so, or that the work goes on', async () => {
    const pretend = holding(onHold());
    await openApp(PAGE, pretend);
    await press('Look at the folder again');
    expect(page()).toHaveTextContent('Looked just now');
    pretend.world.onHold = [];
    await press('Look at the folder again');
    expect(title()).toHaveTextContent('The work for Ben Example goes on');
  });

  it.each(['cannot-read', 'jobs-left'] as const)('offers no way on for: %s', async (why) => {
    await openApp(PAGE, holding(onHold({ why, fingerprint: undefined, lastEntryOn: undefined })));
    expect(page()).toHaveTextContent(texts.cases[why].title);
    expect(screen.queryByRole('button', { name: 'Use what is there…' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Look at the folder again' })).toBeEnabled();
  });

  it.each(Object.keys(texts.cases) as Why[])('has words for the reason: %s', async (why) => {
    const held = onHold({ why, name: undefined, since: undefined });
    await openApp(LIST, holding(held));
    const row = screen.getByRole('link', { name: /Somebody whose name cannot be read/ });
    expect(row).toHaveTextContent(`${texts.cases[why].title} No work has come to it yet`);
  });

  it('says that nobody is on hold, also at the address of somebody', async () => {
    const { unmount } = await openApp(LIST, holding());
    expect(page()).toHaveTextContent('Nobody');
    unmount();
    await openApp(PAGE, holding());
    expect(title()).toHaveTextContent('Nobody is on hold here');
  });

  it('works for an admin who has added nobody', async () => {
    const pretend = holding(onHold());
    pretend.world.people.clear();
    await openApp(LIST, pretend);
    expect(screen.getByRole('link', { name: /Ben Example/ })).toBeInTheDocument();
  });

  it('is no page for anybody else, who is not in the menu and asks for nothing', async () => {
    const pretend = holding(onHold());
    pretend.world.role = 'user';
    for (const address of [LIST, PAGE]) {
      const { asked, unmount } = await openApp(address, pretend);
      expect(title()).toHaveTextContent('This page does not exist');
      expect(asked.filter(({ url }) => url.includes('admin'))).toEqual([]);
      unmount();
    }
    await openApp('/', pretend);
    expect(screen.queryByRole('link', { name: 'On hold' })).toBeNull();
  });
});
