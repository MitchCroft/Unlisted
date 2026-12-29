import { describe, expect, it } from 'vitest';
import {
  checkMailSettings,
  type MailServer,
  type MailSettings,
  type MailSettingsField,
} from './mail-settings.js';

const valid: MailSettings = {
  username: 'zoe@example.org',
  sending: { host: 'smtp.example.org', port: 587, security: 'starttls' },
  reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
};

type Input = Readonly<Record<string, unknown>>;

const withServer = (name: 'sending' | 'reading', change: Input): Input => ({
  ...valid,
  [name]: { ...valid[name], ...change },
});

/** Input with one field changed. */
const withField = (field: MailSettingsField, value: unknown): Input => {
  const [name, part] = field.split('.');
  if (part !== undefined && (name === 'sending' || name === 'reading')) {
    return withServer(name, { [part]: value });
  }
  return { ...valid, [field]: value };
};

/** The fields that were refused, or none when the settings are fine. */
const refused = (input: unknown): readonly MailSettingsField[] => {
  const check = checkMailSettings(input);
  return check.ok ? [] : check.problems.map((problem) => problem.field);
};

const messages = (input: unknown): string => {
  const check = checkMailSettings(input);
  return check.ok ? '' : check.problems.map((problem) => problem.message).join('\n');
};

/** Settings to read mail with STARTTLS from this host. */
const starttlsFrom = (host: string): Input =>
  withServer('reading', { host, port: 143, security: 'starttls' });

const SERVERS = ['sending', 'reading'] as const;
const TEXT_FIELDS = ['username', 'sending.host', 'reading.host'] as const;

describe('[mail-presets] mail settings that are complete are accepted', () => {
  it('returns them as they were given', () => {
    expect(checkMailSettings(valid)).toEqual({ ok: true, settings: valid });
    const chosen = { ...valid, mailboxes: ['INBOX', 'Junk E-mail', 'Données'] };
    expect(checkMailSettings(chosen)).toEqual({ ok: true, settings: chosen });
  });

  it('accepts what it returned, also after it was stored as JSON', () => {
    const first = checkMailSettings({ ...valid, username: ' zoe ', mailboxes: [' inbox '] });
    if (!first.ok) throw new Error('refused');
    const stored: unknown = JSON.parse(JSON.stringify(first.settings));
    expect(checkMailSettings(stored)).toEqual(first);
  });

  it('can be stored as the settings of a mail connection', () => {
    const stored: Readonly<Record<string, unknown>> = valid;
    expect(refused(stored)).toEqual([]);
  });

  it('removes spaces around what was typed, and writes server names in small letters', () => {
    const check = checkMailSettings({
      ...withField('reading.host', ' IMAP.Example.org '),
      username: ' Zoe@example.org ',
    });
    expect(check).toEqual({
      ok: true,
      settings: { ...valid, username: 'Zoe@example.org' },
    });
  });
});

describe('[mail-presets] the encryption of the connection', () => {
  it.each([
    '',
    'none',
    'plain',
    'tls',
    'SSL',
    'STARTTLS',
    ' ssl',
    'ssl\n',
    ['ssl'],
    null,
    undefined,
  ])('refuses %j for sending and for reading', (security) => {
    for (const server of SERVERS) {
      const input = withServer(server, { security });
      expect(refused(input)).toEqual([`${server}.security`]);
      expect(messages(input)).toMatch(/SSL\/TLS/);
    }
  });

  it('accepts STARTTLS for sending through any server', () => {
    expect(refused(withServer('sending', { host: '192.0.2.1' }))).toEqual([]);
  });

  it.each([
    'localhost',
    'LocalHost',
    ' localhost ',
    '127.0.0.1',
    '127.0.0.0',
    '127.255.255.254',
    '::1',
    '[::1]',
    '0:0:0:0:0:0:0:1',
    '[0::0001]',
  ])('accepts STARTTLS for reading from %j, which is the same machine', (host) => {
    expect(refused(starttlsFrom(host))).toEqual([]);
  });

  it.each([
    'imap.example.org',
    'localhost.example.org',
    'localhost.localdomain',
    'mail.localhost',
    'localhost6',
    'ip6-localhost',
    '127.0.0.1.example.org',
    '0.0.0.0',
    '10.0.0.1',
    '126.255.255.255',
    '128.0.0.1',
    '192.168.1.10',
    'host.docker.internal',
    '::',
    '1::',
    '::2',
    '::1:1',
    '::1:0',
    '::ffff:7f00:1',
    'fe80::1',
  ])('refuses STARTTLS for reading from %j, and says what to choose', (host) => {
    const input = starttlsFrom(host);
    expect(refused(input)).toEqual(['reading.security']);
    expect(messages(input)).toMatch(/^Security for reading mail: .*same machine.*SSL\/TLS/);
    expect(refused(withServer('reading', { host }))).toEqual([]);
  });

  it('has no unencrypted mode in its type', () => {
    // @ts-expect-error The connection is always encrypted.
    const server: MailServer = { host: 'imap.example.org', port: 143, security: 'none' };
    expect(refused({ ...valid, reading: server })).toEqual(['reading.security']);
  });
});

describe('[mail-presets] the name of the server', () => {
  it.each([
    'a',
    'mail-1.example.org',
    'xn--bcher-kva.example',
    '1and1.example.org',
    '192.0.2.1',
    '2001:db8::25',
    '1:2:3:4:5:6:7:8',
    '1:2:3:4:5:6:7::',
    `${'a'.repeat(63)}.example.org`,
  ])('accepts %j', (host) => {
    for (const server of SERVERS) expect(refused(withServer(server, { host }))).toEqual([]);
  });

  it('keeps an IPv6 address without its brackets', () => {
    const check = checkMailSettings(withField('reading.host', '[2001:DB8::25]'));
    expect(check.ok && check.settings.reading.host).toBe('2001:db8::25');
  });

  it.each([
    '',
    '   ',
    'imap.example.org:993',
    'imaps://imap.example.org',
    'imap.example.org/',
    'zoe@imap.example.org',
    'zoe:synthetic@imap.example.org',
    'imap example.org',
    'imap_1.example.org',
    'imap..example.org',
    '.example.org',
    'localhost.',
    '-imap.example.org',
    'imap-.example.org',
    'bücher.example',
    `${'a'.repeat(64)}.example.org`,
    `${'a.'.repeat(127)}aa`,
    '[imap.example.org]',
    '[127.0.0.1]',
    '[::1',
    '::1]',
    '[::1]:143',
    '[::1%lo]',
    ':',
    ':::',
    '1::2::3',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7:8::',
    ':1::',
    '12345::1',
    '::g',
    '::ffff:127.0.0.1',
    null,
    undefined,
    993,
    ['localhost'],
  ])('refuses %j', (host) => {
    for (const server of SERVERS) {
      expect(refused(withServer(server, { host }))).toEqual([`${server}.host`]);
    }
  });

  // The system reads each of these as an address, most of them as 127.0.0.1. Other programs read
  // some of them as another one, so what the app checks might not be where the password goes.
  it.each([
    '127.1',
    '127.0.1',
    '2130706433',
    '0',
    '0x7f000001',
    '0X7F000001',
    '0x7f.1',
    '127.0.0.0x1',
    '0177.0.0.1',
    '127.0.0.01',
    '127.000.000.001',
    '127.0.0.256',
    '127.0.0.1.1',
    '\uff11\uff12\uff17.0.0.1',
    'localho\u017ft',
    // The Kelvin sign, which becomes an ordinary k in small letters.
    '\u212aelvin.example.org',
  ])('refuses the odd spelling %j, also when it would be the same machine', (host) => {
    expect(refused(starttlsFrom(host))).toEqual(['reading.host']);
    expect(refused(withServer('sending', { host }))).toEqual(['sending.host']);
  });
});

describe('[mail-presets] the port, the user name and the mailboxes to read', () => {
  it.each([1, 25, 1143, 65_535])('accepts the port %j', (port) => {
    for (const server of SERVERS) expect(refused(withServer(server, { port }))).toEqual([]);
  });

  it.each([0, -1, 65_536, 9.5, NaN, Infinity, '993', '', null, undefined])(
    'refuses the port %j',
    (port) => {
      for (const server of SERVERS) {
        expect(refused(withServer(server, { port }))).toEqual([`${server}.port`]);
      }
    },
  );

  it.each(['', ' ', null, undefined, 7])('refuses the user name %j', (username) => {
    expect(refused({ ...valid, username })).toEqual(['username']);
  });

  it.each(['zoe', 'EXAMPLE\\zoe', 'zoe+removal@example.org', 'zoe%example.org'])(
    'accepts the user name %j',
    (username) => {
      expect(refused({ ...valid, username })).toEqual([]);
    },
  );

  it.each([
    'zo\u00e9@example.org',
    'zoe\u200b@example.org',
    '\u200bzoe@example.org',
    'zoe@example.org\u2060',
    'zoe\u00a0smith',
    'zoe smith',
    'zoe @example.org',
    '\uff5aoe',
  ])('refuses the user name %j, and says that something may have been pasted along', (username) => {
    const input = { ...valid, username };
    expect(refused(input)).toEqual(['username']);
    expect(messages(input)).toMatch(/^User name: .*space or a hidden character.*pasted/);
    expect(messages(input)).not.toContain('zoe');
  });

  it('refuses an empty list of mailboxes, which would read nothing', () => {
    const input = { ...valid, mailboxes: [] };
    expect(refused(input)).toEqual(['mailboxes']);
    expect(messages(input)).toMatch(/^Mailboxes to read: Name at least one/);
  });

  it('leaves the choice of mailboxes to the mail server when there is no list', () => {
    const check = checkMailSettings({ ...valid, mailboxes: undefined });
    expect(check.ok && 'mailboxes' in check.settings).toBe(false);
  });

  it('refuses a list without the inbox, where most replies arrive', () => {
    const input = { ...valid, mailboxes: ['Junk'] };
    expect(refused(input)).toEqual(['mailboxes']);
    expect(messages(input)).toMatch(/INBOX/);
  });

  it('accepts the inbox in any letter case, and names each mailbox once', () => {
    const check = checkMailSettings({ ...valid, mailboxes: ['Inbox', 'Junk', 'INBOX', 'Junk '] });
    expect(check.ok && check.settings.mailboxes).toEqual(['INBOX', 'Junk']);
  });

  it.each([
    [['INBOX', '']],
    [['INBOX', ' ']],
    [['INBOX', 'Letters, 2026']],
    [['INBOX', 7]],
    ['INBOX'],
    [null],
  ])('refuses %j', (mailboxes) => {
    expect(refused({ ...valid, mailboxes })).toEqual(['mailboxes']);
  });
});

describe('[mail-presets] control characters are refused in every text', () => {
  it.each(['\0', '\n', '\r\n', '\t', '\x1b', '\x7f', '\x85', '\u2028', '\u2029', '\ud800'])(
    'refuses %j, wherever it is',
    (character) => {
      for (const field of TEXT_FIELDS) {
        for (const text of [`a${character}b`, `${character}a`, `a${character}`]) {
          expect(refused(withField(field, text))).toEqual([field]);
        }
      }
      for (const name of [`a${character}b`, `Junk${character}`, `${character}INBOX`]) {
        expect(refused({ ...valid, mailboxes: ['INBOX', name] })).toEqual(['mailboxes']);
      }
    },
  );
});

describe('[mail-presets] nothing else can be in the settings', () => {
  it.each([null, undefined, 'text', 7, [], [valid]])('refuses %j instead of settings', (input) => {
    expect(refused(input)).toEqual(['settings']);
  });

  it.each([null, undefined, 'text', []])('refuses %j instead of a server', (server) => {
    expect(refused({ ...valid, sending: server })).toEqual(['sending']);
    expect(refused({ ...valid, reading: server })).toEqual(['reading']);
  });

  it('refuses a password, or any other name that is not known', () => {
    expect(refused({ ...valid, password: 'synthetic-password' })).toEqual(['settings']);
    expect(refused(JSON.parse('{"__proto__":{"password":"synthetic-password"}}'))).toContain(
      'settings',
    );
    for (const server of SERVERS) {
      const input = withServer(server, { password: 'synthetic-password' });
      expect(refused(input)).toEqual([server]);
    }
  });

  it('has no place for a password in its type', () => {
    // @ts-expect-error A password is stored apart from the settings, and encrypted.
    const settings: MailSettings = { ...valid, password: 'synthetic-password' };
    // @ts-expect-error Nor can a server have one.
    const server: MailServer = { ...valid.reading, password: 'synthetic-password' };
    expect([settings, server]).toHaveLength(2);
  });
});

describe('[mail-presets] a refusal', () => {
  it('names every field that is wrong, in plain words', () => {
    const check = checkMailSettings({ sending: {}, reading: {}, mailboxes: [] });
    expect(check).toEqual({
      ok: false,
      problems: [
        { field: 'username', message: expect.stringMatching(/^User name: /) as string },
        {
          field: 'sending.host',
          message: expect.stringMatching(/^Server for sending mail: /) as string,
        },
        {
          field: 'sending.port',
          message: expect.stringMatching(/^Port for sending mail: /) as string,
        },
        {
          field: 'sending.security',
          message: expect.stringMatching(/^Security for sending mail: /) as string,
        },
        {
          field: 'reading.host',
          message: expect.stringMatching(/^Server for reading mail: /) as string,
        },
        {
          field: 'reading.port',
          message: expect.stringMatching(/^Port for reading mail: /) as string,
        },
        {
          field: 'reading.security',
          message: expect.stringMatching(/^Security for reading mail: /) as string,
        },
        { field: 'mailboxes', message: expect.stringMatching(/^Mailboxes to read: /) as string },
      ],
    });
  });

  it('never repeats a value or an unknown name, which could be a password in the wrong field', () => {
    const secret = 'synthetic\npassword';
    const inputs: unknown[] = [
      secret,
      [secret],
      { ...valid, [secret]: 'x' },
      { ...valid, sending: secret },
      withServer('reading', { [secret]: 'x' }),
      { ...valid, mailboxes: secret },
      { ...valid, mailboxes: [secret] },
      ...[
        ...TEXT_FIELDS,
        'sending.port',
        'reading.port',
        'sending.security',
        'reading.security',
      ].map((field) => withField(field as MailSettingsField, secret)),
      starttlsFrom('synthetic.password'),
    ];
    for (const input of inputs) {
      expect(refused(input)).not.toEqual([]);
      expect(JSON.stringify(checkMailSettings(input))).not.toMatch(/synthetic|password/);
    }
  });
});
