import { useLayoutEffect, useRef } from 'react';

const ROWS = 'li :is(a, button)';

/**
 * For a button that goes away when it shows more rows. Call what this returns with the element around the
 * rows, in the press: the focus then goes to the first row that was not there, so that the keys go on there
 * and a screen reader reads it.
 */
export function useFocusOnNew(): (list: Element | null) => void {
  const before = useRef<{ readonly list: Element; readonly rows: ReadonlySet<Element> }>(undefined);
  // After every change, because the new rows can come later than the press.
  useLayoutEffect(() => {
    if (before.current === undefined) return;
    const { list, rows } = before.current;
    const first = [...list.querySelectorAll<HTMLElement>(ROWS)].find((row) => !rows.has(row));
    if (first === undefined) return;
    before.current = undefined;
    first.focus();
  });
  return (list) => {
    if (list !== null) before.current = { list, rows: new Set(list.querySelectorAll(ROWS)) };
  };
}
