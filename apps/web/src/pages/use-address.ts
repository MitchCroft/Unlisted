import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { withinApp } from './address.js';
import { scrolled } from './arrive.js';

/** Where the app is. A new object each time a page is opened, also if it is the same one again. */
export interface Here {
  readonly path: string;
  readonly search: string;
  /** How many pages of the app the browser's back button can go back from here. */
  readonly at: number;
  /** How often somebody left something unsaved behind. */
  readonly dropped: number;
  /** After a step back or forward: how far each part of the page was scrolled when somebody left it. */
  readonly leftAt?: readonly number[] | undefined;
}

export interface AddressBar {
  readonly here: Here;
  /** Opens a page of the app. Any other address does nothing. */
  readonly open: (href: string) => void;
  /** There if somebody wants to leave a page with something unsaved. */
  readonly question: { readonly leave: () => void; readonly stay: () => void } | undefined;
}

/** Each entry in the browser's history has its number, so that a step can be taken back. */
function numberOfEntry(): number | undefined {
  const state: unknown = window.history.state;
  if (typeof state !== 'object' || state === null || !('at' in state)) return undefined;
  return typeof state.at === 'number' ? state.at : undefined;
}

function read(at: number, dropped: number): Here {
  return { path: window.location.pathname, search: window.location.search, at, dropped };
}

/** Follows the address in the browser, and changes it without loading the app again. */
export function useAddress(unsaved: ReadonlySet<string>): AddressBar {
  const [here, setHere] = useState(() => read(numberOfEntry() ?? 0, 0));
  const [wanted, setWanted] = useState<{ readonly href: string }>();
  const [asked, setAsked] = useState<{ readonly leave: () => void }>();
  const now = useRef(here);
  const positions = useRef(new Map<number, readonly number[]>());

  const show = useCallback((next: Here) => {
    positions.current.set(now.current.at, scrolled());
    now.current = next;
    setAsked(undefined);
    setHere(next);
  }, []);

  const open = useCallback((link: string) => {
    const href = withinApp(link, window.location.href);
    if (href === undefined) return;
    const { hash } = new URL(href);
    // A place on the page that is open. The browser goes there, and moves the focus along.
    if (hash !== '' && isSamePage(href, now.current)) window.location.hash = hash;
    else setWanted({ href });
  }, []);

  // Not in `open` itself: a screen that says "saved" right before it opens a page is heard first here.
  useLayoutEffect(() => {
    if (wanted === undefined) return;
    const { href } = wanted;
    const same = isSamePage(href, now.current);
    const leave = () => {
      const at = now.current.at + (same ? 0 : 1);
      const dropped = now.current.dropped + (unsaved.size > 0 && !same ? 1 : 0);
      if (same) window.history.replaceState({ at }, '', href);
      else window.history.pushState({ at }, '', href);
      show(read(at, dropped));
    };
    if (unsaved.size > 0 && !same) setAsked({ leave });
    else leave();
  }, [wanted, unsaved, show]);

  // The back and forward buttons. The browser has changed the address already when it says so.
  useLayoutEffect(() => {
    window.history.replaceState({ at: now.current.at }, '');
    let takingBack = false;
    let mayLeave = false;
    const follow = () => {
      if (takingBack) {
        takingBack = false;
        return;
      }
      const known = numberOfEntry();
      // A link to a place on this page makes an entry of its own, without a number.
      const at = known ?? now.current.at + 1;
      if (known === undefined) window.history.replaceState({ at }, '');
      const next = { ...read(at, now.current.dropped), leftAt: positions.current.get(at) ?? [] };
      if (isSamePage(window.location.href, now.current)) {
        now.current = next;
        return;
      }
      const steps = at - now.current.at;
      if (unsaved.size > 0 && !mayLeave) {
        takingBack = true;
        window.history.go(-steps);
        setAsked({
          leave: () => {
            mayLeave = true;
            window.history.go(steps);
          },
        });
        return;
      }
      mayLeave = false;
      show(unsaved.size > 0 ? { ...next, dropped: next.dropped + 1 } : next);
    };
    window.addEventListener('popstate', follow);
    return () => {
      window.removeEventListener('popstate', follow);
    };
  }, [unsaved, show]);

  const stay = useCallback(() => {
    setAsked(undefined);
  }, []);
  return { here, open, question: asked === undefined ? undefined : { ...asked, stay } };
}

/** Whether an address differs from the open page in nothing but the place on the page. */
function isSamePage(href: string, { path, search }: Here): boolean {
  const url = new URL(href);
  return url.pathname === path && url.search === search;
}
