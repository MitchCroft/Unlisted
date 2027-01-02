import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { UpstreamError } from '../ports/upstream.js';
import { PROBLEM_CODES, ProblemError, problemCodeOf } from './problems.js';

const codes = Object.keys(PROBLEM_CODES);
const sentences = Object.values(PROBLEM_CODES);

/**
 * A second copy of the list, on purpose. People look codes up for years, also in old logs, so a code
 * must never get another meaning. A new code adds a line here. Any other change to a line is only
 * right if the sentence still means the same.
 */
const KNOWN = [
  'APP-01: Something went wrong that has no code of its own',
  'APP-02: Unlisted did not stop cleanly',
  'ADDRESS-01: Unlisted is opened at another address than the one in BASE_URL',
  'BACKUP-01: Old copies of the database are not removed',
  'BACKUP-02: A copy of the database is damaged or cannot be read',
  'BROKERS-01: The newest list of companies cannot be fetched',
  'DATABASE-01: Postgres does not let Unlisted set the isolation level',
  'DATABASE-02: A connection to the database fails, or the database does not answer',
  'DATABASE-03: Postgres may lose changes that it has confirmed',
  'DISK-01: The disk with the data is full or read-only, or refuses the app',
  'DISK-02: The folders of the people are not there, or cannot be trusted',
  'JOB-01: This system cannot limit what a job can do',
  'JOB-02: A job cannot be started with its limits',
  'JOB-03: Jobs run with weaker protection',
  'JOB-04: This system cannot limit which ports a job connects to',
  'JOB-05: The program that writes the letters is missing, damaged or of another version',
  'JOB-06: A setting for the jobs is not a full path',
  'JOB-07: What people see of their requests is out of date, or a message to them is late',
  'JOB-08: Unlisted cannot tell whether it may keep the text of replies',
  'JOB-09: This version of Unlisted does not know the place that somebody chose',
  'JOB-10: Unlisted cannot tell which reminders somebody set aside',
  'JOB-11: Unlisted cannot tell for how long it keeps the texts of replies',
  'MAILBOX-01: The port of a mail server is one that Unlisted or its database uses',
  'MAILBOX-02: The mail server does not accept the username and password',
  'MAILBOX-03: The mail server cannot be reached, or does not offer what Unlisted needs',
  'MAILBOX-04: The certificate of the mail server cannot be verified',
  'MAILBOX-05: The mail server takes no more letters for now',
  'MAILBOX-06: The mail server does not let this person send',
  'MAILBOX-07: The mail server does not take the addresses of the companies',
  'MAILBOX-08: The mail server cannot use an address with special characters',
  'MAILBOX-09: Unlisted cannot tell whether the mail server takes letters from this person',
  'MAILBOX-10: The mail server was not found, or an admin has to allow it first',
  'START-01: A setting that Unlisted needs is missing',
  'START-02: A file that a setting names cannot be read',
  'START-03: SECRET_KEY is not a valid key',
  'START-04: LOG_LEVEL is not a level that Unlisted knows',
  'START-05: BASE_URL is not an address that Unlisted can use',
  'START-06: LISTEN_ADDRESS is not an IP address',
  'START-07: PORT is not a port number',
  'START-08: TRUSTED_PROXIES cannot be used as it is',
  'START-09: The database cannot be opened',
  'START-10: Unlisted cannot use the database as it is',
  'START-11: Another program uses the port in PORT',
  'START-12: Unlisted is not allowed to use the port in PORT',
  'START-13: This machine does not have the address in LISTEN_ADDRESS',
  'START-14: Unlisted cannot listen, for another reason',
  'START-15: DATABASE_URL is not an address that Unlisted can use',
  'START-16: Another version of Unlisted has upgraded the database',
  'START-17: Another start of Unlisted is not finished yet',
  'START-18: The Postgres user of Unlisted lacks a right, or does not see the tables',
  'START-19: The Postgres database needs a backup before it can be upgraded',
  'START-20: Data in the database belongs to something that is gone',
  'START-21: A pooler shares the connections to Postgres in a way that Unlisted cannot work with',
  'START-22: JOB_ISOLATION is neither required nor weaker',
  'START-23: With weaker protection, a job could read a file that holds a secret',
  'START-24: The start is still waiting for Postgres',
  'START-25: BASE_URL has no https, and signing in without it is not allowed',
  'START-26: People sign in without encryption',
  'START-27: ALLOW_HTTP_SIGN_IN is neither true nor false',
  'START-28: SETUP_TOKEN is too short or too long',
  'START-29: The time after which people are signed out is not a number of hours',
  'START-30: The data would be lost together with the container',
  'START-31: In the container, a job could read the key',
  'START-32: LETTERS_A_DAY is not a number of letters',
  'START-33: A setting of the sign-in service is missing or cannot be used',
  'START-34: With these settings, nobody could sign in or become an admin',
  'START-35: The sign-in service is asked without encryption',
  'START-36: Passwords are switched off, and some accounts have no other way to sign in',
  'START-37: Some accounts belong to another sign-in service than the one that is set',
  'START-38: AUDIT_KEPT_FOR_DAYS is not a number of days that Unlisted can use',
  'PRACTICE-01: Practice mode is on, and this version of Unlisted cannot practise',
  'PRACTICE-02: Unlisted cannot tell whether practice mode is on',
  'PRACTICE-03: DATABASE_URL names the copy that practice mode works on',
  'RECORD-01: Mail in the mailbox made the record of the requests unusable',
  'RECORD-02: The work for a person is on hold, because their folder is not as Unlisted left it',
  'RECORD-03: The record of the requests of somebody is very large, or grew a lot at once',
  'KEY-01: A saved password or token does not open with this SECRET_KEY',
  'PROXY-01: A reverse proxy is not named in TRUSTED_PROXIES',
  'PROXY-02: A reverse proxy does not say who the visitor is',
  'PROXY-03: A reverse proxy gives something that is not an IP address',
  'SIGNIN-01: The sign-in service does not say which groups somebody is in',
  'SIGNIN-02: Somebody is in none of the groups that may use Unlisted',
  'SIGNIN-03: An email address from the sign-in service belongs to an account that is there already',
  'SIGNIN-04: The only admin is not in the group for admins any more',
  'SIGNIN-05: The sign-in service gives an address or an id that Unlisted cannot use',
  'SIGNIN-06: Somebody from the sign-in service gets no account by themselves',
  'SIGNIN-07: The sign-in service cannot be reached, or does not answer',
  'SIGNIN-08: Unlisted may not connect to an address of the sign-in service',
  'SIGNIN-09: The sign-in service calls itself by another address',
  'SIGNIN-10: The sign-in service does not accept Unlisted',
  'SIGNIN-11: An answer of the sign-in service cannot be used',
  'SIGNIN-12: The sign-in service refused somebody, or what Unlisted asked for',
  'SIGNIN-13: A sign-in through the service could not be finished',
  'SIGNIN-14: The sign-in service gives Unlisted no refresh token',
  'SIGNIN-15: The sign-in service does not vouch for somebody any more',
  'SIGNIN-16: An account could not be connected with somebody from the sign-in service',
  'SIGNIN-17: Somebody could not choose a first password',
  'SIGNIN-18: A link from Unlisted does not work, or not any more',
  'SIGNIN-19: The command for a new password made no link',
  'MESSAGES-01: Messages do not get through to a channel outside the app',
  'MESSAGES-02: NTFY_SERVER or OUTBOUND_ALLOW cannot be used as it is',
  'MESSAGES-03: Messages may go out without encryption',
  'WEB-01: The pages of Unlisted are missing or cannot be read',
];

describe('[error-codes] the list of codes', () => {
  it('gives no code another meaning, and leaves none out', () => {
    const list = Object.entries(PROBLEM_CODES).map(([code, sentence]) => `${code}: ${sentence}`);
    expect(list).toEqual(KNOWN);
  });

  it('has an area and a number of two digits in each code', () => {
    for (const code of codes) expect(code).toMatch(/^[A-Z]{3,}-\d{2}$/);
  });

  // The compiler refuses a code that is there twice.
  it('counts from 01 in each area, without a gap', () => {
    const last = new Map<string, number>();
    for (const code of codes) {
      const [area = '', number] = code.split('-');
      const next = (last.get(area) ?? 0) + 1;
      expect(Number(number), code).toBe(next);
      last.set(area, next);
    }
  });

  it('has a sentence of its own for each code, on one line and without a full stop', () => {
    expect(new Set(sentences).size).toBe(sentences.length);
    for (const sentence of sentences) expect(sentence).toMatch(/^[A-Z][^\n:]+[^.\s]$/);
  });

  it('calls the brokers "companies", as every screen does', () => {
    for (const sentence of sentences) expect(sentence).not.toMatch(/broker/i);
  });
});

describe('[error-codes] an error with a code', () => {
  it('keeps its message as it is', () => {
    const error = new ProblemError('START-07', 'made-up message');
    expect(error).toBeInstanceOf(Error);
    expect(error.message).toBe('made-up message');
    expect(problemCodeOf(error)).toBe('START-07');
  });

  it('keeps only what it is given about the error that it stands for', () => {
    const origin = { error: 'MadeUpError', code: 'EACCES' };
    const error = new ProblemError('START-09', 'made-up message', origin);
    expect(error.origin).toEqual(origin);
    expect(error).not.toHaveProperty('cause');
    expect(new ProblemError('START-07', 'made-up message').origin).toBeUndefined();
  });

  it('can be of a more specific class', () => {
    class MadeUpError extends ProblemError {}
    expect(problemCodeOf(new MadeUpError('START-01', 'made-up message'))).toBe('START-01');
  });

  it('can be a failure of upstream, which has the general code when nobody gave it one', () => {
    const message = 'made-up message';
    const error = new UpstreamError('not-finished', message, 'BROKERS-01');
    expect(error).toMatchObject({ name: 'UpstreamError', problem: 'not-finished', message });
    expect(problemCodeOf(error)).toBe('BROKERS-01');
    expect(problemCodeOf(new UpstreamError('not-finished', message))).toBe('APP-01');
  });

  it.each([
    ['another error', new Error('START-07')],
    ['an error with a code of the system', Object.assign(new Error('x'), { code: 'EACCES' })],
    [
      'an error that only looks like one',
      Object.assign(new Error('x'), { problemCode: 'START-07' }),
    ],
    ['a text', 'START-07'],
    ['nothing', undefined],
    ['null', null],
  ])('is the only thing with a code of its own: %s has the general one', (_what, thrown) => {
    expect(problemCodeOf(thrown)).toBe('APP-01');
  });

  it('is never in the way: something that cannot even be asked has the general code', () => {
    const trap = (): never => {
      throw new Error('made-up message');
    };
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    const odd = new Proxy(new ProblemError('START-07', 'x'), { get: trap });
    for (const thrown of [proxy, odd, new Proxy({}, { getPrototypeOf: trap })]) {
      expect(problemCodeOf(thrown)).toBe('APP-01');
    }
  });

  const withField = (field: PropertyDescriptor): ProblemError =>
    Object.defineProperty(new ProblemError('START-09', 'x'), 'problemCode', field);

  // The types allow none of these. The last one is no JSON, so with it the log would lose the entry.
  it.each([
    ['a text that is not in the list', 'made-up-marker'],
    ['a name that every object has', 'toString'],
    ['a list with a code in it', ['START-07']],
    ['nothing', undefined],
    ['a very large number', 1n],
  ])('passes on only a code from the list: %s becomes the general one', (_what, value) => {
    expect(problemCodeOf(withField({ value }))).toBe('APP-01');
  });

  it('asks the error only once, so that what it gives is what it has checked', () => {
    const answers = ['START-07', 'made-up-marker', 'made-up-marker'];
    expect(problemCodeOf(withField({ get: () => answers.shift() }))).toBe('START-07');
  });
});

describe('[error-codes] the page docs/wiki/troubleshooting.md', () => {
  const page = readFileSync(
    new URL('../../../../docs/wiki/troubleshooting.md', import.meta.url),
    'utf8',
  );
  // Each heading of this level is an entry.
  const entries = page.split(/^(?=#{1,3} )/m).filter((part) => part.startsWith('### '));

  it('has an entry for each code, and none for anything else, with the same sentence', () => {
    expect(entries.map((entry) => entry.split('\n')[0])).toEqual(
      Object.entries(PROBLEM_CODES).map(([code, sentence]) => `### ${code}: ${sentence}`),
    );
  });

  it('says in each entry what it means, how to check and how to fix it', () => {
    for (const entry of entries) {
      // Each has text of its own after it.
      expect(entry.match(/^\*\*.+?\*\*(?= \S)/gm), entry.split('\n')[0]).toEqual([
        '**What it means.**',
        '**How to check.**',
        '**How to fix it.**',
      ]);
    }
  });
});
