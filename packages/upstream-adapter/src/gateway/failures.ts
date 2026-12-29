import { NotImplementedError } from './not-implemented.js';

interface MailFailure {
  readonly stopped: string;
  readonly code?: number | string;
}

// For #166.
export function sendingFailure(_reason: string): MailFailure {
  throw new NotImplementedError('sendingFailure');
}
export function readingFailure(_reason: string): MailFailure {
  throw new NotImplementedError('readingFailure');
}
