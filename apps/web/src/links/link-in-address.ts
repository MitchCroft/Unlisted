import { LINK_ADDRESS, Secret } from '@unlisted/core';

/** What somebody has who opened a link. */
export interface OpenedLink {
  /** Undefined after the page was loaded again, because the address does not have it any more. */
  readonly token: Secret | undefined;
  /** Another one for each link that was opened in this tab. */
  readonly number: number;
}

/**
 * Takes what stands behind the # of a link out of the address bar, **as soon as it is made**, and keeps it only
 * in the memory of the page. So nobody finds it in the address, in a bookmark, or with the button "back", and
 * the page sends it nowhere but to its own server. Make one before anything else of the page.
 *
 * It uses no link up, and asks the server nothing.
 */
export class LinkInAddress {
  private link: OpenedLink | undefined;
  private readonly listeners = new Set<() => void>();

  constructor() {
    this.take();
  }

  /** Undefined on every other page. */
  readonly now = (): OpenedLink | undefined => this.link;

  /** Tells of another link, and of the end of this one. Gives back what stops it. */
  readonly listen = (onChange: () => void): (() => void) => {
    // A second link that is pasted over the address of the first does not load the page again.
    const look = () => {
      if (window.location.hash === '') return;
      this.take();
      onChange();
    };
    this.listeners.add(onChange);
    window.addEventListener('hashchange', look);
    return () => {
      this.listeners.delete(onChange);
      window.removeEventListener('hashchange', look);
    };
  };

  /** Goes to the first page of the app, and forgets the link. */
  readonly leave = (): void => {
    this.link = undefined;
    window.history.replaceState(null, '', '/');
    for (const tell of this.listeners) tell();
  };

  private take(): void {
    const { pathname, hash } = window.location;
    if (pathname.replace(/\/+$/, '') !== LINK_ADDRESS) return;
    window.history.replaceState(null, '', LINK_ADDRESS);
    const token = hash.slice(1);
    this.link = {
      token: token === '' ? undefined : new Secret(token),
      number: (this.link?.number ?? 0) + 1,
    };
  }
}
