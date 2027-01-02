import { SIGNED_OUT_ADDRESS } from '@unlisted/core';

/**
 * While somebody signs out at the sign-in service: what the service has to send back with the browser. Empty
 * when it was not asked to. Only this tab knows it. So the page that says that the service has done something
 * cannot be opened with a link.
 */
const EXPECTED = 'unlisted-signed-out-with';

/** Right before the browser goes to the service. */
export function keepSignOut(sentBackWith = ''): void {
  try {
    window.sessionStorage.setItem(EXPECTED, sentBackWith);
  } catch {
    // Then the page cannot tell afterwards, and says no more than it knows.
  }
}

/** What is known about the service after signing out. */
export type AtTheService =
  /** It has sent the browser back with what this tab had given it. */
  | 'answered'
  /** The browser comes from anywhere else, such as from an error there. */
  | 'unknown';

/**
 * When the page is loaded. Takes what the service has sent back out of the address. Undefined if this tab has
 * not gone to sign out. Whether somebody is signed in is another question: this signs nobody out.
 */
export function arriveFromSignOut(): AtTheService | undefined {
  const expected = takeExpected();
  const { pathname, search } = window.location;
  const isHere = pathname === SIGNED_OUT_ADDRESS;
  const sentBack = new URLSearchParams(search).getAll('state');
  // There is no page at this address that anybody could load anew.
  if (isHere) window.history.replaceState(null, '', '/');
  if (expected === undefined) return undefined;
  const isAnswer = isHere && expected !== '' && sentBack.length === 1 && sentBack[0] === expected;
  return isAnswer ? 'answered' : 'unknown';
}

function takeExpected(): string | undefined {
  try {
    const expected = window.sessionStorage.getItem(EXPECTED);
    window.sessionStorage.removeItem(EXPECTED);
    return expected ?? undefined;
  } catch {
    return undefined;
  }
}
