import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { mistakes } from '../accessibility/mistakes.test-helper.js';
import { setNarrow } from '../ui/narrow.test-helper.js';
import { Showcase } from './showcase.js';

const PAGES = [
  'fields',
  'choices',
  'notes',
  'rows',
  'letters',
  'states',
  'dialogs',
  'time',
  'overview',
  'door',
];

function open(page: string): void {
  window.location.hash = page;
  render(<Showcase />);
}

afterEach(() => {
  setNarrow(false);
});

/** The rules that can be checked without drawing the page. Those about colours are in colours.test.ts. */
function check(): void {
  const all = <T extends Element = Element>(selector: string) => [
    ...document.querySelectorAll<T>(selector),
  ];
  for (const element of all('a, button, input, select, textarea, table, nav, section, dialog')) {
    expect(element).toHaveAccessibleName();
  }
  for (const link of all('a')) expect(link).toHaveAttribute('href');
  for (const picture of all('svg')) expect(picture).toHaveAttribute('aria-hidden', 'true');

  const ids = all('[id]').map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  for (const name of ['aria-describedby', 'aria-labelledby', 'aria-controls', 'for']) {
    for (const element of all(`[${name}]`)) {
      for (const id of element.getAttribute(name)?.split(' ') ?? []) expect(ids).toContain(id);
    }
  }
  expect(screen.getAllByRole('main')).toHaveLength(1);
  const levels = screen.getAllByRole('heading').map(({ tagName }) => Number(tagName.slice(1)));
  expect(levels.filter((level) => level === 1)).toHaveLength(1);
  levels.reduce((before, level) => {
    expect(level).toBeLessThanOrEqual(before + 1);
    return level;
  }, 0);
}

describe('[ui-parts] all parts together', () => {
  it.each(PAGES)('have names, order, and nothing that points to nowhere: %s', (page) => {
    open(page);
    check();
  });

  it.each(PAGES)('have no mistake that axe finds, on a phone either: %s', async (page) => {
    open(page);
    expect(await mistakes()).toEqual([]);
    act(() => {
      setNarrow(true);
    });
    expect(await mistakes()).toEqual([]);
  });

  it('lead from one page to the next', () => {
    open(PAGES[0] ?? '');
    for (const page of PAGES) {
      act(() => {
        window.location.hash = page;
        window.dispatchEvent(new Event('hashchange'));
      });
      check();
    }
  });

  it('do so in a dialog too, which hands on to a short message', () => {
    open('dialogs');
    fireEvent.click(screen.getByRole('button', { name: 'Send 12 letters...' }));
    for (const button of document.querySelectorAll('dialog button')) {
      expect(button).toHaveAccessibleName();
    }
    act(() => {
      screen.getByRole('button', { name: 'Send 12 letters' }).click();
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent('Nothing was sent.');
  });

  it('are on a page of their own, which the app does not load', () => {
    const app = import.meta.glob<string>(['../**/*.{ts,tsx}', '!./**', '../../index.html'], {
      query: '?raw',
      import: 'default',
      eager: true,
    });
    expect(Object.keys(app).length).toBeGreaterThan(10);
    for (const [name, code] of Object.entries(app)) expect(code, name).not.toContain('showcase');
  });
});
