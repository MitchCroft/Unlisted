import {
  mailProblemCode,
  whyJobFailed,
  type Job,
  type JobKind,
  type RunAnswer,
  type RunNeeds,
} from '@unlisted/core';

/** What a job did when nothing went wrong. Nothing of the company or of the mail is known here. */
const DONE: Readonly<Record<JobKind, string>> = {
  update_profile: 'The new details are in place.',
  prepare: 'Unlisted has looked which letters to write.',
  send_approved: 'Sending has ended. The letters say what became of each.',
  read_replies: 'Unlisted has looked for replies.',
  chase: 'Unlisted has looked which companies need a reminder.',
  act: 'This is done.',
  // A mailbox that does not work is no failure of the job.
  test_mailbox: 'The test has ended. The page of the mailbox says what came out.',
};

/** `needs` comes from `RunsNeed`. A job that was only just queued needs nothing. */
export function runAnswer(job: Job, needs?: RunNeeds): RunAnswer {
  const { id, kind, state, createdAt, startedAt, finishedAt, failure } = job;
  return {
    id,
    kind,
    state,
    at: (finishedAt ?? startedAt ?? createdAt).toISOString(),
    outcome: state === 'done' ? DONE[kind] : state === 'failed' ? whyJobFailed(failure) : undefined,
    problemCode: codeOf(failure),
    needs,
  };
}

function codeOf(failure: Job['failure']): RunAnswer['problemCode'] {
  switch (failure) {
    case 'wrong-password':
      return mailProblemCode(failure);
    case 'mailbox-stops-reading':
      return mailProblemCode('record-put-back');
    default:
      return undefined;
  }
}

export const isOpen = ({ state }: Pick<Job, 'state'>): boolean =>
  state === 'queued' || state === 'running';

/** The one that is at work. Otherwise the one that comes next, of those that are given newest first. */
export const openJobOf = (jobs: readonly Job[]): Job | undefined =>
  jobs.find(({ state }) => state === 'running') ?? jobs.findLast(({ state }) => state === 'queued');
