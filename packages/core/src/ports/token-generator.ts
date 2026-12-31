import type { Secret } from '../credentials/secret.js';

/**
 * Random texts that prove something to whoever has them, such as that a browser is signed in. The app
 * stores only a hash of each, so nobody can use what is in the database or a copy of it.
 */
export interface TokenGenerator {
  /** At least 256 random bits, so nobody can guess one. It can stand in a cookie or a link as it is. */
  newToken(): Secret;
  /** What to store and to look for. The same for the same token. Takes any text. */
  hashOf(token: Secret): string;
}
