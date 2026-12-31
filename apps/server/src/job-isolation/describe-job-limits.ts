import type { ProblemCode } from '@unlisted/core';
import type { JobIsolation } from '../config.js';
import type { JobLimits } from './find-job-limits.js';

/** For the log, the check command and later the admin page. */
export interface JobLimitsInWords {
  readonly level: 'info' | 'warn' | 'error';
  readonly canJobsRun: boolean;
  /** One or more sentences, without a full stop at the end. */
  readonly message: string;
  /** What this system lacks, or what failed. */
  readonly reason?: string;
  /** Under which code the troubleshooting page says more. */
  readonly problemCode?: ProblemCode;
}

const NOTHING_IS_SENT =
  'no letters are written or sent, and no replies are read. Everything else works';
const CHANGES_NOTHING =
  '. JOB_ISOLATION is weaker, but that changes nothing on this system, so leave the setting out';

/** What the limits mean for an operator. The owner has agreed to these words. */
export function describeJobLimits(limits: JobLimits, setting: JobIsolation): JobLimitsInWords {
  const isWeakerAccepted = setting === 'weaker';
  switch (limits.kind) {
    case 'full':
      return {
        level: 'info',
        canJobsRun: true,
        message:
          'Jobs run with every limit. A job can change only the folder of its own person, read only ' +
          'what it needs, and connect only to the ports that it needs' +
          (isWeakerAccepted ? CHANGES_NOTHING : ''),
      };
    case 'no-udp-limits':
      return {
        level: 'info',
        canJobsRun: true,
        message:
          'Jobs run with limits. A job can change only the folder of its own person and read only ' +
          'what it needs. With TCP, which mail and websites use, it can connect only to the ports ' +
          'that it needs. UDP is not limited, as on most systems of today' +
          (isWeakerAccepted ? CHANGES_NOTHING : ''),
      };
    case 'no-port-limits':
      return {
        level: 'info',
        canJobsRun: true,
        problemCode: 'JOB-04',
        message:
          'Jobs run with limits, but without the one on ports. A job can change only the folder of ' +
          'its own person and read only what it needs, but it can connect to any port' +
          (isWeakerAccepted ? CHANGES_NOTHING : ''),
      };
    case 'weaker':
      return {
        level: 'warn',
        canJobsRun: true,
        problemCode: 'JOB-03',
        reason: limits.reason,
        message:
          'Jobs run with weaker protection, because this system cannot limit files and ' +
          'JOB_ISOLATION is weaker. A job cannot start another program. But it can read and change ' +
          'everything that Unlisted can, such as the folders of all people and a SQLite database, ' +
          'and connect to any computer' +
          (limits.isKeyOpen
            ? '. It can also read SECRET_KEY, and with it the saved passwords of all mailboxes. The ' +
              'container of Unlisted closes that way to the key, if it is started with its compose file'
            : ''),
      };
    case 'none':
      return {
        level: 'error',
        canJobsRun: false,
        problemCode: 'JOB-01',
        reason: limits.reason,
        message:
          'No job can start, because this system cannot limit what a job can do. So ' +
          NOTHING_IS_SENT +
          (isWeakerAccepted
            ? '. JOB_ISOLATION is weaker, but that does not help with what is missing here'
            : ''),
      };
    case 'check-failed':
      return {
        level: 'error',
        canJobsRun: false,
        problemCode: 'JOB-02',
        reason: limits.reason,
        message:
          'The check of the limits for jobs failed, so jobs will probably not start either. Then ' +
          NOTHING_IS_SENT,
      };
  }
}
