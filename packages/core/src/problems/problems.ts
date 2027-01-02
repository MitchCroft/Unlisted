import type { ErrorFields } from '../errors/describe-error.js';

/**
 * The code of each problem that a person or an operator can do something about, with a fixed sentence
 * that says what the problem is. `docs/wiki/troubleshooting.md` has an entry for each, under the same
 * sentence.
 *
 * - A code is for a problem with a way of its own to fix it, not for each message. Several messages
 *   can share one.
 * - A sentence holds no secret, address or personal detail, because it is the same for everybody.
 * - A code never gets another meaning. One that is no longer used stays here, and its entry says so.
 *   A new one takes the next number of its area. An area is a part of the app that a person knows.
 */
export const PROBLEM_CODES = {
  // Anything without a code of its own. The log entry says where it happened.
  'APP-01': 'Something went wrong that has no code of its own',
  // The end of the server.
  'APP-02': 'Unlisted did not stop cleanly',

  // The address at which people open the app.
  'ADDRESS-01': 'Unlisted is opened at another address than the one in BASE_URL',

  // The copies of a SQLite database that the app makes before an upgrade.
  'BACKUP-01': 'Old copies of the database are not removed',
  'BACKUP-02': 'A copy of the database is damaged or cannot be read',

  // The list of companies that letters are written from.
  'BROKERS-01': 'The newest list of companies cannot be fetched',

  // The database while the app runs.
  'DATABASE-01': 'Postgres does not let Unlisted set the isolation level',
  'DATABASE-02': 'A connection to the database fails, or the database does not answer',
  'DATABASE-03': 'Postgres may lose changes that it has confirmed',

  // Whatever the app does with its files while it runs. A start that fails for this has a START code.
  'DISK-01': 'The disk with the data is full or read-only, or refuses the app',
  'DISK-02': 'The folders of the people are not there, or cannot be trusted',

  // The jobs that write, send and read mail, and the limits that each of them runs in.
  'JOB-01': 'This system cannot limit what a job can do',
  'JOB-02': 'A job cannot be started with its limits',
  'JOB-03': 'Jobs run with weaker protection',
  'JOB-04': 'This system cannot limit which ports a job connects to',
  'JOB-05': 'The program that writes the letters is missing, damaged or of another version',
  'JOB-06': 'A setting for the jobs is not a full path',
  'JOB-07': 'What people see of their requests is out of date, or a message to them is late',
  'JOB-08': 'Unlisted cannot tell whether it may keep the text of replies',
  'JOB-09': 'This version of Unlisted does not know the place that somebody chose',
  'JOB-10': 'Unlisted cannot tell which reminders somebody set aside',
  'JOB-11': 'Unlisted cannot tell for how long it keeps the texts of replies',

  // The mailbox that a person has connected, and its two servers. See mail-problems.ts.
  'MAILBOX-01': 'The port of a mail server is one that Unlisted or its database uses',
  'MAILBOX-02': 'The mail server does not accept the username and password',
  'MAILBOX-03': 'The mail server cannot be reached, or does not offer what Unlisted needs',
  'MAILBOX-04': 'The certificate of the mail server cannot be verified',
  'MAILBOX-05': 'The mail server takes no more letters for now',
  'MAILBOX-06': 'The mail server does not let this person send',
  'MAILBOX-07': 'The mail server does not take the addresses of the companies',
  'MAILBOX-08': 'The mail server cannot use an address with special characters',
  'MAILBOX-09': 'Unlisted cannot tell whether the mail server takes letters from this person',
  'MAILBOX-10': 'The mail server was not found, or an admin has to allow it first',

  // The start of the server: its settings, the database, and where it listens.
  'START-01': 'A setting that Unlisted needs is missing',
  'START-02': 'A file that a setting names cannot be read',
  'START-03': 'SECRET_KEY is not a valid key',
  'START-04': 'LOG_LEVEL is not a level that Unlisted knows',
  'START-05': 'BASE_URL is not an address that Unlisted can use',
  'START-06': 'LISTEN_ADDRESS is not an IP address',
  'START-07': 'PORT is not a port number',
  'START-08': 'TRUSTED_PROXIES cannot be used as it is',
  'START-09': 'The database cannot be opened',
  'START-10': 'Unlisted cannot use the database as it is',
  'START-11': 'Another program uses the port in PORT',
  'START-12': 'Unlisted is not allowed to use the port in PORT',
  'START-13': 'This machine does not have the address in LISTEN_ADDRESS',
  'START-14': 'Unlisted cannot listen, for another reason',
  'START-15': 'DATABASE_URL is not an address that Unlisted can use',
  'START-16': 'Another version of Unlisted has upgraded the database',
  'START-17': 'Another start of Unlisted is not finished yet',
  'START-18': 'The Postgres user of Unlisted lacks a right, or does not see the tables',
  'START-19': 'The Postgres database needs a backup before it can be upgraded',
  'START-20': 'Data in the database belongs to something that is gone',
  'START-21': 'A pooler shares the connections to Postgres in a way that Unlisted cannot work with',
  'START-22': 'JOB_ISOLATION is neither required nor weaker',
  'START-23': 'With weaker protection, a job could read a file that holds a secret',
  'START-24': 'The start is still waiting for Postgres',
  'START-25': 'BASE_URL has no https, and signing in without it is not allowed',
  'START-26': 'People sign in without encryption',
  'START-27': 'ALLOW_HTTP_SIGN_IN is neither true nor false',
  'START-28': 'SETUP_TOKEN is too short or too long',
  'START-29': 'The time after which people are signed out is not a number of hours',
  'START-30': 'The data would be lost together with the container',
  'START-31': 'In the container, a job could read the key',
  'START-32': 'LETTERS_A_DAY is not a number of letters',
  'START-33': 'A setting of the sign-in service is missing or cannot be used',
  'START-34': 'With these settings, nobody could sign in or become an admin',
  'START-35': 'The sign-in service is asked without encryption',
  'START-36': 'Passwords are switched off, and some accounts have no other way to sign in',
  'START-37': 'Some accounts belong to another sign-in service than the one that is set',
  'START-38': 'AUDIT_KEPT_FOR_DAYS is not a number of days that Unlisted can use',

  // Practice mode, in which everything works on a copy and no letter leaves the app.
  'PRACTICE-01': 'Practice mode is on, and this version of Unlisted cannot practise',
  'PRACTICE-02': 'Unlisted cannot tell whether practice mode is on',
  'PRACTICE-03': 'DATABASE_URL names the copy that practice mode works on',

  // What the app keeps about the requests of a person, in their folder.
  'RECORD-01': 'Mail in the mailbox made the record of the requests unusable',
  'RECORD-02': 'The work for a person is on hold, because their folder is not as Unlisted left it',
  'RECORD-03': 'The record of the requests of somebody is very large, or grew a lot at once',

  // The saved passwords and tokens, and the key that protects them.
  'KEY-01': 'A saved password or token does not open with this SECRET_KEY',

  // The reverse proxy in front of the app, while the app runs.
  'PROXY-01': 'A reverse proxy is not named in TRUSTED_PROXIES',
  'PROXY-02': 'A reverse proxy does not say who the visitor is',
  'PROXY-03': 'A reverse proxy gives something that is not an IP address',

  // The sign-in service, and who gets in through it.
  'SIGNIN-01': 'The sign-in service does not say which groups somebody is in',
  'SIGNIN-02': 'Somebody is in none of the groups that may use Unlisted',
  'SIGNIN-03':
    'An email address from the sign-in service belongs to an account that is there already',
  'SIGNIN-04': 'The only admin is not in the group for admins any more',
  'SIGNIN-05': 'The sign-in service gives an address or an id that Unlisted cannot use',
  'SIGNIN-06': 'Somebody from the sign-in service gets no account by themselves',
  'SIGNIN-07': 'The sign-in service cannot be reached, or does not answer',
  'SIGNIN-08': 'Unlisted may not connect to an address of the sign-in service',
  'SIGNIN-09': 'The sign-in service calls itself by another address',
  'SIGNIN-10': 'The sign-in service does not accept Unlisted',
  'SIGNIN-11': 'An answer of the sign-in service cannot be used',
  'SIGNIN-12': 'The sign-in service refused somebody, or what Unlisted asked for',
  'SIGNIN-13': 'A sign-in through the service could not be finished',
  'SIGNIN-14': 'The sign-in service gives Unlisted no refresh token',
  'SIGNIN-15': 'The sign-in service does not vouch for somebody any more',
  'SIGNIN-16': 'An account could not be connected with somebody from the sign-in service',
  'SIGNIN-17': 'Somebody could not choose a first password',
  'SIGNIN-18': 'A link from Unlisted does not work, or not any more',
  'SIGNIN-19': 'The command for a new password made no link',

  // Messages outside the app.
  'MESSAGES-01': 'Messages do not get through to a channel outside the app',
  'MESSAGES-02': 'NTFY_SERVER or OUTBOUND_ALLOW cannot be used as it is',
  'MESSAGES-03': 'Messages may go out without encryption',

  // The pages that the browser shows.
  'WEB-01': 'The pages of Unlisted are missing or cannot be read',
} as const;

export type ProblemCode = keyof typeof PROBLEM_CODES;

/**
 * An error whose message is written for the person who can fix it, so the log shows it. The message must
 * hold no secret, address or personal detail, and no words of a library, which could hold one.
 */
export class ProblemError extends Error {
  constructor(
    readonly problemCode: ProblemCode,
    message: string,
    /**
     * What `describeError` says about the error behind this one, if there is one. That error itself is not
     * kept, not even as the `cause`: printing this one would show it.
     */
    readonly origin?: ErrorFields,
  ) {
    super(message);
  }
}

/**
 * The code to log or show for anything that was thrown, as the field `problemCode`. It never throws, and
 * what it gives is always in the list, also if an odd object holds something else there.
 */
export function problemCodeOf(error: unknown): ProblemCode {
  try {
    if (error instanceof ProblemError) {
      // Asked only once: an odd object could give something else the second time.
      const code: unknown = error.problemCode;
      if (isProblemCode(code)) return code;
    }
  } catch {
    // Something that cannot even be asked, which a proxy can bring about.
  }
  return 'APP-01';
}

function isProblemCode(value: unknown): value is ProblemCode {
  return typeof value === 'string' && Object.hasOwn(PROBLEM_CODES, value);
}
