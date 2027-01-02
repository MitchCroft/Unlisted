import { readFileSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { asPersonId, lettersThatWent } from '@unlisted/core';
import {
  FakeTimers,
  NEVER_STOPS,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { sandboxOnThisMachine } from '../sandbox/sandbox-for-tests.test-helper.js';
import { SubprocessReplyTextReader } from './subprocess-reply-text-reader.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// The program looks mail up by the ids that the pinned release writes down, and has the same rule for which
// request a mail names. When a test here fails for a new release, see docs/upstream/versioning.md.
const upstreamDirectory = liveUpstreamDirectory('the test of the reading of replies', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const ALPHA = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.org' };
const BETA = { name: 'Beta Synthetic', email: 'privacy@beta.example.net' };
const GAMMA = { name: 'Gamma Synthetic', email: 'privacy@gamma.example.org' };
const SCRIPT = readFileSync(new URL('./read_replies.py', import.meta.url), 'utf8');

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] the reading of replies and the pinned release (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('finds what upstream acted on, for the same request, and nothing of other mail', async ({
      onTestFinished,
    }) => {
      const zoe = await Person.create(upstream, onTestFinished, { brokers: [ALPHA, BETA, GAMMA] });
      const alpha = await zoe.sendLetter();
      const letters = await zoe.recordLetters();
      const beta = letters.find(({ to }) => to === BETA.email);
      const gamma = letters.find(({ to }) => to === GAMMA.email);
      if (beta === undefined || gamma === undefined) throw new Error('No letter to another broker');
      const headers = [
        'Authentication-Results: mx.example.org; dmarc=pass header.from=gamma.example.org',
      ];
      zoe.receive({
        from: GAMMA.email,
        subject: `Re: [${gamma.ref}]`,
        body: 'We received it. Your reference number is PRV-7K2M9QXA4.',
        messageId: '<number@gamma.example.org>',
        headers,
      });
      await zoe.checkInbox();
      const from = `Alpha <${ALPHA.email}>`;
      const done = 'We have deleted all personal information that we held about you.';
      const alphaMail = { from, body: `${done} Alpha.` };
      zoe.receive({
        ...alphaMail,
        messageId: '<thread@alpha.example.org>',
        headers: [`In-Reply-To: ${alpha.messageId}`],
      });
      // Somebody who is not the broker: upstream only lists it.
      zoe.receive({
        from: 'x@other.example.com',
        subject: alpha.ref,
        body: 'From somebody else.',
        messageId: '<stranger@other.example.com>',
      });
      zoe.receive({
        from,
        subject: 'Your receipt',
        body: 'marker: one pair of shoes',
        messageId: '<receipt@alpha.example.org>',
      });
      zoe.receive({
        from,
        subject: 'Your request',
        body: `${done} You wrote: [${alpha.ref}]`,
        messageId: '<quote@alpha.example.org>',
      });
      zoe.receive({
        from: GAMMA.email,
        subject: 'Your request, reference number PRV-7K2M9QXA4',
        body: `marker ${done}`,
        messageId: '<by-number@gamma.example.org>',
        headers,
      });
      zoe.imap.deliver('[Gmail]/Spam', {
        raw: `From: ${BETA.email}\nSubject: Re: [${beta.ref}]\nDate: Thu, 31 Dec 2026 10:00:00 +0000\n\n${done} Beta.\n`,
        receivedAt: new Date(),
      });
      const before = zoe.imap.contents;
      const { replies } = await zoe.checkInbox();

      const logger = new RecordingLogger();
      const gateway = new SubprocessUpstreamGateway({
        folders: { open: () => Promise.resolve(zoe.home) },
        client: new UpstreamMcpClient({ command: upstream.mcp, logger }),
        commands: NO_COMMANDS,
        inherited: { PATH: '/usr/bin:/bin' },
        runs: new RecordingRuns(),
        logger,
        mailCertificates: zoe.certificates,
        mailServers: mailServersOnLoopback(),
        mailCheck: upstream.mailCheck(zoe.certificates),
        people: peopleWhoAgreed(person),
        timers: new FakeTimers(),
      });
      const record = await gateway.readRecord(person);
      const reader = new SubprocessReplyTextReader({
        upstream: {
          python: (await sandboxOnThisMachine())?.python ?? '',
          packageFolder: upstreamDirectory ?? '',
          ownPorts: [],
          acceptWeaker: false,
          strict: true,
        },
        inherited: {},
        certificates: zoe.certificates,
        mailServers: mailServersOnLoopback(),
        temporaryFolder: tmpdir(),
        logger,
      });
      const question = { mailIds: record.mailRead, letters: lettersThatWent(record) };
      const { mails, stopped } = await reader.read(zoe.mailbox, question, NEVER_STOPS);
      expect(stopped).toBeUndefined();
      expect(zoe.imap.contents).toEqual(before);

      const found = Object.fromEntries(
        mails.map((mail) => [
          mail.mailId.replace(/^sha256:.*/, 'without an id'),
          mail.outcome === 'not-read'
            ? [mail.because, mail.ref]
            : [mail.ref, mail.content.text, ...(mail.outcome === 'read' ? [] : [mail.outcome])],
        ]),
      );
      expect(found).toEqual({
        '<thread@alpha.example.org>': [alpha.ref, `${done} Alpha.`],
        '<stranger@other.example.com>': [alpha.ref, 'From somebody else.'],
        '<receipt@alpha.example.org>': ['names-no-request', undefined],
        // Upstream acts on this one too. Its text is only for the owner of the person (#474).
        '<quote@alpha.example.org>': [
          alpha.ref,
          `${done} You wrote: [${alpha.ref}]`,
          'named-in-text',
        ],
        '<number@gamma.example.org>': [
          gamma.ref,
          'We received it. Your reference number is PRV-7K2M9QXA4.',
        ],
        // Upstream acts on this one too, by the number that the company gave.
        '<by-number@gamma.example.org>': ['names-no-request', undefined],
        'without an id': [beta.ref, `${done} Beta.`],
      });
      expect(JSON.stringify(mails)).not.toContain('marker');
      // Each answer that upstream acted on is of a request that is named here, or was by its number.
      const acted = replies.filter(({ kind }) => kind === 'done').map(({ ref }) => ref);
      expect(new Set(acted)).toEqual(new Set([alpha.ref, beta.ref, gamma.ref]));
    });

    it('shows the words that upstream goes by in a page with style sheets, scripts and comments, and no code', async () => {
      const said = 'We have deleted all personal information that we held about you.';
      const css =
        '.a > .b { color: red } @media (max-width: 9px) { .c::before { content: "<b>ID</b>" } } ';
      const pages = [
        // Longer than upstream reads of a mail. It had read nothing but the style sheet.
        `<html><head><style type="text/css">${css.repeat(3_000)}</style></head><body><p>${said}</p></body></html>`,
        `<div><STYLE>${css}</STYLE ><p>${said}</p><style>${css}</style></div>`,
        `<!--[if mso]><style>${css}</style><p>Please send us your ID.</p><![endif]--><p>${said}</p>`,
        `<!--[if !mso]><!--><p>${said}</p><!--<![endif]-->`,
        `<script type="application/ld+json">{"a": "<b>Please send us your ID.</b>"}</script><p>${said}</p>`,
        `<style><!-- ${css} --></style><p>${said}</p>`,
        `<!-- <style> --><p>${said}</p><!-- </style> -->`,
        `<p>${said}</p><style>${css}</style>`,
      ];
      const answer = await upstream.ask(`
import email, email.policy, json, types
from fuck_data_brokers import inbound, replies
reader = types.ModuleType('reader')
exec(compile(json.loads(${JSON.stringify(JSON.stringify(SCRIPT))}), 'read_replies', 'exec'), reader.__dict__)
found = []
for page in json.loads(${JSON.stringify(JSON.stringify(pages))}):
    raw = ('Subject: Re\\r\\nContent-Type: text/html; charset=utf-8\\r\\n\\r\\n' + page).encode()
    theirs = inbound.message_text(email.message_from_bytes(raw, policy=email.policy.default))
    ours = reader.text_of(reader.parsed(raw))[0]
    found.append([' '.join(theirs.removeprefix('Re').split()), ours, replies.classify(theirs)])
print(json.dumps(found))
`);
      expect(answer).toEqual(pages.map(() => [said, said, 'done']));
    });

    it('agrees on the id and the request of random broken mail', async ({ onTestFinished }) => {
      const zoe = await Person.create(upstream, onTestFinished, { brokers: [ALPHA, BETA] });
      await zoe.sendLetter();
      await zoe.recordLetters();
      const answer = await upstream.ask(
        `
import json, random, types
from fuck_data_brokers import inbound
reader = types.ModuleType('reader')
exec(compile(json.loads(${JSON.stringify(JSON.stringify(SCRIPT))}), 'read_replies', 'exec'), reader.__dict__)
state = json.loads(${JSON.stringify(JSON.stringify(zoe.rawState()))})
state['read'] = []
sent = {ref: each for ref, each in state['requests'].items() if each['sent_at']}
requests = reader.Requests([{'ref': ref, 'letters': each.get('sent_ids') or [], 'sent': each['sent_at']} for ref, each in sent.items()])
refs = list(sent)
letter = next(each['sent_ids'][0] for each in sent.values() if each.get('sent_ids'))
chance = random.Random(169)
odd = ['\\r\\n ', '\\r\\n', '"', '<', '>', '(', ')', '\\\\', ',', ';', ':', '@', '=?utf-8?q?', '?=', '=?x?b?AAA?=', '\\x00', '\\xe9', '\\xc3', '\\u20ac', '\\ud800', ' ', '\\t', 'a' * 90, '=?utf-8?q?=E2=80=AE?=']

def is_passed_over(mail):
    # Upstream leaves out a mail with a line that this version of Python cannot read, and writes down no id.
    try:
        [mail[name] for name in ('From', 'Subject', 'Message-ID')]
    except Exception:
        return True
    return False

def broken(text):
    letters = list(text)
    for _ in range(chance.choice([0, 0, 0, 1, 1, 2, 5])):
        place = chance.randrange(len(letters) + 1)
        letters[place:place + chance.choice([0, 0, 1, 3])] = [chance.choice(odd)]
    return ''.join(letters)

def line(name, *values):
    return [chance.choice([name, name.upper()]) + ': ' + broken(chance.choice(values))] if chance.random() < 0.7 else []

mails = []
for number in range(400):
    a, b = chance.choice(refs), chance.choice(refs)
    lines = ['From: ' + broken('X <x@other.example.com>')]
    lines += line('Subject', 'Re: [' + a + ']', a.upper() + ' ' + b, 'req-00000000 ' + a, 'Hello', '=?utf-8?q?Re=3A_' + a + '?=', 'Hello')
    lines += line('Message-ID', '<%d@other.example.com>' % number, '%d' % number, '', ' <%d@x> y' % number, '<"a b%d"@x>' % number)
    lines += line('In-Reply-To', letter, letter.strip('<>'), '<x@y> ' + letter.upper(), '<x' + letter[1:])
    lines += line('References', '<x@y>\\r\\n ' + letter, letter + letter, 'nothing')
    lines += line('Date', 'Thu, 31 Dec 2026 10:00:00 +0000', 'yesterday')
    lines += line('Content-Type', 'text/plain; charset=utf-8', 'text/plain; charset=nonsense', 'text/html', 'multipart/mixed; boundary=b', 'message/rfc822', 'text/plain; charset=utf-16')
    lines += line('Content-Transfer-Encoding', 'base64', 'quoted-printable', '8bit', 'odd')
    chance.shuffle(lines)
    body = chance.choice(['Hello %d' % number, '--b\\r\\n\\r\\nHello\\r\\n--b--', '', 'SGVsbG8=', '=E9=20'])
    mails.append(('\\r\\n'.join(lines) + '\\r\\n\\r\\n' + broken(body)).encode('utf-8', 'replace'))

class Box:
    def __init__(self, mails): self.mails = mails
    def __enter__(self): return self
    def __exit__(self, *_): pass
    def login(self, *_): return 'OK', []
    def list(self, *_): return 'OK', []
    def select(self, *_, **__): return 'OK', []
    def search(self, *_): return 'OK', [b' '.join(b'%d' % (n + 1) for n in range(len(self.mails)))]
    def fetch(self, numbers, what):
        out = []
        for number in numbers.split(b','):
            raw = self.mails[int(number) - 1]
            if 'HEADER' in what:
                raw = raw.partition(b'\\r\\n\\r\\n')[0] + b'\\r\\n\\r\\n'
            out += [(number + b' (INTERNALDATE "31-Dec-2026 12:00:00 +0000" BODY[] {%d}' % len(raw), raw), b')']
        return 'OK', out

differ, named, without, passed_over = [], 0, 0, 0
for raw in mails:
    state['read'] = []
    try:
        inbound.inbox(state, 'x', lambda *_, **__: Box([raw]))
    except Exception as error:
        differ.append(['upstream', repr(error)])
        continue
    try:
        mail = reader.parsed(raw)
        told = reader.take_apart(raw, requests)
        is_named = told['is'] in ('read', 'too-large')
        ids = {reader.id_of(mail)} if reader.id_of(mail) else reader.hashes_of(mail, raw)
    except Exception as error:
        differ.append(['reader', repr(error), state['read'], raw.decode('latin-1')])
        continue
    if not state['read'] and is_passed_over(mail):
        passed_over += 1
        continue
    named += is_named
    without += any(each.startswith('sha256:') for each in state['read'])
    # This sender is no broker, so upstream reads the mail only when its subject or the letter that it answers names a request.
    if bool(state['read']) != is_named or not set(state['read']) <= ids:
        differ.append([told['is'], state['read'], list(ids), raw.decode('latin-1')])
print(json.dumps({'differ': differ[:5], 'count': len(differ), 'named': named, 'without': without, 'passed_over': passed_over}))
`,
        {
          FDB_IMAP_HOST: 'localhost',
          FDB_IMAP_PORT: '993',
          FDB_IMAP_USER: 'x',
          FDB_SMTP_PASS: 'x',
        },
      );
      expect(answer).toMatchObject({ differ: [], count: 0 });
      const { named, without, passed_over: passedOver } = answer as Record<string, number>;
      // Enough of each kind that the agreement says something.
      expect(named).toBeGreaterThan(100);
      expect(named).toBeLessThan(350);
      expect(without).toBeGreaterThan(20);
      expect(passedOver).toBeLessThan(20);
    });
  },
);
