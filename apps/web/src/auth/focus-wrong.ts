import { useEffect, useRef, type RefObject } from 'react';

/** For a form: puts the focus on the first field that is wrong, each time that `refused` is another one. */
export function useFocusOnWrong(refused: unknown): RefObject<HTMLFormElement | null> {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (refused !== undefined) form.current?.querySelector<HTMLElement>('[aria-invalid]')?.focus();
  }, [refused]);
  return form;
}
