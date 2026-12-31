import type { Secret } from '../credentials/secret.js';
import { DatabaseError, UNREADABLE_VALUE } from './database-error.js';

/** Turns passwords into what is stored, and checks them. Slow on purpose. */
export interface PasswordHasher {
  /** With a salt of its own each time, so the same password never gives the same text twice. */
  hash(password: Secret): Promise<string>;
  /**
   * Whether this is the password behind the hash. Without a hash, because nobody has the address that was
   * typed, it does the same work and says no. So the time tells nobody which accounts there are.
   *
   * The same letters typed on two systems, which can write them in different ways, are the same password.
   *
   * Fails with `UnreadableHashError` for a hash that it cannot have made, and with `TooManyPasswordsError`
   * when too many others wait already.
   */
  verify(password: Secret, hash: string | undefined): Promise<boolean>;
}

/** A stored hash of a password is damaged. Holds nothing of it. */
export class UnreadableHashError extends DatabaseError {
  readonly code = UNREADABLE_VALUE;
  readonly place = 'local_login.password_hash';

  constructor() {
    super('The stored hash of a password cannot be read');
  }
}

/** Nothing was checked: more passwords wait for their turn than the app wants to hold. */
export class TooManyPasswordsError extends Error {
  constructor() {
    super('Too many passwords wait to be checked');
  }
}
