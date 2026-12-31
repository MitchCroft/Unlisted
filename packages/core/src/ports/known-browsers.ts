import type { Secret } from '../credentials/secret.js';

/**
 * Marks a browser in which somebody has signed in, so that strangers who try passwords do not keep its owner
 * waiting (see `SignInLimits`). A mark says only "known", for one address. It opens nothing: whoever has it
 * still needs the password.
 */
export interface KnownBrowsers {
  /** A new mark for the browser in which somebody has just signed in with this address (`loginNameOf`). */
  mark(loginName: string): Secret;
  /**
   * The random number of a mark, by which its tries are counted. Undefined, whatever the reason: it is for
   * another address, was changed, is too old, or was made with another key. Never says which, and never fails.
   */
  numberOf(mark: Secret, loginName: string): string | undefined;
}

/** A browser stays known for so long. Longer than a session can last, so that it helps after that is over. */
export const KNOWN_BROWSER_MS = 90 * 24 * 60 * 60_000;
