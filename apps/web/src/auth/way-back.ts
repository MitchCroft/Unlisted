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

/**
 * When the page is loaded. Goes on where somebody was, and takes the word of the service out of the address.
 * Says whether this tab was at the service. What the address says has to be read before.
 */
export function arriveFromService(): boolean {
  const place = takePlace();
  const { pathname, search, href } = window.location;
  const hasWord = outcomeOfService(search) !== undefined;
  // The server leads to other pages for a reason, such as a new admin to the check of the settings.
  const back = pathname === '/' && place !== undefined ? withinApp(place, href) : undefined;
  if (back !== undefined || hasWord) window.history.replaceState(null, '', back ?? pathname);
  return place !== undefined;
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
