import type {
  AddReplyResult,
  FormProblem,
  LetterId,
  PastedReply,
  RequestRef,
  WaitingForm,
} from '@unlisted/core';
import type { PersonJob } from './job.js';
import { NotImplementedError } from './not-implemented.js';

// For #165.
export function setAside(_job: PersonJob, _letter: LetterId): Promise<void> {
  return Promise.reject(new NotImplementedError('setAside'));
}

export function markSent(_job: PersonJob, _letter: LetterId): Promise<void> {
  return Promise.reject(new NotImplementedError('markSent'));
}

export function listForms(_job: PersonJob): Promise<readonly WaitingForm[]> {
  return Promise.reject(new NotImplementedError('listForms'));
}

export function reportForm(
  _job: PersonJob,
  _ref: RequestRef,
  _problem: FormProblem,
): Promise<void> {
  return Promise.reject(new NotImplementedError('reportForm'));
}

export function addReply(_job: PersonJob, _reply: PastedReply): Promise<AddReplyResult> {
  return Promise.reject(new NotImplementedError('addReply'));
}
