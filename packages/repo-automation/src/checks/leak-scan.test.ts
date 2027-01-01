import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowedValues } from './leak-scan-allowed.js';
import { scanRepository, scanText, type AllowedValue, type LeakRule } from './leak-scan.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

// The scan reads this file too, so every bad sample is put together from parts. No top-level domain
// is called `zz`, so these addresses cannot exist.
const outsideAddress = ['someone', 'mail.zz'].join('@');
const realShapedNumber = ['+61', '3', '9123', '4567'].join(' ');
const letters = (length: number): string => 'aB3dE6gH9k'.repeat(10).slice(0, length);
const hex = (length: number): string => '3fa94c07be'.repeat(10).slice(0, length);

const rulesIn = (text: string, file = 'src/sample.ts'): string[] =>
  scanText(file, text).findings.map((finding) => finding.rule);

const corpus = 'fixtures/reply-corpus/corpus.json';

describe('[leak-scan] every file', () => {
  it.each([
    ['an address', `Write to ${outsideAddress}.`],
    ['an address in capitals', outsideAddress.toUpperCase()],
    ['an address with other letters', ['jörg', 'bröker.zz'].join('@')],
    ['an address in a link', ['https://example.org/?to=someone', 'mail.zz'].join('%40')],
    ['an address after an escaped line break', `"Hello\\n${outsideAddress}"`],
    ['an address with an escaped sign', `"${outsideAddress.replace('@', '\\u0040')}"`],
    ['a domain that only ends like ours', ['someone', 'notexample.org'].join('@')],
    ['a domain that only starts like ours', ['someone', 'example.org.zz'].join('@')],
  ])('finds %s', (_what, text) => {
    expect(rulesIn(text)).toEqual(['email-address']);
  });

  it.each([
    ['an international number', realShapedNumber],
    ['an international number in one piece', realShapedNumber.replaceAll(' ', '')],
    ['an Australian landline', ['(03)', '9123', '4567'].join(' ')],
    ['an Australian mobile', ['0412', '345', '678'].join(' ')],
    ['a mobile in one piece', ['0412', '345678'].join('')],
    ['a British number', ['0161', '496', '1234'].join(' ')],
    ['a number with non-breaking spaces', ['0412', '345', '678'].join('\u00a0')],
    ['an American number', ['212', '867', '5309'].join('-')],
    ['an American number in brackets', ['(212)', '867-5309'].join(' ')],
    ['a mobile split by pairs', ['06', '12', '34', '56', '78'].join(' ')],
    ['a number after a date', `2026-01-02 ${['0412', '345', '678'].join(' ')}`],
    ['a number with parts like a date', ['+61', '4', '12', '1999', '12'].join('-')],
    ['a repeating mobile', ['0400', '400', '400'].join(' ')],
    ['a round British number', ['020', '7930', '8000'].join(' ')],
    ['a round Australian landline', ['08', '9200', '9600'].join(' ')],
    ['a repeating French number', Array.from({ length: 5 }, () => '04').join(' ')],
    ['a repeating American number', ['800', '800', '8000'].join(' ')],
    ['a round American number in brackets', ['(250)', '500-1000'].join(' ')],
    ['a short number in a field that says so', `phone: '${['9123', '4567'].join(' ')}'`],
  ])('finds %s', (_what, text) => {
    expect(rulesIn(`Call ${text} today`)).toEqual(['phone-number']);
  });

  it.each([
    'phone_number',
    'phoneNumber',
    'workPhone',
    'mobile_no',
    'fax',
    'home_tel',
    '"telephone"',
  ])('finds a short number in the field %s', (field) => {
    expect(rulesIn(`${field}: '${['9123', '4567'].join(' ')}'`)).toEqual(['phone-number']);
  });

  it.each([
    ['0400', '400', '400'],
    ['250', '500', '1000'],
    ['0123', '456', '789'],
    ['01', '02', '03', '04', '05'],
  ])('finds any number in a field that says so, even %s %s %s', (...groups) => {
    for (const field of ['phone', 'mobileNumber', 'work_fax']) {
      expect(rulesIn(`${field}: '${groups.join(' ')}'`)).toEqual(['phone-number']);
      expect(rulesIn(`${field}: '${groups.join('')}'`)).toEqual(['phone-number']);
    }
  });

  it.each([
    ['a private key', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')],
    ['an RSA private key', ['-----BEGIN RSA', 'PRIVATE KEY-----'].join(' ')],
    ['an OpenSSH private key', ['-----BEGIN OPENSSH', 'PRIVATE KEY-----'].join(' ')],
    ['a PGP private key', ['-----BEGIN PGP', 'PRIVATE KEY BLOCK-----'].join(' ')],
  ])('finds %s', (_what, text) => {
    expect(rulesIn(text)).toEqual(['private-key']);
  });

  it.each([
    ['GitHub', `ghp_${letters(36)}`],
    ['GitHub, for an app', `ghs_${letters(36)}`],
    ['GitHub, fine-grained', `github_pat_${letters(82)}`],
    ['AWS', `AKIA${letters(16).toUpperCase()}`],
    ['AWS, temporary', `ASIA${letters(16).toUpperCase()}`],
    ['Slack', `xoxb-${letters(24)}`],
    ['a Slack webhook', `https://hooks.slack.com/services/T${letters(8)}/B${letters(8)}/x`],
    ['Google', `AIza${letters(35)}`],
    ['Google, for an app', `GOCSPX-${letters(28)}`],
    ['Anthropic', `sk-ant-${letters(40)}`],
    ['SendGrid', `SG.${letters(22)}.${letters(43)}`],
    ['Mailgun', `key-${hex(32)}`],
    ['Mailgun, newer', `${hex(32)}-${hex(8)}-${hex(8)}`],
    ['Mailchimp', `${hex(32)}-us21`],
    ['Brevo', `xkeysib-${hex(64)}-${letters(16)}`],
    ['Brevo, for SMTP', `xsmtpsib-${hex(64)}-${letters(16)}`],
    ['Resend', `re_${letters(8)}_${letters(24)}`],
    ['MailerSend', `mlsn.${hex(64)}`],
    ['npm', `npm_${letters(36)}`],
    ['ntfy', `tk_${letters(29).toLowerCase()}`],
  ])('finds an access token of %s', (_what, token) => {
    expect(rulesIn(`const token = '${token}';`)).toEqual(['access-token']);
  });

  it.each([
    'a@example.org b@mail.example.com c@a.b.example.net D@EXAMPLE.ORG',
    'a@broker.example b@broker.test c@broker.invalid',
    'to=someone%40example.org',
    '"Hello\\nsomeone@example.org\\nBye"',
    'postgres://postgres@127.0.0.1:5432/postgres and postgres://user:made-up@db/app',
    "import { a } from '@unlisted/core'; // npx tsx@4.19.0, actions/checkout@v7, logo@2x.png",
    'image: postgres:19.0@sha256:a3b48114862b375a73475637947e96ac529f8833eb805f85e9b3c7257e5f03e8',
    'git clone git@github.com:MitchCroft/Unlisted.git',
  ])('accepts addresses that cannot be personal: %s', (text) => {
    expect(rulesIn(text)).toEqual([]);
  });

  it.each([
    '+61 2 5550 1234, (03) 7010 9999, 0491 570 156',
    '+44 1632 960123, 07700 900123, 020 7946 0123',
    '+1 212 555 0123, (212) 555-0199, 212-555-0100',
  ])('accepts numbers reserved for fiction: %s', (text) => {
    expect(rulesIn(text)).toEqual([]);
  });

  it.each([
    'on 2026-12-29 at 09:30:00.123+10:00, epoch 1798507702440',
    'const id = "3f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b"; // or 00000000-0000-4000-8000-000000000000',
    'Mont. Code 30-14-2808, Va. Code 59.1-575, Lei 7593/2025, 0.0123456789',
    'fetch https://example.org/articles/0412345678-how-to',
    'const phone = profile.phone; const phoneDigits = 12;',
    "const digits = '0123456789'; const back = '9876543210';",
    '01/02/2026 10:30, 01-02-2026 10:30:15, 2026-01-02 03:04:05, 29.12.2026 07:15',
    '01 02 03 04 05, 10 20 30 40 50 and 0 1 0 1 1 0 0 1 0 1',
    '00 61 73 01 23 45 67 89 01 00 00',
    'sizes 256 512 1024, 480 720 1080 and 300 600 1200',
    'port 5432, 1_000_000, 10000000 bytes, #0412345678ab',
  ])('leaves ordinary numbers alone: %s', (text) => {
    expect(rulesIn(text)).toEqual([]);
  });

  it('leaves the public half of a key pair and the names of token kinds alone', () => {
    expect(rulesIn('-----BEGIN CERTIFICATE----- ghp_ AKIA xoxb-')).toEqual([]);
    expect(rulesIn('-----BEGIN PUBLIC KEY-----')).toEqual([]);
  });

  it('names the file, the line and the rule, and never the value', () => {
    const { findings } = scanText('docs/a.md', `one\r\ntwo ${outsideAddress}\n${realShapedNumber}`);
    expect(findings).toEqual([
      { file: 'docs/a.md', line: 2, rule: 'email-address' },
      { file: 'docs/a.md', line: 3, rule: 'phone-number' },
    ]);
  });
});

describe('[leak-scan] recorded replies and letters', () => {
  it.each([
    ['a link to an IP address', 'See http://192.0.2.7/x', 'host-without-domain'],
    ['a link to a host without a dot', 'See http://intranet/x', 'host-without-domain'],
    ['an address at a host without a dot', 'x@localhost', 'host-without-domain'],
    ['an address at an IP address', 'x@192.0.2.7', 'host-without-domain'],
    ['an address at an IP address in brackets', 'x@[192.0.2.7]', 'host-without-domain'],
    ['a link outside the reserved domains', 'See https://broker.zz/optout', 'outside-link'],
    ['a token in a link', `https://example.org/r?t=${letters(20)}`, 'link-token'],
    ['a token in the path of a link', `https://example.org/c/${letters(20)}/`, 'link-token'],
    ['a named token in a link', 'https://example.org/r?token=abc', 'link-token'],
    ['eight digits', 'Call 91234567.', 'phone-number'],
    ['eight digits split by a dash', 'Call 9123 - 4567.', 'phone-number'],
    ['eight digits split by a slash', 'Call 9123/4567.', 'phone-number'],
    ['eight digits split by a non-breaking space', 'Call 9123\u00a04567.', 'phone-number'],
    ['the same, escaped', 'Call 9123\\u00a04567.', 'phone-number'],
    ['eight digits after an escaped line break', 'Call\\n9123 4567.', 'phone-number'],
    ['eight digits written like a date', 'Call 91.23.4567.', 'phone-number'],
  ])('finds %s', (_what, text, rule) => {
    expect(rulesIn(text, corpus)).toEqual([rule]);
    expect(rulesIn(text)).toEqual([]);
  });

  it.each(['0123456789', '01 02 03 04 05', '256 512 1024'])(
    'finds a run of digits that is ordinary elsewhere: %s',
    (text) => {
      expect(rulesIn(text, corpus)).toEqual(['phone-number']);
    },
  );

  // Trying every start of a long part took minutes. Now the test's own time limit is plenty.
  it('reads a very long link quickly', () => {
    expect(rulesIn(`https://example.org/${'a'.repeat(400_000)}`, corpus)).toEqual([]);
  });

  it.each([
    'Deleted on 12.12.2026, 10/12/2026, 29-12-2026 and 2026-12-29.',
    'Write to privacy@broker1.example.org or see https://www.example.org/optout-form.',
    'See https://example.org. If not, see https://example.org/unsubscribe.',
    'Ticket 48213 is closed. Error 550 5.1.1, reference [req-b7fd9dfd], req-12345678.',
  ])('leaves alone: %s', (text) => {
    expect(rulesIn(text, corpus)).toEqual([]);
  });
});

describe('[leak-scan] recorded upstream states', () => {
  const file = 'fixtures/upstream-states/v1/state.json';
  const published = ['privacy', 'company.zz'].join('@');
  const state = (parts: object): string =>
    JSON.stringify(
      {
        profile: { email: 'a@example.org' },
        brokers: {
          'ca-1': { email: published, website: 'https://company.zz', id: '91234567' },
        },
        requests: {},
        ...parts,
      },
      null,
      1,
    );

  it('accepts the published address of a company in its own list, wherever it is repeated', () => {
    const text = state({
      requests: {
        r: {
          bounced_to: published,
          sent_at: 1798496781,
          notice_due: 1799111641,
          id: `<1.2@example.org>`,
        },
      },
    });
    expect(scanText(file, text).findings).toEqual([]);
  });

  it.each([
    ['the profile', { profile: { email: outsideAddress } }],
    ['a request', { requests: { r: { body: `I am\n${outsideAddress}` } } }],
    ['a list of companies that is empty', { brokers: {}, mail: [{ to: published }] }],
  ])('finds any other address in %s', (_where, parts) => {
    expect(rulesIn(state(parts), file)).toEqual(['email-address']);
  });

  it('finds a phone number in a letter', () => {
    expect(rulesIn(state({ mail: [{ body: 'Call\n9123 4567' }] }), file)).toEqual(['phone-number']);
  });

  it('accepts a company address only in the state that lists it', () => {
    expect(rulesIn(published, 'fixtures/upstream-states/README.md')).toEqual(['email-address']);
  });

  it('still reads a state that is not valid JSON', () => {
    expect(rulesIn(`{ "profile": "${outsideAddress}"`, file)).toEqual(['email-address']);
  });
});

describe('[leak-scan] the repository', () => {
  let root: string;
  const write = (path: string, text: string | Uint8Array): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'unlisted-leaks-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true });
  });

  const scan = (
    allowed: Parameters<typeof scanRepository>[1]['allowed'] = [],
    onlyCommittedFiles = false,
  ): ReturnType<typeof scanRepository> => scanRepository(root, { allowed, onlyCommittedFiles });

  it('reads every folder except the ones that hold installed, built or other branches files', () => {
    for (const path of [
      'a.md',
      '.github/b.yml',
      'node_modules/x/c.js',
      'packages/a/dist/c.js',
      '.git/config',
      '.claude/worktrees/x/a.md',
      '.worktrees/x/a.md',
      '.claude/d.md',
    ]) {
      write(path, outsideAddress);
    }
    write('image.png', Buffer.from(`\0${outsideAddress}`));
    expect(scan().findings.map((finding) => finding.file)).toEqual([
      '.claude/d.md',
      '.github/b.yml',
      'a.md',
    ]);
  });

  it('skips files that .gitignore keeps on one machine, unless they were committed', () => {
    const paths = ['.env', 'app.key', 'data/a.txt', 'secrets/a.txt'];
    for (const path of paths) write(path, outsideAddress);
    expect(scan().findings).toEqual([]);
    expect(scan([], true).findings.map((finding) => finding.file)).toEqual(paths);
  });

  it('skips what a computer adds to folders by itself, unless it was committed', () => {
    const paths = ['.DS_Store', 'docs/Thumbs.db'];
    for (const path of paths) write(path, 'a\0b');
    expect(scan().findings).toEqual([]);
    expect(scan([], true).findings).toEqual(
      paths.map((file) => ({ file, line: 1, rule: 'cannot-be-scanned' })),
    );
  });

  it.each([
    ['a database', 'app.db', Buffer.from('SQLite format 3\0')],
    ['a document', 'a.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0xe2, 0xe3])],
    ['wide text without its mark', 'a.txt', Buffer.from('hello', 'utf16le')],
  ])('says so when it cannot read %s', (_what, file, bytes) => {
    write(file, bytes);
    expect(scan().findings).toEqual([{ file, line: 1, rule: 'cannot-be-scanned' }]);
  });

  it.each(['utf16le', 'utf16be'])('reads text saved as %s', (encoding) => {
    const bytes = Buffer.from(`\ufeffone\n${outsideAddress}`, 'utf16le');
    write('a.txt', encoding === 'utf16be' ? bytes.swap16() : bytes);
    expect(scan().findings).toEqual([{ file: 'a.txt', line: 2, rule: 'email-address' }]);
  });

  it('allows one value of one kind in one file, and nothing else', () => {
    const other = ['other', 'mail.zz'].join('@');
    write('a.md', `${outsideAddress}\n${other}`);
    write('b.md', outsideAddress);
    const entry = { file: 'a.md', rule: 'email-address', reason: 'made up' } as const;
    expect(scan([{ ...entry, value: outsideAddress.toUpperCase() }])).toEqual({
      findings: [
        { file: 'a.md', line: 2, rule: 'email-address' },
        { file: 'b.md', line: 1, rule: 'email-address' },
      ],
      unusedAllowed: [],
    });
    expect(scan([{ ...entry, rule: 'phone-number', value: outsideAddress }]).findings).toHaveLength(
      3,
    );
  });

  it('reports an entry that matches nothing, without its value', () => {
    write('a.md', 'nothing');
    const entry = { file: 'a.md', rule: 'email-address', reason: 'made up' } as const;
    expect(scan([{ ...entry, value: outsideAddress }]).unusedAllowed).toEqual([entry]);
  });

  const token = `ghp_${letters(40)}`;
  const privateKey = (...body: string[]): string =>
    [['-----BEGIN', 'PRIVATE KEY-----'].join(' '), ...body, '-----END PRIVATE KEY-----'].join('\n');
  const key = privateKey('same', 'one');
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  it.each<[LeakRule, string, string, string]>([
    ['phone-number', 'a.md', `Call ${realShapedNumber}.`, realShapedNumber.replaceAll(' ', '')],
    ['access-token', 'a.md', token, token],
    ['private-key', 'a.md', `one: ${key}\nthree`, sha256(key)],
    ['link-token', corpus, 'https://example.org/r?token=abc', 'https://example.org/r?token=abc'],
    ['outside-link', corpus, 'https://broker.zz/a', 'https://broker.zz/a'],
    ['host-without-domain', corpus, 'http://intranet/x', 'http://intranet/x'],
    ['host-without-domain', corpus, 'x@localhost', 'x@localhost'],
    ['cannot-be-scanned', 'a.db', 'a\0b', sha256('a\0b')],
  ])('can allow one value of the kind %s', (rule, file, text, value) => {
    write(file, text);
    const entry = { file, rule, reason: 'made up' };
    expect(scan([{ ...entry, value }])).toEqual({ findings: [], unusedAllowed: [] });
    expect(scan([{ ...entry, value: `${value}0` }]).findings).toEqual([{ file, line: 1, rule }]);
  });

  // Unencrypted OpenSSH keys of one type all start with the same line.
  it('does not let one allowed private key cover another that starts the same', () => {
    const other = privateKey('same', 'other');
    write('a.md', `${key}\n${other}\n`);
    write('b.json', JSON.stringify([key, other]));
    const allow = (file: string, text: string): AllowedValue => ({
      file,
      rule: 'private-key',
      value: sha256(text),
      reason: 'made up',
    });
    expect(scan([allow('a.md', key), allow('b.json', key.replaceAll('\n', ' '))])).toEqual({
      findings: [
        { file: 'a.md', line: 5, rule: 'private-key' },
        { file: 'b.json', line: 1, rule: 'private-key' },
      ],
      unusedAllowed: [],
    });
  });

  it('cannot allow a private key without its own end', () => {
    const [header = ''] = key.split('\n');
    for (const text of [header, `${header}\nsame`, `${header}\n${key}`]) {
      write('a.md', text);
      const values = [header, text, '', `${header}\nsame`].flatMap((one) => [one, sha256(one)]);
      const allowed = values.map((value) => ({
        file: 'a.md',
        rule: 'private-key' as const,
        value,
        reason: 'made up',
      }));
      expect(scan(allowed).findings).toContainEqual({ file: 'a.md', line: 1, rule: 'private-key' });
    }
  });

  it('gives a reason for everything it allows', () => {
    expect(allowedValues.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });

  // On GitHub the checkout holds only committed files, so nothing there is private to a machine.
  // It reads every file, so it takes longer as the repository grows: more than 5 seconds on GitHub.
  it('finds nothing in this repository', { timeout: 60_000 }, () => {
    const result = scanRepository(repoRoot, {
      allowed: allowedValues,
      onlyCommittedFiles: process.env['GITHUB_ACTIONS'] === 'true',
    });
    expect(result, 'What to do: "Leak check" in docs/architecture/testing.md').toEqual({
      findings: [],
      unusedAllowed: [],
    });
  });
});
