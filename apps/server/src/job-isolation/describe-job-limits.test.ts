import { PROBLEM_CODES } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import type { JobIsolation } from '../config.js';
import { describeJobLimits, type JobLimitsInWords } from './describe-job-limits.js';
import type { JobLimits } from './find-job-limits.js';

const reason = 'made-up reason';

/**
 * Word for word, because the owner has agreed to the words that an operator reads. Changing one is a
 * change to what people are told about their protection.
 */
const WORDS: readonly [JobIsolation, JobLimits, JobLimitsInWords][] = [
  [
    'required',
    { kind: 'full' },
    {
      level: 'info',
      canJobsRun: true,
      message:
        'Jobs run with every limit. A job can change only the folder of its own person, read only ' +
        'what it needs, and connect only to the ports that it needs',
    },
  ],
  [
    'weaker',
    { kind: 'full' },
    {
      level: 'info',
      canJobsRun: true,
      message:
        'Jobs run with every limit. A job can change only the folder of its own person, read only ' +
        'what it needs, and connect only to the ports that it needs. JOB_ISOLATION is weaker, but ' +
        'that changes nothing on this system, so leave the setting out',
    },
  ],
  [
    'required',
    { kind: 'no-udp-limits' },
    {
      level: 'info',
      canJobsRun: true,
      message:
        'Jobs run with limits. A job can change only the folder of its own person and read only what ' +
        'it needs. With TCP, which mail and websites use, it can connect only to the ports that it ' +
        'needs. UDP is not limited, as on most systems of today',
    },
  ],
  [
    'weaker',
    { kind: 'no-udp-limits' },
    {
      level: 'info',
      canJobsRun: true,
      message:
        'Jobs run with limits. A job can change only the folder of its own person and read only what ' +
        'it needs. With TCP, which mail and websites use, it can connect only to the ports that it ' +
        'needs. UDP is not limited, as on most systems of today. JOB_ISOLATION is weaker, ' +
        'but that changes nothing on this system, so leave the setting out',
    },
  ],
  [
    'required',
    { kind: 'no-port-limits' },
    {
      level: 'info',
      canJobsRun: true,
      problemCode: 'JOB-04',
      message:
        'Jobs run with limits, but without the one on ports. A job can change only the folder of ' +
        'its own person and read only what it needs, but it can connect to any port',
    },
  ],
  [
    'weaker',
    { kind: 'no-port-limits' },
    {
      level: 'info',
      canJobsRun: true,
      problemCode: 'JOB-04',
      message:
        'Jobs run with limits, but without the one on ports. A job can change only the folder of ' +
        'its own person and read only what it needs, but it can connect to any port. JOB_ISOLATION ' +
        'is weaker, but that changes nothing on this system, so leave the setting out',
    },
  ],
  [
    'weaker',
    { kind: 'weaker', reason, isKeyOpen: true },
    {
      level: 'warn',
      canJobsRun: true,
      problemCode: 'JOB-03',
      reason,
      message:
        'Jobs run with weaker protection, because this system cannot limit files and JOB_ISOLATION ' +
        'is weaker. A job cannot start another program. But it can read and change everything that ' +
        'Unlisted can, such as the folders of all people and a SQLite database, and connect to any ' +
        'computer. It can also read SECRET_KEY, and with it the saved passwords of all mailboxes. The ' +
        'container of Unlisted closes that way to the key, if it is started with its compose file',
    },
  ],
  [
    'weaker',
    { kind: 'weaker', reason, isKeyOpen: false },
    {
      level: 'warn',
      canJobsRun: true,
      problemCode: 'JOB-03',
      reason,
      message:
        'Jobs run with weaker protection, because this system cannot limit files and JOB_ISOLATION ' +
        'is weaker. A job cannot start another program. But it can read and change everything that ' +
        'Unlisted can, such as the folders of all people and a SQLite database, and connect to any ' +
        'computer',
    },
  ],
  [
    'required',
    { kind: 'none', reason },
    {
      level: 'error',
      canJobsRun: false,
      problemCode: 'JOB-01',
      reason,
      message:
        'No job can start, because this system cannot limit what a job can do. So no letters are ' +
        'written or sent, and no replies are read. Everything else works',
    },
  ],
  [
    'weaker',
    { kind: 'none', reason },
    {
      level: 'error',
      canJobsRun: false,
      problemCode: 'JOB-01',
      reason,
      message:
        'No job can start, because this system cannot limit what a job can do. So no letters are ' +
        'written or sent, and no replies are read. Everything else works. JOB_ISOLATION is weaker, ' +
        'but that does not help with what is missing here',
    },
  ],
  ...(['required', 'weaker'] as const).map(
    (setting): [JobIsolation, JobLimits, JobLimitsInWords] => [
      setting,
      { kind: 'check-failed', reason },
      {
        level: 'error',
        canJobsRun: false,
        problemCode: 'JOB-02',
        reason,
        message:
          'The check of the limits for jobs failed, so jobs will probably not start either. Then no ' +
          'letters are written or sent, and no replies are read. Everything else works',
      },
    ],
  ),
];

describe('[isolation-rule-5] the words about what limits the jobs', () => {
  it.each(WORDS)('are the ones that the owner has agreed to (%s, %j)', (setting, limits, words) => {
    expect(describeJobLimits(limits, setting)).toEqual(words);
  });

  it('have a code from the list wherever there is something to do', () => {
    for (const [, limits, { problemCode }] of WORDS) {
      const isNothingToDo = limits.kind === 'full' || limits.kind === 'no-udp-limits';
      expect(problemCode === undefined).toBe(isNothingToDo);
      if (problemCode !== undefined) expect(PROBLEM_CODES).toHaveProperty(problemCode);
    }
  });
});
