import { useLayoutEffect, useRef, type ReactElement, type ReactNode } from 'react';

/**
 * For a part whose buttons go away when they are pressed. The focus then goes to this part, so that the keys
 * go on from there and not from the top of the page.
 */
export function KeepKeys({ children }: { readonly children: ReactNode }): ReactElement {
  const place = useRef<HTMLDivElement>(null);
  const had = useRef<Element>(undefined);
  // After every change, because what had the focus can go with any of them.
  useLayoutEffect(() => {
    if (had.current === undefined || had.current.isConnected) return;
    had.current = undefined;
    const active = document.activeElement;
    if (active === null || active === document.body) place.current?.focus({ preventScroll: true });
  });
  return (
    <div
      ref={place}
      tabIndex={-1}
      onFocus={({ target }) => {
        had.current = target;
      }}
    >
      {children}
    </div>
  );
}
