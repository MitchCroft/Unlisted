import { act, fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import { beforeEach, describe, expect, it } from 'vitest';
import page from '../../index.html?raw';
import atStart from '../../public/theme-start.js?raw';
import colours from './colours.css?raw';
import { BrowserThemeStore, ThemeSwitch, useTheme, type ThemeStore } from './theme.js';

const root = document.documentElement;
const browserStore = () => new BrowserThemeStore(() => window.localStorage);
const refused = (): never => {
  throw new Error('The browser refuses');
};

function Example({ store }: { store: ThemeStore }): ReactElement {
  const [choice, choose] = useTheme(store, root);
  return <ThemeSwitch choice={choice} onChoose={choose} />;
}

/** Runs the small file that the page loads before anything is shown. */
function start(): void {
  const script = document.createElement('script');
  script.textContent = atStart;
  document.head.append(script);
  script.remove();
}

beforeEach(() => {
  window.localStorage.clear();
  root.removeAttribute('data-theme');
});

describe('[theme] light, dark or the same as the system', () => {
  it('follows the system until somebody chooses, and leaves that to the browser', () => {
    render(<Example store={browserStore()} />);
    expect(screen.getByRole('radio', { name: 'Same as my device' })).toBeChecked();
    expect(root).not.toHaveAttribute('data-theme');
    // The browser changes the colours by itself when the system changes.
    expect(colours).toMatch(/:root \{\s*color-scheme: light dark;/);
  });

  it.each([
    ['Light', 'light'],
    ['Dark', 'dark'],
  ])('shows %s at once, and keeps it', (name, value) => {
    render(<Example store={browserStore()} />);
    fireEvent.click(screen.getByRole('radio', { name }));
    expect(root).toHaveAttribute('data-theme', value);
    expect(colours).toMatch(
      new RegExp(`:root\\[data-theme='${value}'\\] \\{\\s*color-scheme: ${value};`),
    );
    expect(browserStore().read()).toBe(value);
    fireEvent.click(screen.getByRole('radio', { name: 'Same as my device' }));
    expect(root).not.toHaveAttribute('data-theme');
    expect(browserStore().read()).toBe('system');
  });

  it('uses the choice for this visit when the browser keeps nothing', () => {
    const store = new BrowserThemeStore(refused);
    expect(store.read()).toBe('system');
    render(<Example store={store} />);
    act(() => {
      screen.getByRole('radio', { name: 'Dark' }).click();
    });
    expect(root).toHaveAttribute('data-theme', 'dark');
  });

  it('takes nothing else than the three from the browser', () => {
    window.localStorage.setItem('unlisted-theme', 'made-up');
    expect(browserStore().read()).toBe('system');
  });
});

describe('[theme] a fresh page', () => {
  it.each(['light', 'dark'] as const)(
    'has the kept choice before it shows anything: %s',
    (kept) => {
      browserStore().keep(kept);
      start();
      expect(root).toHaveAttribute('data-theme', kept);
    },
  );

  it.each(['system', 'made-up'])('follows the system when "%s" is kept', (kept) => {
    window.localStorage.setItem('unlisted-theme', kept);
    start();
    expect(root).not.toHaveAttribute('data-theme');
  });

  it('loads that file first, and has no script or style in the page itself', () => {
    const read = new DOMParser().parseFromString(page, 'text/html');
    const scripts = [...read.scripts];
    expect(scripts.map((script) => script.getAttribute('src'))).toEqual([
      '/theme-start.js',
      '/src/main.tsx',
    ]);
    for (const script of scripts) expect(script.textContent).toBe('');
    // The browser waits for the first one, and not for the second.
    expect(scripts.map((script) => script.type || 'waits')).toEqual(['waits', 'module']);
    expect(scripts[0]?.getAttributeNames()).toEqual(['src']);
    expect(read.querySelectorAll('style, [style]')).toHaveLength(0);
    for (const element of read.querySelectorAll('*')) {
      expect(element.getAttributeNames().filter((name) => name.startsWith('on'))).toEqual([]);
    }
    expect(page).not.toMatch(/https?:/);
  });
});
