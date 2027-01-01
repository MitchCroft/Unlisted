import { inspect } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { buildJobEnvironment, type MailEnvironment, type MailVariable } from './job-environment.js';

/** What every job gets, whatever it is for. */
const EVERY_JOB = { FDB_HOME: '/data/people/p1', FDB_SORT: 'off' };

const build = (mail: MailEnvironment): Record<string, string> =>
  buildJobEnvironment({ home: '/data/people/p1', mail, inherited: {} });

/** What a stored setting could hold in spite of the types. */
const buildUnchecked = (name: string, value: unknown): (() => unknown) => {
  return () => build({ [name]: value });
};

function errorOf(work: () => unknown): Error {
  try {
    work();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('Expected an error');
}

// Unusual characters, and a part on each side of the one that is refused.
const PARTS = ['v\u00f6r-%s-$&', '\u{1f511}-n\u00e4ch-{}'] as const;

function expectNothingRepeated(error: Error): void {
  const shown = [
    error.message,
    error.stack,
    String(error.cause),
    JSON.stringify(error),
    inspect(error, { showHidden: true, depth: null }),
  ].join('\n');
  for (const part of PARTS) expect(shown).not.toContain(part);
  expect(error.cause).toBeUndefined();
}

const HIDDEN_CHARACTERS = [
  '\0',
  '\n',
  '\r',
  '\r\nFDB_HOME=/data/people/p2',
  '\t',
  '\u001b',
  '\u007f',
  '\u0085',
  '\u2028',
  '\u2029',
  '\ud800',
];

describe('[isolation-rule-5] buildJobEnvironment', () => {
  it('contains only what every job gets, the allowed inherited variables and the mail variables', () => {
    const env = buildJobEnvironment({
      home: '/data/people/p1',
      mail: { FDB_SMTP_HOST: 'smtp.example.org', FDB_SMTP_PASS: 'pw' },
      inherited: { PATH: '/usr/bin', LANG: 'en_AU.UTF-8' },
    });
    expect(env).toEqual({
      ...EVERY_JOB,
      PATH: '/usr/bin',
      LANG: 'en_AU.UTF-8',
      FDB_SMTP_HOST: 'smtp.example.org',
      FDB_SMTP_PASS: 'pw',
    });
  });

  it('has the checked addresses of the mail servers for the launcher, if there are any', () => {
    const job = { home: '/data/people/p1', mail: {}, inherited: {} };
    expect(buildJobEnvironment(job)).not.toHaveProperty('UNLISTED_MAIL_ADDRESSES');
    const mailAddresses = { sending: ['192.0.2.1', '2001:db8::1'] };
    expect(buildJobEnvironment({ ...job, mailAddresses })).toEqual({
      ...EVERY_JOB,
      UNLISTED_MAIL_ADDRESSES: '{"sending":["192.0.2.1","2001:db8::1"]}',
    });
  });

  it('never inherits anything else from the process environment', () => {
    process.env['APP_MASTER_KEY'] = 'super-secret';
    const env = buildJobEnvironment({ home: '/data/people/p1', mail: {}, inherited: {} });
    expect(env).toEqual(EVERY_JOB);
    delete process.env['APP_MASTER_KEY'];
  });

  // Upstream can move mail into folders of its own. The app promises that it only reads.
  it('always says that upstream leaves the mailbox alone, whatever the job is given', () => {
    const on = { FDB_SORT: 'on', FDB_SORT_FOLDER: 'Filed' };
    expect(build({})).toEqual(EVERY_JOB);
    const env = buildJobEnvironment({ home: '/data/people/p1', mail: {}, inherited: on as object });
    expect(env).toEqual(EVERY_JOB);
    expect(() => build(on as object)).toThrow('FDB_SORT is not a mail setting that a job may get');
  });

  it('rejects a relative home folder, as upstream does', () => {
    expect(() => buildJobEnvironment({ home: 'people/p1', mail: {}, inherited: {} })).toThrow(
      /absolute/,
    );
  });
});

describe("[isolation-rule-5] variables from the app's own environment", () => {
  const buildWith = (inherited: NodeJS.ProcessEnv): Record<string, string> =>
    buildJobEnvironment({ home: '/data/people/p1', mail: {}, inherited });
  const LISTED = {
    PATH: '/usr/local/bin:/opt/caf\u00e9 tools/bin',
    LANG: 'en_AU.UTF-8',
    LC_ALL: 'C.UTF-8',
    TZ: 'Australia/Sydney',
  };

  it('passes on the four listed ones exactly as they are', () => {
    expect(buildWith(LISTED)).toEqual({ ...EVERY_JOB, ...LISTED });
  });

  it.each([
    'SECRET_KEY',
    'DATABASE_URL',
    'FDB_HOME',
    'FDB_SMTP_HOST',
    'FDB_SMTP_PORT',
    'FDB_SMTP_SECURITY',
    'FDB_SMTP_USER',
    'FDB_SMTP_PASS',
    'FDB_IMAP_HOST',
    'FDB_IMAP_PORT',
    'FDB_IMAP_SECURITY',
    'FDB_IMAP_FOLDERS',
    'FDB_MAIL_CA_FILE',
    'FDB_IMAP_USER',
    'FDB_IMAP_PASS',
    'FDB_SMTP_SSL',
    'FDB_GMAIL_ACCESS_TOKEN',
    'FDB_SIMPLELOGIN_API_KEY',
    'FDB_SORT',
    'FDB_SORT_FOLDER',
    'HTTP_PROXY',
    'HTTPS_PROXY',
    'https_proxy',
    'ALL_PROXY',
    'PYTHONPATH',
    'PYTHONHOME',
    'PYTHONSTARTUP',
    'LD_PRELOAD',
    'LD_LIBRARY_PATH',
    'NODE_OPTIONS',
    'SSL_CERT_FILE',
    'HOME',
    'path',
    'PATH ',
    'LC_ALL\0',
    'constructor',
    '__proto__',
  ])('leaves out %j without an error, also when its value could not be passed on', (name) => {
    // JSON.parse makes __proto__ a name like any other.
    const other = JSON.parse(`{${JSON.stringify(name)}:"synthetic\\u0000"}`) as NodeJS.ProcessEnv;
    const env = buildWith({ ...LISTED, ...other });
    expect(env).toEqual({ ...EVERY_JOB, ...LISTED });
    expect(Object.getPrototypeOf(env)).toBe(Object.prototype);
  });

  it("can be given the app's whole environment, and the job gets no secret", () => {
    vi.stubEnv('SECRET_KEY', 'synthetic-key');
    vi.stubEnv('TZ', 'Australia/Sydney');
    vi.stubEnv('LC_ALL', undefined);
    try {
      const env = buildWith(process.env);
      expect(env).toMatchObject({ PATH: process.env['PATH'], TZ: 'Australia/Sydney' });
      expect(env).not.toHaveProperty('LC_ALL');
      const allowed = ['FDB_HOME', 'FDB_SORT', 'PATH', 'LANG', 'LC_ALL', 'TZ'];
      expect(Object.keys(env).filter((name) => !allowed.includes(name))).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('leaves out a listed one that has no value', () => {
    expect(buildWith({ ...LISTED, TZ: undefined })).not.toHaveProperty('TZ');
  });

  it('does not let one replace the home folder or a mail setting', () => {
    const env = buildJobEnvironment({
      home: '/data/people/p1',
      mail: { FDB_SMTP_HOST: 'smtp.example.org' },
      inherited: { FDB_HOME: '/data/people/p2', FDB_SMTP_HOST: 'other.example.org' } as object,
    });
    expect(env).toEqual({ ...EVERY_JOB, FDB_SMTP_HOST: 'smtp.example.org' });
  });

  describe.each(Object.keys(LISTED))('%s', (name) => {
    it.each(HIDDEN_CHARACTERS)('is refused with %j in it, without its value', (character) => {
      const error = errorOf(() => buildWith({ [name]: PARTS.join(character) }));
      expect(error.message).toBe(
        `${name} must be text without line breaks or other control characters`,
      );
      expectNothingRepeated(error);
    });
  });
});

describe('[isolation-rule-5] the home folder', () => {
  const buildAt = (home: unknown): (() => unknown) => {
    return () => buildJobEnvironment({ home: home as string, mail: {}, inherited: {} });
  };

  it.each(HIDDEN_CHARACTERS)('is refused with %j in it, without its value', (character) => {
    const error = errorOf(buildAt(`/data/${PARTS.join(character)}`));
    expect(error.message).toBe(
      'FDB_HOME must be text without line breaks or other control characters',
    );
    expectNothingRepeated(error);
  });

  it.each([undefined, null, 993, [PARTS[0]]])('is refused when it is not text (%j)', (home) => {
    const error = errorOf(buildAt(home));
    expect(error.message).toMatch(/^FDB_HOME must be text/);
    expectNothingRepeated(error);
  });

  it('is not repeated when it is relative', () => {
    expectNothingRepeated(errorOf(buildAt(PARTS.join('/'))));
  });
});

describe('[isolation-rule-5] the ports and security modes', () => {
  it.each(['ssl', 'starttls'] as const)('passes on the ports and the mode %s', (security) => {
    const mail = {
      FDB_SMTP_HOST: 'smtp.example.org',
      FDB_SMTP_PORT: '2587',
      FDB_SMTP_SECURITY: security,
      FDB_IMAP_HOST: 'imap.example.org',
      FDB_IMAP_PORT: '1143',
      FDB_IMAP_SECURITY: security,
    };
    expect(build(mail)).toEqual({ ...EVERY_JOB, ...mail });
  });

  it('leaves them out when they are not given, so upstream uses its own', () => {
    const hosts = { FDB_SMTP_HOST: 'smtp.example.org', FDB_IMAP_HOST: 'imap.example.org' };
    expect(build(hosts)).toEqual({ ...EVERY_JOB, ...hosts });
  });

  it.each(['1', '993', '65535'])('accepts port %s', (port) => {
    const ports = { FDB_SMTP_PORT: port, FDB_IMAP_PORT: port };
    expect(build(ports)).toMatchObject(ports);
  });

  it.each([
    '',
    '0',
    '65536',
    '100000',
    '-1',
    '0993',
    '9.5',
    '1e3',
    ' 993',
    '993 ',
    '993\n',
    '993\r\nFDB_HOME=/data/people/p2',
    '993\0FDB_HOME=/data/people/p2',
    '\u0669\u0669\u0663',
    993,
    undefined,
  ])('refuses the port %j', (port) => {
    expect(buildUnchecked('FDB_IMAP_PORT', port)).toThrow(/^FDB_IMAP_PORT must be a port/);
    expect(buildUnchecked('FDB_SMTP_PORT', port)).toThrow(/^FDB_SMTP_PORT must be a port/);
  });

  it.each([
    '',
    'none',
    'plain',
    'tls',
    'SSL',
    'STARTTLS',
    ' ssl',
    'starttls\n',
    'ssl\nFDB_HOME=/data/people/p2',
    'ssl\0FDB_HOME=/data/people/p2',
    ['ssl'],
    undefined,
  ])('refuses the security mode %j, so no job can ask for unencrypted mail', (security) => {
    expect(buildUnchecked('FDB_IMAP_SECURITY', security)).toThrow(/^FDB_IMAP_SECURITY must be ssl/);
    expect(buildUnchecked('FDB_SMTP_SECURITY', security)).toThrow(/^FDB_SMTP_SECURITY must be ssl/);
  });

  it('does not repeat a refused value, which could be a password in the wrong field', () => {
    for (const name of [
      'FDB_SMTP_PORT',
      'FDB_SMTP_SECURITY',
      'FDB_IMAP_PORT',
      'FDB_IMAP_SECURITY',
    ]) {
      expect(buildUnchecked(name, 'synthetic-password')).not.toThrow(/synthetic-password/);
    }
  });

  it('does not compile with a setting that is not on the list, or an unencrypted mode', () => {
    // @ts-expect-error A separate password for reading mail is not supported (#124).
    const password: MailEnvironment = { FDB_IMAP_PASS: 'synthetic-password' };
    // @ts-expect-error Upstream has no such mode, and the app must not offer one.
    const reading: MailEnvironment = { FDB_IMAP_SECURITY: 'none' };
    // @ts-expect-error Nor for sending.
    const sending: MailEnvironment = { FDB_SMTP_SECURITY: 'none' };
    expect([password, reading, sending]).toHaveLength(3);
  });
});

describe('[isolation-rule-5] every mail setting', () => {
  const VALID: Required<MailEnvironment> = {
    FDB_SMTP_HOST: 'smtp.example.org',
    FDB_SMTP_PORT: '587',
    FDB_SMTP_SECURITY: 'starttls',
    FDB_SMTP_USER: 'zoe@example.org',
    // Unusual, but a password may hold it: only control characters are refused.
    FDB_SMTP_PASS: ` p\u00e4ss "w$rd'\\ %s {} ,=\u00a0\u{1f511} `,
    FDB_IMAP_HOST: 'imap.example.org:993',
    FDB_IMAP_PORT: '993',
    FDB_IMAP_SECURITY: 'ssl',
    FDB_IMAP_USER: 'zoe@example.org',
    FDB_IMAP_FOLDERS: 'INBOX, [Gmail]/Spam, Entw\u00fcrfe',
    FDB_MAIL_CA_FILE: '/etc/ssl/mail server.pem',
  };
  const NAMES = Object.keys(VALID) as MailVariable[];

  it('is passed on exactly as it is', () => {
    expect(build(VALID)).toEqual({ ...EVERY_JOB, ...VALID });
  });

  describe.each(NAMES)('%s', (name) => {
    it.each(HIDDEN_CHARACTERS)(
      'is refused with %j in it, by an error that names it and not its value',
      (character) => {
        const error = errorOf(buildUnchecked(name, PARTS.join(character)));
        expect(error.message).toMatch(new RegExp(`^${name} must `));
        expectNothingRepeated(error);
      },
    );

    it.each(['\0', '\n'])('is refused with %j at the end of a good value', (character) => {
      expect(buildUnchecked(name, `${VALID[name]}${character}`)).toThrow(`${name} must `);
    });

    it.each([undefined, null, 993, [PARTS[0]], { text: PARTS[0] }])(
      'is refused when it is not text (%j)',
      (value) => {
        const error = errorOf(buildUnchecked(name, value));
        expect(error.message).toMatch(new RegExp(`^${name} must `));
        expectNothingRepeated(error);
      },
    );
  });

  it.each(['', ' ', ',', ' , ,', '\u00a0'])(
    'refuses the folders %j, with which upstream would read no mail and not say so',
    (folders) => {
      expect(buildUnchecked('FDB_IMAP_FOLDERS', folders)).toThrow(
        /^FDB_IMAP_FOLDERS must name at least one folder, or be left out$/,
      );
    },
  );

  it.each(['INBOX,', ',INBOX', 'INBOX, ,Junk'])(
    'accepts the folders %j, because upstream skips the empty name',
    (folders) => {
      expect(build({ FDB_IMAP_FOLDERS: folders })).toMatchObject({ FDB_IMAP_FOLDERS: folders });
    },
  );

  it.each([
    'FDB_HOME',
    'FDB_IMAP_PASS',
    'FDB_IMAP_SSL',
    'FDB_SMTP_SSL',
    'FDB_GMAIL_ACCESS_TOKEN',
    'FDB_SORT',
    'FDB_SORT_FOLDER',
  ])('refuses %s, which is not on the list', (name) => {
    const error = errorOf(buildUnchecked(name, PARTS[0]));
    expect(error.message).toBe(`${name} is not a mail setting that a job may get`);
    expectNothingRepeated(error);
  });

  it.each([
    'PATH',
    'PYTHONPATH',
    'fdb_smtp_pass',
    'FDB_SMTP_PASS ',
    'FDB_SMTP_PASS\n',
    'constructor',
    'toString',
    '__proto__',
    '',
    PARTS[0],
    `FDB_${PARTS[1]}`,
  ])(
    'refuses %j without repeating it, because it does not look like a name of upstream',
    (name) => {
      // JSON.parse, as for a stored setting, makes __proto__ a name like any other.
      const mail = JSON.parse(`{${JSON.stringify(name)}:"value"}`) as MailEnvironment;
      const error = errorOf(() => build(mail));
      expect(error.message).toBe('There is a mail setting with a name that a job may not get');
      expectNothingRepeated(error);
    },
  );

  it('refuses a setting that is not on the list also beside good ones', () => {
    const stored = { ...VALID, FDB_HOME: '/data/people/p2' };
    // This compiles, so the types alone do not keep it out.
    expect(() => build(stored)).toThrow(/^FDB_HOME is not a mail setting/);
  });
});
