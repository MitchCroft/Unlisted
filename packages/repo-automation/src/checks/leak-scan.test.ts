import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { allowedAddresses } from './leak-scan-allowed.js';
import { scanRepository, scanText } from './leak-scan.js';

const repoRoot = fileURLToPath(new URL('../../../../', import.meta.url));

// The scan reads this file too, so every bad sample is put together from parts. No top-level domain
// is called `zz`, so these addresses cannot exist.
const outsideAddress = ['someone', 'mail.zz'].join('@');
const realShapedNumber = ['+61', '3', '9123', '4567'].join(' ');
const letters = (length: number): string => 'aB3dE6gH9k'.repeat(10).slice(0, length);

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
    ['a short number in a field that says so', `phone: '${['9123', '4567'].join(' ')}'`],
  ])('finds %s', (_what, text) => {
    expect(rulesIn(`Call ${text} today`)).toEqual(['phone-number']);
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

  it('accepts an allowed domain only in its own file, and reports an entry that matches nothing', () => {
    write('a.md', outsideAddress);
    write('b.md', outsideAddress);
    const used = { file: 'a.md', domain: 'mail.zz', reason: 'made up' };
    const unused = { file: 'a.md', domain: 'gone.zz', reason: 'made up' };
    expect(scan([used, unused])).toEqual({
      findings: [{ file: 'b.md', line: 1, rule: 'email-address' }],
      unusedAllowed: [unused],
    });
  });

  it('gives a reason for everything it allows', () => {
    expect(allowedAddresses.filter(({ reason }) => reason.trim() === '')).toEqual([]);
  });

  // On GitHub the checkout holds only committed files, so nothing there is private to a machine.
  it('finds nothing in this repository', () => {
    const result = scanRepository(repoRoot, {
      allowed: allowedAddresses,
      onlyCommittedFiles: process.env['GITHUB_ACTIONS'] === 'true',
    });
    expect(result).toEqual({ findings: [], unusedAllowed: [] });
  });
});
