import { DatabaseError, UNREADABLE_VALUE } from '../ports/database-error.js';
import { UnreadableAccessError } from './authorise.js';

/**
 * Whether `AccessService` failed because what is stored about who may see a person is damaged. For lists
 * about several people, in which the damage of one must not hide the others.
 */
export const isDamagedAccess = (error: unknown): error is Error =>
  error instanceof UnreadableAccessError ||
  (error instanceof DatabaseError && 'code' in error && error.code === UNREADABLE_VALUE);
