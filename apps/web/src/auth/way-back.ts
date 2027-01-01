import { outcomeOfService } from '@unlisted/core';
import { withinApp } from '../pages/address.js';

/**
 * The page that somebody wanted to see before they went to the sign-in service. Only this tab knows it, and
 * it is in no address: nobody else learns it, and no link can lead anybody elsewhere.
 */
const PLACE = 'unlisted-back-to';

/** Right before the browser goes to the service. */
export function keepPlace(): void {
  try {
    window.sessionStorage.setItem(PLACE, window.location.pathname);
  } catch {
    // A browser can refuse to store anything. Then everybody begins at the first page.
  }
}

/** Whoever is in the app has given up the way to the service that the place was kept for. */
export function forgetPlace(): void {
  try {
    window.sessionStorage.removeItem(PLACE);
  } catch {
    // Then there is none.
  }
}

/**
 * When the page is loaded. Takes the word of the service out of the address, which has to be read before.
 * Undefined if this tab was not at the service, or came back with a word. Otherwise it gives the way back to
 * where somebody was. That is only for somebody who is signed in, because the others may have left the
 * service and opened the first page themselves.
 */
export function arriveFromService(): (() => void) | undefined {
  const place = takePlace();
  const { origin, pathname, search, href } = window.location;
  // The server leads to other pages for a reason, such as a new admin to the check of the settings.
  const back = pathname === '/' && place !== undefined ? withinApp(place, href) : undefined;
  const goTo = (address: string) => {
    window.history.replaceState(null, '', address);
  };
  if (outcomeOfService(search) !== undefined) {
    // The next try begins at the same page. Alone, a path such as `//` would be no address, or another host.
    goTo(back ?? `${origin}${pathname}`);
    return undefined;
  }
  if (place === undefined) return undefined;
  return () => {
    if (back !== undefined) goTo(back);
  };
}

function takePlace(): string | undefined {
  try {
    const place = window.sessionStorage.getItem(PLACE);
    window.sessionStorage.removeItem(PLACE);
    // Anything else would be relative to where the browser is, or no page at all.
    return place?.startsWith('/') === true ? place : undefined;
  } catch {
    return undefined;
  }
}
