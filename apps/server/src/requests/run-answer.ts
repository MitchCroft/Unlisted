import {
  mailProblemCode,
  whyAnswerFailed,
  whyJobFailed,
  whyRoundFailed,
  type Job,
  type JobKind,
  type RunAnswer,
  type RunNeeds,
} from '@unlisted/core';

/** What is certain of a job when nothing went wrong and nobody knows what it brought. */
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

const ANSWER_NOTED =
  'The answer is noted. The history of the request says what it was taken to mean.';

/**
 * `needs` comes from `RunsNeed`, and `result` from `RunResults`. A job that was only just queued has none, and
 * has written nothing.
 */
export function runAnswer(
  job: Job,
  needs?: RunNeeds,
  result?: string,
  lettersWritten?: number,
): RunAnswer {
  const { id, kind, state, createdAt, startedAt, finishedAt, failure } = job;
  const whyFailed = job.origin === undefined ? whyJobFailed : whyRoundFailed;
  const isAnswer = job.arguments.action === 'add-reply';
  return {
    id,
    kind,
    state,
    at: (finishedAt ?? startedAt ?? createdAt).toISOString(),
    outcome:
      state === 'done'
        ? (result ?? (isAnswer ? ANSWER_NOTED : DONE[kind]))
        : state === 'failed'
          ? (isAnswer ? whyAnswerFailed : whyFailed)(failure)
          : undefined,
    problemCode: codeOf(failure),
    needs,
    lettersWritten,
  };
}

function codeOf(failure: Job['failure']): RunAnswer['problemCode'] {
  switch (failure) {
    case 'wrong-password':
    case 'server-not-usable':
      return mailProblemCode(failure);
    case 'mailbox-stops-reading':
      return mailProblemCode('record-put-back');
    case 'unknown-place':
    case 'unknown-law':
      return 'JOB-09';
    default:
      return undefined;
  }
}

export const isOpen = ({ state }: Pick<Job, 'state'>): boolean =>
  state === 'queued' || state === 'running';

/** The one that is at work. Otherwise the one that comes next, of those that are given newest first. */
export const openJobOf = (jobs: readonly Job[]): Job | undefined =>
  jobs.find(({ state }) => state === 'running') ?? jobs.findLast(({ state }) => state === 'queued');
