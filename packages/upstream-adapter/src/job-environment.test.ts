import { describe, expect, it } from 'vitest';
import { buildJobEnvironment, type MailEnvironment } from './job-environment.js';

describe('[isolation-rule-5] buildJobEnvironment', () => {
  it('contains only FDB_HOME, the allowed inherited variables and the mail variables', () => {
    const env = buildJobEnvironment({
      home: '/data/people/p1',
      mail: { FDB_SMTP_HOST: 'smtp.example.org', FDB_SMTP_PASS: 'pw' },
      inherited: { PATH: '/usr/bin', LANG: 'en_AU.UTF-8' },
    });
    expect(env).toEqual({
      FDB_HOME: '/data/people/p1',
      PATH: '/usr/bin',
      LANG: 'en_AU.UTF-8',
      FDB_SMTP_HOST: 'smtp.example.org',
      FDB_SMTP_PASS: 'pw',
    });
  });

  it('never inherits anything else from the process environment', () => {
    process.env['APP_MASTER_KEY'] = 'super-secret';
    const env = buildJobEnvironment({ home: '/data/people/p1', mail: {}, inherited: {} });
    expect(Object.keys(env)).toEqual(['FDB_HOME']);
    delete process.env['APP_MASTER_KEY'];
  });

  it('rejects a relative home folder, as upstream does', () => {
    expect(() => buildJobEnvironment({ home: 'people/p1', mail: {}, inherited: {} })).toThrow(
      /absolute/,
    );
  });
});

describe('[isolation-rule-5] the port and security mode for reading mail', () => {
  const build = (mail: MailEnvironment): Record<string, string> =>
    buildJobEnvironment({ home: '/data/people/p1', mail, inherited: {} });

  /** What a stored setting could hold in spite of the types. */
  const buildUnchecked = (name: string, value: unknown): (() => unknown) => {
    return () => build({ [name]: value });
  };

  it.each(['ssl', 'starttls'] as const)('passes on a port and the mode %s', (security) => {
    const mail = {
      FDB_IMAP_HOST: 'imap.example.org',
      FDB_IMAP_PORT: '1143',
      FDB_IMAP_SECURITY: security,
    };
    expect(build(mail)).toEqual({ FDB_HOME: '/data/people/p1', ...mail });
  });

  it('leaves both out when they are not given, so upstream uses implicit TLS on port 993', () => {
    expect(Object.keys(build({ FDB_IMAP_HOST: 'imap.example.org' }))).toEqual([
      'FDB_HOME',
      'FDB_IMAP_HOST',
    ]);
  });

  it.each(['1', '993', '65535'])('accepts port %s', (port) => {
    expect(build({ FDB_IMAP_PORT: port })).toMatchObject({ FDB_IMAP_PORT: port });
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
    expect(buildUnchecked('FDB_IMAP_PORT', port)).toThrow(/^FDB_IMAP_PORT must be/);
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
  ])('refuses the security mode %j, so no job can ask for an unencrypted mailbox', (security) => {
    expect(buildUnchecked('FDB_IMAP_SECURITY', security)).toThrow(/^FDB_IMAP_SECURITY must be/);
  });

  it('does not repeat a refused value, which could be a password in the wrong field', () => {
    for (const name of ['FDB_IMAP_PORT', 'FDB_IMAP_SECURITY']) {
      expect(buildUnchecked(name, 'synthetic-password')).not.toThrow(/synthetic-password/);
    }
  });

  it('does not compile with a setting that is not on the list, or an unencrypted mode', () => {
    // @ts-expect-error A separate login for reading mail is not supported (#124).
    const user: MailEnvironment = { FDB_IMAP_USER: 'zoe' };
    // @ts-expect-error Nor is a second password.
    const password: MailEnvironment = { FDB_IMAP_PASS: 'synthetic-password' };
    // @ts-expect-error Upstream has no such mode, and the app must not offer one.
    const security: MailEnvironment = { FDB_IMAP_SECURITY: 'none' };
    expect([user, password, security]).toHaveLength(3);
  });
});
