import { ProblemError } from '@unlisted/core';
import type { AppConfig } from '../config.js';
import type { JobLimits } from './find-job-limits.js';

/**
 * Refuses to start in a container when jobs would run with weaker protection and could read SECRET_KEY from
 * the running app. Whether they can depends on the options of the container alone, so there is always a way
 * out. Without a container there may be none, and the start leaves it at a warning (JOB-03).
 */
export function checkKeyIsClosed(
  limits: JobLimits,
  { isContainer }: Pick<AppConfig, 'isContainer'>,
): void {
  if (!isContainer || limits.kind !== 'weaker' || !limits.isKeyOpen) return;
  throw new ProblemError(
    'START-31',
    'Jobs would run with weaker protection, and could read SECRET_KEY from the running app, and with it ' +
      'the saved passwords of all mailboxes. Start the container with the compose file of Unlisted, or ' +
      'add --cap-drop ALL to docker run',
  );
}
