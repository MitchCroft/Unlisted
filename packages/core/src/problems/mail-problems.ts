import type { MailProblem } from '../ports/upstream.js';
import type { ProblemCode } from './problems.js';

/**
 * The code for each reason why sending or reading mail stopped, so that the log, the page of the person
 * and the troubleshooting page say the same. `APP-01` is for those that have no way of their own to fix
 * them: the person tries again, or looks at the letters again.
 */
const CODES: Readonly<Record<MailProblem, ProblemCode>> = {
  'wrong-password': 'MAILBOX-02',
  'server-unreachable': 'MAILBOX-03',
  'bad-certificate': 'MAILBOX-04',
  'sending-limit': 'MAILBOX-05',
  'refused-for-now': 'MAILBOX-05',
  'sender-refused': 'MAILBOX-06',
  'addresses-refused': 'MAILBOX-07',
  'address-not-supported': 'MAILBOX-08',
  'sender-not-checked': 'MAILBOX-09',
  'server-not-usable': 'MAILBOX-10',
  'disk-full': 'DISK-01',
  'record-put-back': 'RECORD-01',
  busy: 'APP-01',
  'letters-changed': 'APP-01',
  'no-consent': 'APP-01',
  'not-chosen': 'APP-01',
  'mailbox-not-read': 'APP-01',
  interrupted: 'APP-01',
};

/** For what comes from the database, which can be anything. */
export const isMailProblem = (value: unknown): value is MailProblem =>
  typeof value === 'string' && Object.hasOwn(CODES, value);

export const mailProblemCode = (problem: MailProblem): ProblemCode => CODES[problem];
