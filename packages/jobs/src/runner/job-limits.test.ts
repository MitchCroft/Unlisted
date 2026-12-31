import { NO_CALL_AFTER_MS } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { JOB_LIMITS } from './job-limits.js';

describe('[failure-contract] the time that a job has', () => {
  it('is enough for the last call of a send, so that none is cut off in the middle of a letter', () => {
    // What the adapter gives one call: 2 minutes to connect, and half a minute for each of 10 letters.
    const longestCallMs = (2 + 10 / 2) * 60_000;
    expect(JOB_LIMITS.timeoutMs - NO_CALL_AFTER_MS).toBeGreaterThan(longestCallMs);
  });
});
