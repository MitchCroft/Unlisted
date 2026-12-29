import type { JobHold, MailboxLogin, SendOptions, SendResult } from '@unlisted/core';
import type { PersonJob } from './job.js';
import { NotImplementedError } from './not-implemented.js';

// For #166.
export function sendQueued(
  _job: PersonJob,
  _mailbox: MailboxLogin,
  _options: SendOptions,
  _hold: JobHold,
): Promise<SendResult> {
  return Promise.reject(new NotImplementedError('sendQueued'));
}
