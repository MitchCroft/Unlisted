import { ProblemError, type ProblemCode } from '@unlisted/core';
import type { JobSettings } from '../config.js';
import { checkKeyIsClosed } from './check-key-is-closed.js';
import { describeJobLimits } from './describe-job-limits.js';
import type { JobLimits } from './find-job-limits.js';

const PAGE = 'https://github.com/MitchCroft/Unlisted/blob/main/docs/wiki/troubleshooting.md';

export interface CheckAnswer {
  readonly text: string;
  readonly canJobsRun: boolean;
}

/** Whether jobs can run on this system, for a person who asks before the app is set up. */
export async function runCheckCommand(
  readSettings: () => JobSettings,
  findLimits: (settings: JobSettings) => Promise<JobLimits>,
): Promise<CheckAnswer> {
  let settings: JobSettings;
  try {
    settings = readSettings();
  } catch (error) {
    return no('No, because a setting is wrong.', error);
  }
  const limits = await findLimits(settings);
  try {
    checkKeyIsClosed(limits, settings);
  } catch (error) {
    return no('No, the app does not start like this.', error);
  }
  const { canJobsRun, message, reason, problemCode } = describeJobLimits(
    limits,
    settings.jobIsolation,
  );
  const parts = [ANSWERS[limits.kind], `${message}.`];
  if (reason !== undefined) parts.push(`Reason: ${reason}.`);
  return { text: inParts(parts, problemCode), canJobsRun };
}

const ANSWERS: Readonly<Record<JobLimits['kind'], string>> = {
  full: 'Yes, jobs can run on this system.',
  'no-udp-limits': 'Yes, jobs can run on this system.',
  'no-port-limits': 'Yes, jobs can run on this system.',
  weaker: 'Yes, but only with weaker protection.',
  none: 'No, jobs cannot run on this system.',
  'check-failed': 'No, jobs can probably not run on this system.',
};

function no(answer: string, error: unknown): CheckAnswer {
  if (!(error instanceof ProblemError)) throw error;
  return { text: inParts([answer, `${error.message}.`], error.problemCode), canJobsRun: false };
}

function inParts(parts: readonly string[], problemCode: ProblemCode | undefined): string {
  const page =
    problemCode === undefined ? [] : [`More under ${problemCode} on this page:\n${PAGE}`];
  return [...parts, ...page].join('\n\n');
}
