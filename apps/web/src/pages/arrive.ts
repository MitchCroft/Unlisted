import type { Here } from './use-address.js';

/** What scrolls in the frames of `src/ui`. The window itself never does. */
const parts = () => [
  ...document.querySelectorAll<HTMLElement>(
    '.ui-list, .ui-pane, .ui-door > main, .ui-steps > main',
  ),
];

/** How far each part of the page is scrolled. */
export function scrolled(): readonly number[] {
  return parts().map((part) => part.scrollTop);
}

/**
 * Puts the focus on the title of a new page, so that it is read out and the keys go on from there. A page
 * begins at its top, and after a step back or forward where somebody left it.
 */
export function arrive({ leftAt }: Pick<Here, 'leftAt'>, beside: boolean): void {
  parts().forEach((part, at) => {
    // The list stays where it is while something opens beside it.
    if (leftAt !== undefined) part.scrollTop = leftAt[at] ?? 0;
    else if (!beside || part.matches('.ui-pane')) part.scrollTop = 0;
  });
  const title = document.querySelector<HTMLElement>(
    `${beside ? '.ui-pane ' : ''}.ui-title > [tabindex="-1"]`,
  );
  const place = title ?? document.querySelector<HTMLElement>('main[tabindex="-1"]');
  // Where the page stays and only its words change, the title can have the focus already. Nothing would
  // tell a screen reader of it then.
  if (place === document.activeElement) place?.blur();
  place?.focus({ preventScroll: true });
}
