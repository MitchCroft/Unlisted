import type { MailboxLogin } from '@unlisted/core';
import type { MailEnvironment } from '../job-environment.js';
import { NotImplementedError } from './not-implemented.js';

// For #166.
export function mailVariables(
  _mailbox: MailboxLogin,
  _certificates: string,
): Promise<MailEnvironment> {
  return Promise.reject(new NotImplementedError('mailVariables'));
}
