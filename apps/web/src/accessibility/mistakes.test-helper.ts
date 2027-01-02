import type { AxeResults, RunOptions } from 'axe-core';
import { vi, type TestContext } from 'vitest';
import startPage from '../../index.html?raw';
import { quickStyles } from './quick-styles.test-helper.js';

/** Rules that can find nothing here, each with the reason. Never add one only because it finds something. */
const NOT_HERE = {
  'color-contrast': 'jsdom draws nothing. colours.test.ts computes the contrast.',
  'link-in-text-block': 'Compares how a link and the text around it look, which needs the styles.',
  'scrollable-region-focusable': 'Nothing has a size in jsdom, so nothing scrolls.',
};

/** Rules about a whole page, which a part of one cannot keep. */
const ONLY_FOR_PAGES = {
  bypass: 'A way past the menu: a part has no menu.',
  'landmark-one-main': 'The page around a part has the main area.',
  'page-has-heading-one': 'The page around a part has the first heading.',
  region: 'The page around a part has the areas.',
};

/** The tests that draw a part without a page around it. In every other file, all rules for pages count. */
const DRAW_PARTS = [
  '/src/ui/',
  '/src/pages/pages.test.tsx',
  '/src/server/use-server.test.tsx',
  '/src/server/pretend/pretend-server.test.tsx',
];

/** The menu is in every page twice, and the styles, which are not loaded here, show one of them. */
const MENUS = { wide: '.ui-side', narrow: '.ui-frame > .ui-top, .ui-frame > .ui-tabs' };

async function ask(rules: readonly string[]): Promise<AxeResults> {
  const { default: axe } = await import('axe-core');
  // It looks for a window over the page by where things are, which jsdom cannot tell.
  document.elementsFromPoint = () => [];
  // It leaves out letters that are drawn as a picture by looking at them. The app has none. With 0, it does
  // not look, but it asks for something to draw on all the same.
  axe.configure({
    // Writing down every element takes long. It is done below for what is wrong.
    noHtml: true,
    checks: [{ id: 'label-content-name-mismatch', options: { occurrenceThreshold: 0 } }],
  });
  const drawing = vi
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(() => ({}) as never);
  const options: RunOptions = {
    // Otherwise it loads the styles of the page, over the network.
    preload: false,
    resultTypes: ['violations', 'incomplete'],
    // Nor how to find each one.
    elementRef: true,
    selectors: false,
    rules: Object.fromEntries(rules.map((rule) => [rule, { enabled: false }])),
  };
  const quick = quickStyles();
  try {
    return await axe.run(document, options);
  } finally {
    quick();
    drawing.mockRestore();
  }
}

/**
 * What axe finds on the page as it is now, each with the element and what to do. With `'part'`, without the
 * rules about a whole page.
 */
export async function mistakes(of: 'page' | 'part' = 'page'): Promise<string[]> {
  const narrow = window.matchMedia('(max-width: 700px)').matches;
  const unseen = [
    ...document.querySelectorAll<HTMLElement>(narrow ? MENUS.wide : MENUS.narrow),
  ].filter(({ hidden }) => !hidden);
  for (const menu of unseen) menu.hidden = true;
  // What the real page has before the app starts.
  const start = new DOMParser().parseFromString(startPage, 'text/html');
  document.documentElement.lang = start.documentElement.lang;
  if (document.title === '') document.title = start.title;
  try {
    const { violations, incomplete } = await ask([
      ...Object.keys(NOT_HERE),
      ...(of === 'part' ? Object.keys(ONLY_FOR_PAGES) : []),
    ]);
    // A rule that breaks off is no mistake of the page. Without this, nobody would notice that it is not kept.
    const brokeOff = incomplete.filter(({ nodes }) =>
      nodes.some(({ none }) => none.some(({ id }) => id === 'error-occurred')),
    );
    return [
      ...brokeOff.map(({ id }) => `${id}: axe could not look.`),
      ...violations.flatMap(({ id, help, nodes }) =>
        nodes.map(
          ({ element, failureSummary = '' }) =>
            `${id}: ${help}\n${element?.outerHTML.slice(0, 300) ?? ''}\n${failureSummary}`,
        ),
      ),
    ];
  } finally {
    for (const menu of unseen) menu.hidden = false;
  }
}

const seen = new Set<string>();

/** Looks at what a test has drawn, once it is over. A page that was there before in the same file is skipped. */
export async function lookAfterTest({ task }: TestContext): Promise<void> {
  if (task.result?.state === 'fail' || document.body.childElementCount === 0) return;
  // React counts on with each page, so the same page has other ids.
  const ids = new Map<string, string>();
  const page = document.body.innerHTML.replaceAll(/_r_\w+?_/g, (id) => {
    const same = ids.get(id) ?? `id-${String(ids.size)}`;
    ids.set(id, same);
    return same;
  });
  if (page.replaceAll(/<\/?div>/g, '') === '' || seen.has(page)) return;
  seen.add(page);
  vi.useRealTimers();
  const path = task.file.filepath;
  const found = await mistakes(DRAW_PARTS.some((one) => path.includes(one)) ? 'part' : 'page');
  if (found.length === 0) return;
  throw new Error(
    `People with a screen reader or without a mouse would stumble over this page, as it was at the end of the test (see "Accessibility" in docs/architecture/testing.md):\n\n${found.join('\n\n')}`,
  );
}
