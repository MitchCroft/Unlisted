import { ProblemError } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { checkKeyIsClosed } from './check-key-is-closed.js';
import type { JobLimits } from './find-job-limits.js';

const reason = 'made-up reason';
const OPEN: JobLimits = { kind: 'weaker', reason, isKeyOpen: true };
const ALL_OTHERS: readonly JobLimits[] = [
  { kind: 'full' },
  { kind: 'no-udp-limits' },
  { kind: 'no-port-limits' },
  { kind: 'weaker', reason, isKeyOpen: false },
  { kind: 'none', reason },
  { kind: 'check-failed', reason },
];

describe('[isolation-rule-5] the container does not start when a job could read the key', () => {
  it('stops the start, and names both ways out', () => {
    expect(() => {
      checkKeyIsClosed(OPEN, { isContainer: true });
    }).toThrow(
      new ProblemError(
        'START-31',
        'Jobs would run with weaker protection, and could read SECRET_KEY from the running app, and ' +
          'with it the saved passwords of all mailboxes. Start the container with the compose file of ' +
          'Unlisted, or add --cap-drop ALL to docker run',
      ),
    );
  });

  it('leaves it at the warning outside of the container', () => {
    checkKeyIsClosed(OPEN, { isContainer: false });
  });

  it.each(ALL_OTHERS)('lets every other start go on: %j', (limits) => {
    checkKeyIsClosed(limits, { isContainer: true });
  });
});
