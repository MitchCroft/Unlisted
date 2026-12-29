import type { JobHold, MailboxLogin, ReadRepliesResult } from '@unlisted/core';
import type { PersonJob } from './job.js';
import { NotImplementedError } from './not-implemented.js';

// For #166.
export function readReplies(
  _job: PersonJob,
  _mailbox: MailboxLogin,
  _hold: JobHold,
): Promise<ReadRepliesResult> {
  return Promise.reject(new NotImplementedError('readReplies'));
}
