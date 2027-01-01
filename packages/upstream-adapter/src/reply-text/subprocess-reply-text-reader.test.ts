import { readdirSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Secret } from '@unlisted/core';
import { createSelfSignedCertificate, NEVER_STOPS } from '@unlisted/testing';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { ANOTHER_NAME, reachableAtAnotherName } from '../mail-check/another-name.test-helper.js';
import {
  ARRIVED,
  Bench,
  LETTER,
  LETTERS,
  machine,
  mail,
  mailboxAt,
  OTHER_REF,
  PASSWORD,
  REF,
  ZOE,
} from './reader.test-helper.js';
import { honest, scriptedImapServer, type Script } from './scripted-imap-server.test-helper.js';

const RECEIPT = 'marker: your order of 12 December';
const THANKS = 'We have received your request.';

let bench: Bench;
beforeEach(() => {
  bench = new Bench(onTestFinished);
});

/** Whatever the server heard, without the login. */
const commandsOf = (heard: readonly string[]): string[] =>
  heard.filter((line) => !/^(?:LOGIN|CAPABILITY|LOGOUT)\b/.test(line));

describe.skipIf(!machine?.landlock)(
  '[mail-contract] the text of the replies that belong to a request',
  { timeout: 60_000 },
  () => {
    it('comes from the inbox and the junk folder, and nothing of other mail does', async () => {
      const server = await bench.server({
        inbox: [
          mail('<1@alpha.example.net>', THANKS),
          mail('<2@alpha.example.net>', RECEIPT, { subject: 'Your order' }),
          mail('<3@alpha.example.net>', 'marker: not asked for'),
        ],
        spam: [
          mail('<4@alpha.example.net>', 'We have deleted it.', {
            subject: 'Your request',
            headers: [`In-Reply-To: ${LETTER}`],
          }),
        ],
      });
      const before = server.contents;
      const ids = [4, 2, 1, 5].map((number) => `<${String(number)}@alpha.example.net>`);
      const answer = await bench.read(server, ids);
      const read = {
        withThisId: 1,
        outcome: 'read',
        ref: REF,
        receivedAt: ARRIVED,
        senderAddress: 'privacy@alpha.example.net',
      };
      const content = {
        sender: 'Alpha <privacy@alpha.example.net>',
        isCut: false,
        hasAttachments: false,
      };
      expect(answer).toEqual({
        foldersNotFound: [],
        mails: [
          {
            mailId: ids[0],
            ...read,
            // As upstream reads them: the folders in their order, and in each the mails by their number.
            place: [1, 101],
            content: { ...content, subject: 'Your request', text: 'We have deleted it.' },
          },
          {
            mailId: ids[1],
            withThisId: 1,
            outcome: 'not-read',
            because: 'names-no-request',
          },
          {
            mailId: ids[2],
            ...read,
            place: [0, 101],
            content: { ...content, subject: `Re: [${REF}]`, text: THANKS },
          },
          { mailId: ids[3], withThisId: 0, outcome: 'not-read', because: 'not-found' },
        ],
      });
      expect(JSON.stringify([answer, bench.logger.entries])).not.toContain('marker');

      // It only looks: the mailbox is as it was, and no command could have changed it.
      expect(server.contents).toEqual(before);
      for (const command of commandsOf(server.talk)) {
        expect(command).toMatch(
          /^(?:LIST |EXAMINE |UID SEARCH |UID FETCH \d+ \(UID .*BODY\.PEEK\[)/,
        );
      }
      expect(server.talk.filter((line) => line.startsWith('LOGIN'))).toHaveLength(1);
      expect(server.talk.at(-1)).toBe('LOGOUT');
    });

    it('is given only when the subject names a request, or the mail answers a letter', async () => {
      const named = (headers: readonly string[], subject = 'Hello', body = THANKS): number =>
        mails.push(mail(`<${String(mails.length)}@alpha.example.net>`, body, { subject, headers }));
      const mails: ReturnType<typeof mail>[] = [];
      named([], `AW: [${REF.toUpperCase()}] done`);
      named([], `=?utf-8?q?L=C3=B6schung_${REF}?=`);
      named([`References: <x@example.net>`, ` ${LETTER.toUpperCase()}`]);
      named(['In-Reply-To: <x@example.net>', 'References: <letter-0@example.org>']);
      // The subject counts first, as for upstream.
      named([`In-Reply-To: ${LETTER}`], `[${OTHER_REF}]`);
      named([], `[req-00000000] and [${OTHER_REF}]`);
      const given = mails.length;
      named([], 'Hello', `You wrote: [${REF}]`);
      named([], 'Undelivered', `Message-ID: ${LETTER}`);
      const textOnly = mails.length;
      expect(textOnly - given).toBe(2);
      named([], '[req-00000000]');
      named(['In-Reply-To: <letter-10@example.org>']);
      named(['In-Reply-To: <a-letter-1@example.org>']);
      named([], 'req-1a2b3c4');
      const found = await bench.readAll(mails);
      expect(
        found.map((each) => {
          if (each.outcome === 'read') return each.ref;
          const is = each.outcome === 'not-read' ? each.because : each.outcome;
          return [is, ...(each.ref ? [each.ref] : [])];
        }),
      ).toEqual([
        ...[REF, REF, REF, REF, OTHER_REF, OTHER_REF],
        // The second one names it in no way that a person knows.
        ...[
          ['named-in-text', REF],
          ['only-in-text', REF],
        ],
        ...Array.from({ length: mails.length - textOnly }, () => ['names-no-request']),
      ]);
    });

    it('is there, apart, where only the text that can be seen names one request', async () => {
      const text = `marker. You wrote: [${REF}]`;
      const html = 'Content-Type: text/html; charset=utf-8';
      const parts = (...each: readonly string[]): string =>
        [...each.map((part) => `--b\n${part}`), '--b--'].join('\n');
      const mixed = 'Content-Type: multipart/mixed; boundary=b';
      const other = 'Content-Type: multipart/alternative; boundary=b';
      const plain = 'Content-Type: text/plain\n\n';
      const odd = { subject: 'Your request' };
      const cases: readonly (readonly [string, Parameters<typeof mail>[2]])[] = [
        // Given.
        [text, {}],
        [text.toUpperCase(), {}],
        [`<p>marker <b>${REF}</b></p>`, { headers: [html] }],
        [`marker ${REF} and again ${REF}`, {}],
        // It names another one as well, also one that is not known here, or where nobody sees it.
        [`${text} [${OTHER_REF}]`, {}],
        [`${text} [req-00000000]`, {}],
        [text, { subject: '=?utf-8?q?About_req-0000=300000?=' }],
        [`<p>${text}</p><p hidden>${OTHER_REF}</p>`, { headers: [html] }],
        [parts(`${plain}${text}`, `${plain}${OTHER_REF}`), { headers: [mixed] }],
        // The same, where only the page shows it in one piece.
        [`<p>${text}</p><p>${OTHER_REF.replace('-', '&#45;')}</p>`, { headers: [html] }],
        [`<p>${text}</p><p>req-<b>0000</b>0000</p>`, { headers: [html] }],
        [`<p>${text}</p><p>req-\u200b00000000</p>`, { headers: [html] }],
        [`<p>${text}</p><p hidden>req-<b>0000</b>&#48;000</p>`, { headers: [html] }],
        [parts(`${plain}${text}`, `${html}\n\n<p>req&#45;00000000</p>`), { headers: [other] }],
        // Nobody sees it.
        [`<p>marker</p><p style="display:none">${REF}</p>`, { headers: [html] }],
        [parts(`${plain}marker`, `${plain}${REF}`), { headers: [mixed] }],
        ['marker', { headers: [`X-About: ${REF}`] }],
        // It is not whole, or the name comes after what is kept of it.
        [`${text}\n${'a\n'.repeat(1_100_000)}`, {}],
        [`marker${'a\n'.repeat(50_001)}${REF}`, {}],
        // A report that a letter did not arrive.
        [text, { from: 'Mail <MAILER-DAEMON@alpha.example.net>' }],
        [text, { from: 'postmaster@alpha.example.net' }],
        [text, { headers: ['X-Failed-Recipients: privacy@alpha.example.net'] }],
        [
          parts(`${plain}${text}`, 'Content-Type: message/delivery-status\n\nAction: failed\n'),
          { headers: ['Content-Type: multipart/report; boundary=b'] },
        ],
        [
          parts(`${plain}${text}`, `Content-Type: message/rfc822\n\nSubject: x\n\n${REF}`),
          { headers: [mixed] },
        ],
        [
          parts(`${plain}${text}`, `Content-Type: text/rfc822-headers\n\nSubject: ${REF}`),
          { headers: [mixed] },
        ],
      ];
      const found = await bench.readAll(
        cases.map(([body, more], at) =>
          mail(`<${String(at)}@alpha.example.net>`, body, { ...odd, ...more }),
        ),
      );
      const given = found.map(({ outcome }) => outcome === 'named-in-text');
      expect(given).toEqual(cases.map((_, at) => at < 4));
      expect(found[0]).toMatchObject({
        ...{ ref: REF, receivedAt: ARRIVED, place: [0, 101], withThisId: 1 },
        ...{ senderAddress: 'privacy@alpha.example.net', content: { text } },
      });
      expect(JSON.stringify(found.slice(4))).not.toContain('marker');
      expect(JSON.stringify(bench.logger.entries)).not.toContain('marker');
    });

    it('is not there when the text has the id of a letter of another request as well', async () => {
      const [first, second] = LETTERS;
      if (first === undefined || second === undefined) throw new Error('Two letters went');
      const letters = [first, { ...second, mailIds: ['<letter-9@example.org>'] }];
      const body = (letter: string): string => `You wrote: [${REF}]\nMessage-ID: ${letter}`;
      const headers = ['Content-Type: text/html'];
      const mails = [
        mail('<0@alpha.example.net>', body('<letter-9@example.org>'), { subject: 'Hello' }),
        mail('<1@alpha.example.net>', body(LETTER), { subject: 'Hello' }),
        mail('<2@alpha.example.net>', body('&lt;letter-9@example.org&gt;'), {
          ...{ subject: 'Hello', headers },
        }),
      ];
      const { port } = await bench.server({ inbox: mails });
      const mailIds = [0, 1, 2].map((at) => `<${String(at)}@alpha.example.net>`);
      const question = { mailIds, letters };
      const found = await bench.reader().read(mailboxAt(port), question, NEVER_STOPS);
      expect(found.mails).toMatchObject([
        { because: 'only-in-text', ref: REF },
        { outcome: 'named-in-text', ref: REF },
        { because: 'only-in-text', ref: REF },
      ]);
    });

    it('is not that of a mail whose id only has the wanted one in it', async () => {
      const server = await bench.server({
        inbox: [
          mail('x<1@alpha.example.net>', 'marker'),
          mail('y <1@alpha.example.net>', 'marker'),
        ],
      });
      const [found] = (await bench.read(server, ['<1@alpha.example.net>'])).mails;
      expect(found).toMatchObject({ because: 'not-found', withThisId: 0 });
      // Only the line with the id was asked for.
      expect(server.talk.filter((line) => line.includes('BODY.PEEK[]'))).toEqual([]);
    });

    it('is there for each of several mails with one id, and says how many there are', async () => {
      const id = '<1@alpha.example.net>';
      const server = await bench.server({
        inbox: [
          mail(id, 'First.'),
          mail(id, 'Second.', { subject: OTHER_REF }),
          mail(id, 'marker', { subject: 'Hello' }),
        ],
        spam: [mail(id, 'First.')],
      });
      const { mails } = await bench.read(server, [id, id]);
      expect(mails).toMatchObject([
        { mailId: id, withThisId: 3, ref: REF, content: { text: 'First.' } },
        { mailId: id, withThisId: 3, ref: OTHER_REF, content: { text: 'Second.' } },
      ]);
      expect(mails).toHaveLength(2);
    });

    it('is found for a mail without an id, by the hash that upstream has for it', async () => {
      const hash = (...parts: readonly string[]): string =>
        `sha256:${createHash('sha256').update(parts.join('\0')).digest('hex')}`;
      const from = 'Alpha <privacy@alpha.example.net>';
      const server = await bench.server({
        inbox: [
          mail('<1@alpha.example.net>', RECEIPT, { subject: 'Your order' }),
          mail(undefined, THANKS, { headers: ['Date: Sun, 20 Dec 2026 10:00:00 +0000'] }),
          mail(undefined, RECEIPT, { subject: 'Your order' }),
          { ...mail(undefined, 'Older than the letters.'), receivedAt: new Date('2026-11-29') },
        ],
      });
      const { mails } = await bench.read(server, [
        hash(from, 'Sun, 20 Dec 2026 10:00:00 +0000', `Re: [${REF}]`, THANKS),
        hash(from, '', 'Your order', RECEIPT),
        hash(from, '', `Re: [${REF}]`, 'Older than the letters.'),
      ]);
      expect(mails).toMatchObject([
        { outcome: 'read', ref: REF, content: { text: THANKS } },
        { because: 'names-no-request' },
        { because: 'not-found' },
      ]);
      expect(JSON.stringify(mails)).not.toContain('marker');
      // What has an id is not downloaded for this, and neither is older mail.
      expect(server.talk.filter((line) => line.includes('BODY.PEEK[]'))).toHaveLength(2);
    });

    it('is looked for in the folders of the settings, also one with an odd name', async () => {
      const server = await bench.server({
        spamFolder: 'Bröker & "Co"',
        spam: [mail('<1@alpha.example.net>', THANKS)],
      });
      const mailboxes = ['INBOX', 'Nope', 'Bröker & "Co"'];
      const answer = await bench
        .reader()
        .read(
          mailboxAt(server.port, { mailboxes }),
          { mailIds: ['<1@alpha.example.net>'], letters: LETTERS },
          NEVER_STOPS,
        );
      expect(server.talk).toContain('EXAMINE "Br&APY-ker &- \\"Co\\""');
      expect(server.talk.filter((line) => line.startsWith('LIST'))).toEqual([]);
      // The made-up server does not know this form of a name.
      expect(answer.foldersNotFound).toEqual(['Nope', 'Bröker & "Co"']);
    });

    it('does not say that a mail is not there when there was too much to look through', async () => {
      const id = '<1@alpha.example.net>';
      const inbox = Array.from({ length: 21 }, (_, number) => mail(`${String(number)}${id}`, 'x'));
      const { mails } = await bench.read(await bench.server({ inbox }), [id]);
      expect(mails).toMatchObject([{ because: 'not-reached', withThisId: 0 }]);
    });

    it('asks for a hundred mails at once, and says which are left', async () => {
      const server = await bench.server();
      const ids = Array.from({ length: 103 }, (_, number) => `<${String(number)}@example.net>`);
      const { mails, stopped } = await bench.read(server, ['', ...ids]);
      expect(stopped).toBeUndefined();
      const reasons = mails.map((each) => each.outcome === 'not-read' && each.because);
      expect(reasons).toEqual([
        'odd-id',
        ...Array.from({ length: 100 }, () => 'not-found'),
        ...Array.from({ length: 3 }, () => 'not-reached'),
      ]);
    });

    it('starts nothing when there is nothing to ask for', async () => {
      const upstream = { ...bench.upstream, python: '/nowhere/python3' };
      expect(await bench.read({ port: 993 }, ['a\nb'], { upstream })).toMatchObject({
        mails: [{ because: 'odd-id' }],
      });
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[untrusted-content] what strangers can write into a mail',
  { timeout: 120_000 },
  () => {
    it('gets no id into a command unescaped, and does not ask for an odd one', async () => {
      const quoted = '<"a b\\" OR ALL"@alpha.example.net>';
      const odd = [
        '<1@example.net>"\r\nx UID STORE 1:* +FLAGS (\\Deleted)',
        '<ä@example.net>',
        '<\u0007@example.net>',
        '<\u202e@example.net>',
        `<${'a'.repeat(100_000)}@example.net>`,
        ' <1@example.net>',
        '',
      ];
      const server = await bench.server({ inbox: [mail(quoted, THANKS)] });
      const { mails } = await bench.read(server, [...odd, quoted]);
      expect(
        mails.map((each) => (each.outcome === 'not-read' ? each.because : each.outcome)),
      ).toEqual([...odd.map(() => 'odd-id'), 'read']);
      const asked = server.talk.filter((line) => line.startsWith('UID SEARCH'));
      const inQuotes = quoted.replace(/["\\]/g, '\\$&');
      expect(new Set(asked)).toEqual(new Set([`UID SEARCH HEADER Message-ID "${inQuotes}"`]));
      expect(bench.logger.entries).toMatchObject([
        { level: 'warn', fields: { 'odd-id': odd.length } },
      ]);
    });

    const html = (body: string): string[] => [
      'MIME-Version: 1.0',
      'Content-Type: text/html; charset=utf-8',
      '',
      body,
    ];
    /** Each of these as a mail of its own, in one look. */
    const textsOf = async (contents: readonly (readonly string[])[]): Promise<unknown[]> => {
      const found = await bench.readAll(
        contents.map((lines, number) => {
          const at = lines.indexOf('');
          const headers = lines.slice(0, at);
          return mail(`<${String(number)}@example.net>`, lines.slice(at + 1).join('\n'), {
            headers,
          });
        }),
      );
      return found.map((each) => (each.outcome === 'not-read' ? each.because : each.content.text));
    };

    it('shows a page as plain text, and nothing that a person would not see', async () => {
      const page = [
        '<html><head><title>marker</title><style>p { color: red } marker</style></head><body>',
        '<p>Dear&nbsp;Zo&euml;,</p><p>we   have\n <b>deleted</b> it.<br>Bye',
        '<script>alert("marker")</script><img src="https://example.net/marker.png" alt="x">',
        '<ul><li>one<li>two</ul><table><tr><td>a<td>b</table>',
        'See <a href="https://example.net/form?a=1&amp;b=2">our form</a>.',
        '<a href="javascript:marker()">here</a><!-- marker -->',
        '<iframe src="https://example.net/marker">marker</iframe>',
      ].join('\n');
      const [text] = await textsOf([html(page)]);
      expect(text).toBe(
        [
          'Dear Zoë,',
          '',
          'we have deleted it.',
          'Bye',
          '',
          'one',
          'two',
          '',
          'a b',
          'See our form (https://example.net/form?a=1&b=2). here',
        ].join('\n'),
      );
    });

    it.each([
      ['hidden', '<div hidden>marker</div>'],
      ['display', '<div style="color:red; DISPLAY : none !important">marker<p>marker</p></div>'],
      ['visibility', '<span style="visibility:hidden">marker</span>'],
      ['size', '<span style="font-size:0px">marker</span>'],
      ['one pixel', '<span style="font-size:1px">marker</span>'],
      ['opacity', '<span style="opacity:0.0">marker</span>'],
      ['height', '<div style="max-height:0;overflow:hidden">marker</div>'],
      ['place', '<div style="position:absolute;left:-9999px">marker</div>'],
      ['colour', '<td bgcolor="#FFF"><font color="white">marker</font></td>'],
      ['colours', '<p style="background:#123456"><i style="color:rgb(18, 52, 86)">marker</i></p>'],
      ['template', '<template>marker</template>'],
      ['never closed', '</p>', '<div style="display:none">marker'],
    ])('leaves out hidden text: %s', async (_, ...pieces) => {
      const [first = '', second = ''] = pieces;
      const page =
        second === '' ? `Seen. ${first} Also seen.` : `Seen. Also seen.${first}${second}`;
      expect(
        (await textsOf([html(page)])).map((text) => String(text).replace(/\s+/g, ' ')),
      ).toEqual(['Seen. Also seen.']);
    });

    it('does not leave out what can be seen after all', async () => {
      const pages = [
        // As newsletters are written: no size around, and one inside.
        '<div style="font-size:0px"><p style="font-size:13px">Seen</p></div>',
        '<div style="visibility:hidden"><p style="visibility:visible">Seen</p></div>',
        // The paragraph ends where the next one begins.
        '<p style="display:none">x<p>Seen',
        '<ul><li hidden>x<li>Seen</ul>',
        '<table><tr><td hidden>x<td>Seen</table>',
        // A style sheet can give the button another colour.
        '<div bgcolor="#ffffff"><a class="button" style="color:#ffffff">Seen</a></div>',
        '<td bgcolor="#fff"><td background="https://example.net/a.png"><font color="#fff">Seen</font>',
        '<head><title>x</title><body>Seen',
        '<div style="opacity:0.5;height:0;margin-left:-10px">Seen</div>',
        '</div></td></b>Seen</html></body>',
        '<p style="font-size:100%;background:none;color:">Seen',
        `${'<div>'.repeat(3_000)}Seen`,
        '<b><i>Seen</b></i>',
        '<a href="http://example.net',
      ];
      const texts = await textsOf(pages.map(html));
      expect(texts.slice(0, -1)).toEqual(pages.slice(1).map(() => 'Seen'));
    });

    it('takes out characters that nobody sees, or that turn a text around', async () => {
      const odd = 'a\u202eb\u2066c\u200bd\u00ade\ufefff\u0007g\u001b[31mh\u{e0041}i\u061cj\u3164k';
      const stays = 'ना\u200dम 👩\u200d👩 ü\u0308 Привет';
      const server = await bench.server({
        inbox: [
          mail('<1@example.net>', `${odd}\n${stays}\u2028end`, {
            subject: `${REF} =?utf-8?b?${Buffer.from(`${odd}\r\nx: y`).toString('base64')}?=`,
            from: `=?utf-8?b?${Buffer.from(odd).toString('base64')}?= <A\u202e@example.net>`,
            headers: ['Content-Type: text/plain; charset=utf-8'],
          }),
        ],
      });
      const [found] = (await bench.read(server, ['<1@example.net>'])).mails;
      const { content } = found?.outcome === 'read' ? found : { content: undefined };
      expect(content?.text).toBe(`abcdefg[31mhijk\n${stays}\nend`);
      expect(content?.subject).toBe(`${REF} abcdefg[31mhijk x: y`);
      expect(content?.sender).toContain('abcdefg[31mhijk');
      expect(JSON.stringify(found)).not.toMatch(/[\u202e\u200b]|\\u/);
    });

    it('reads what it can of a broken mail, and goes on with the next one', async () => {
      const text = (charset: string, body: string, encoding = '8bit'): string[] => [
        `Content-Type: text/plain; charset=${charset}`,
        `Content-Transfer-Encoding: ${encoding}`,
        '',
        body,
      ];
      const nested = Array.from(
        { length: 5_000 },
        (_, depth) =>
          `Content-Type: multipart/mixed; boundary=b${String(depth)}\n\n--b${String(depth)}`,
      ).join('\n');
      const texts = await textsOf([
        text('utf-8', 'Fine =C3=A4', 'quoted-printable'),
        text('nonsense', 'Unknown =C3=A4', 'quoted-printable'),
        text('hex', 'Odd'),
        text('iso-8859-1', 'Umlaut =E4 ', 'quoted-printable'),
        text('utf-8', 'Half =C3', 'quoted-printable'),
        text('utf-16', 'QQBCAA==', 'base64'),
        text('utf-8', 'not base 64!', 'base64'),
        ['Content-Type: multipart/mixed', '', 'No border'],
        ['Content-Type: multipart/mixed; boundary=b', '', '--b', '', 'Never ends'],
        [
          'Content-Type: multipart/alternative; boundary=b',
          '',
          '--b',
          '',
          ' ',
          '--b',
          ...html('<i>x</i>'),
          '--b--',
        ],
        ['Content-Type: (((', '', 'Odd type'],
        [...nested.split('\n').slice(0, 1), '', ...nested.split('\n').slice(2)],
        [`References: ${'('.repeat(100_000)}`, '', THANKS],
        [`X-Long: ${'a'.repeat(140_000)}`, '', THANKS],
        ['X-Last: 1', '', 'The last one'],
      ]);
      expect(texts).toEqual([
        'Fine ä',
        'Unknown ä',
        'Odd',
        'Umlaut ä',
        'Half \ufffd',
        'AB',
        expect.any(String),
        expect.any(String),
        'Never ends',
        'x',
        'Odd type',
        expect.any(String),
        expect.any(String),
        'unreadable',
        'The last one',
      ]);
    });

    it('stops taking one mail apart after a while, and goes on', async () => {
      const server = await bench.server({
        inbox: [
          mail('<1@example.net>', '--b\n\n'.repeat(400_000), {
            headers: ['Content-Type: multipart/mixed; boundary=b'],
          }),
          mail('<2@example.net>', THANKS),
        ],
      });
      const limits = { talkMs: 60_000, mailMs: 300, killMs: 60_000 };
      const { mails } = await bench.read(server, ['<1@example.net>', '<2@example.net>'], {
        limits,
      });
      expect(mails).toMatchObject([
        { because: 'unreadable' },
        { outcome: 'read', content: { text: THANKS } },
      ]);
      expect(bench.logger.entries).toMatchObject([{ level: 'warn', fields: { unreadable: 1 } }]);
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[reply-text] what is kept of a mail',
  { timeout: 60_000 },
  () => {
    const parts = (...all: readonly (readonly string[])[]): string =>
      `${all.map((lines) => ['--b', ...lines, ''].join('\n')).join('')}--b--\n`;
    const mixed = { headers: ['MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary=b'] };
    const TEXT = ['Content-Type: text/plain', '', THANKS];
    const file = (type: string, data = 'marker', ...more: readonly string[]): string[] => [
      `Content-Type: ${type}`,
      ...more,
      '',
      data,
    ];
    const attached = 'Content-Disposition: attachment; filename="marker.txt"';

    it('is that there was an attachment, and nothing else of it', async () => {
      const found = await bench.readAll([
        mail('<0@example.net>', parts(TEXT, file('application/pdf')), mixed),
        mail('<1@example.net>', parts(TEXT, file('text/plain', 'marker', attached)), mixed),
        mail('<2@example.net>', parts(TEXT, file('image/png', 'marker')), mixed),
        mail(
          '<3@example.net>',
          parts(TEXT, file('message/rfc822', 'Subject: marker\n\nmarker')),
          mixed,
        ),
        mail('<4@example.net>', 'marker', { headers: ['Content-Type: application/pdf'] }),
        mail('<5@example.net>', parts(TEXT, file('image/png', 'x', 'Content-ID: <logo>')), mixed),
        mail('<6@example.net>', parts(TEXT, ['Content-Type: text/html', '', 'The same']), {
          headers: ['Content-Type: multipart/alternative; boundary=b'],
        }),
      ]);
      expect(
        found.map(
          (each) => each.outcome === 'read' && [each.content.text, each.content.hasAttachments],
        ),
      ).toEqual([
        ...Array.from({ length: 4 }, () => [THANKS, true]),
        ['', true],
        [THANKS, false],
        [THANKS, false],
      ]);
      expect(JSON.stringify(found)).not.toContain('marker');
    });

    it('is cut at 100,000 letters, and says so', async () => {
      const found = await bench.readAll([
        mail('<0@example.net>', 'ab '.repeat(33_334).slice(0, 100_000).trimEnd()),
        mail('<1@example.net>', `${'a'.repeat(100_000)}b`),
        mail('<2@example.net>', '👩'.repeat(100_000), {
          headers: ['Content-Type: text/plain; charset=utf-8'],
        }),
        // Longer than what is read of a mail, and shorter once the hidden characters are out.
        mail('<3@example.net>', `Begin ${'\u200b'.repeat(800_000)} end`, {
          headers: ['Content-Type: text/plain; charset=utf-8'],
        }),
      ]);
      expect(
        found.map(
          (each) => each.outcome === 'read' && [each.content.text.length, each.content.isCut],
        ),
      ).toEqual([
        [100_000, false],
        [100_000, true],
        [100_000, true],
        [5, true],
      ]);
    });

    it('is at most 12 million letters in one look, and says that there is more', async () => {
      const ids = Array.from({ length: 7 }, (_, number) => `<${String(number)}@example.net>`);
      const long = 'a'.repeat(100_000);
      // Twenty different mails with each id, so the last id is the one that is too much.
      const inbox = ids.flatMap((id) =>
        Array.from({ length: 20 }, (_, number) =>
          mail(id, long, { subject: `${REF} ${String(number)}` }),
        ),
      );
      const { mails, stopped } = await bench.read(await bench.server({ inbox }), ids);
      expect(stopped).toEqual({
        problem: 'mailbox-not-read',
        reason: 'the replies are longer than what is read at once',
        at: ids.slice(6),
      });
      const read = mails.filter(({ outcome }) => outcome === 'read');
      expect(read).toHaveLength(120);
      expect(mails.slice(120)).toEqual([
        { mailId: ids[6], withThisId: 0, outcome: 'not-read', because: 'not-reached' },
      ]);
    });

    it('is the text before a very large attachment, or that there was none', async () => {
      const large = 'bWFya2Vy'.repeat(400_000);
      const pdf = file('application/pdf', large, 'Content-Transfer-Encoding: base64');
      const server = await bench.server({
        inbox: [
          mail('<0@example.net>', parts(TEXT, pdf), mixed),
          mail('<1@example.net>', parts(pdf, TEXT), mixed),
        ],
      });
      const { mails } = await bench.read(server, ['<0@example.net>', '<1@example.net>']);
      expect(mails).toMatchObject([
        { outcome: 'read', content: { text: THANKS, isCut: false, hasAttachments: true } },
        { outcome: 'not-read', because: 'too-large', ref: REF },
      ]);
      // It never asks for all of a mail.
      for (const line of server.talk.filter((each) => each.includes('BODY.PEEK'))) {
        expect(line).toMatch(/\]<0\.\d+>\)$/);
      }
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[mail-connection] a mail server for reading that the app does not get through to',
  { timeout: 60_000 },
  () => {
    const ID = '<1@example.net>';
    const NOTHING_READ = [
      { mailId: ID, withThisId: 0, outcome: 'not-read', because: 'not-reached' },
    ];

    it('signs in, opens the folders and leaves, for the test of a mailbox', async () => {
      const server = await bench.server({ inbox: [mail(ID, 'marker')] });
      const before = server.contents;
      expect(await bench.reader().signIn(mailboxAt(server.port), NEVER_STOPS)).toEqual({
        foldersNotFound: [],
      });
      expect(commandsOf(server.talk)).toEqual([
        expect.stringMatching(/^LIST /),
        expect.stringMatching(/^EXAMINE "?INBOX"?$/),
        'EXAMINE "[Gmail]/Spam"',
      ]);
      expect(server.talk.at(-1)).toBe('LOGOUT');
      const mailboxes = ['INBOX', 'Nope'];
      expect(
        await bench.reader().signIn(mailboxAt(server.port, { mailboxes }), NEVER_STOPS),
      ).toEqual({ foldersNotFound: ['Nope'] });
      expect(server.contents).toEqual(before);
      expect(bench.logger.entries).toEqual([]);
    });

    it('refuses the login, and is not asked again', async () => {
      const server = await bench.server({ login: { username: ZOE, password: 'another' } });
      const answer = await bench.read(server, [ID]);
      expect(answer).toMatchObject({ mails: NOTHING_READ, stopped: { problem: 'wrong-password' } });
      expect(server.talk.filter((line) => line.startsWith('LOGIN'))).toHaveLength(1);
      expect(bench.logger.entries).toMatchObject([
        { level: 'warn', fields: { failure: 'wrong-password', problemCode: 'MAILBOX-02' } },
      ]);
    });

    const answering =
      (command: string, answer: (tag: string) => string, capabilities?: string): Script =>
      (tag, asked, rest, socket) =>
        asked === command ? answer(tag) : honest('', capabilities)(tag, asked, rest, socket);

    it.each([
      ['LOGIN', (tag: string) => `${tag} NO [AUTHENTICATIONFAILED] marker\r\n`, 'wrong-password'],
      ['LOGIN', (tag: string) => `${tag} NO [UNAVAILABLE] marker\r\n`, 'server-unreachable'],
      ['LOGIN', (tag: string) => `${tag} NO marker: Too many logins\r\n`, 'server-unreachable'],
      ['LOGIN', (tag: string) => `${tag} BAD marker\r\n`, 'server-unreachable'],
      ['LOGIN', () => '* BYE marker\r\n', 'server-unreachable'],
      ['HELLO', () => '* BYE marker\r\n', 'server-unreachable'],
      ['HELLO', () => '* PREAUTH marker\r\n', 'server-unreachable'],
      ['EXAMINE', () => 'marker\r\n', 'server-unreachable'],
    ] as const)('answers %s oddly', async (command, answer, problem) => {
      const server = await scriptedImapServer(
        { script: answering(command, answer) },
        onTestFinished,
      );
      bench.trust(server.certificatePem);
      const told = await bench.read(server, [ID]);
      expect(told).toMatchObject({ mails: NOTHING_READ, stopped: { problem } });
      expect(JSON.stringify([told, bench.logger.entries])).not.toContain('marker');
      const logins = server.heard.filter((line) => line.includes('LOGIN'));
      expect(logins).toHaveLength(command === 'HELLO' ? 0 : 1);
    });

    it('is read with STARTTLS only on this computer, and gets the password only encrypted', async () => {
      const text = mail(ID, THANKS).raw.replaceAll('\n', '\r\n');
      const server = await scriptedImapServer(
        { security: 'starttls', script: honest(text, 'IMAP4rev1 STARTTLS') },
        onTestFinished,
      );
      bench.trust(server.certificatePem);
      const question = { mailIds: [ID], letters: LETTERS };
      const read = (host: string): Promise<unknown> =>
        bench
          .reader()
          .read(mailboxAt(server.port, { security: 'starttls', host }), question, NEVER_STOPS);
      expect(await read('localhost')).toMatchObject({ mails: [{ content: { text: THANKS } }] });
      const open = server.heard.filter((line) => line.startsWith('(open)'));
      expect(open.map((line) => line.split(' ')[2])).toEqual(['CAPABILITY', 'STARTTLS']);
      expect(server.heard.filter((line) => line.includes(PASSWORD))).toHaveLength(1);

      const heard = server.heard.length;
      await expect(read('mail.example.org')).rejects.toMatchObject({ problem: 'refused' });
      expect(server.heard).toHaveLength(heard);
    });

    it.each([
      ['does not offer encryption', honest('')],
      [
        'takes back that it offers encryption',
        answering('STARTTLS', (tag) => `${tag} NO marker\r\n`, 'IMAP4rev1 STARTTLS'),
      ],
      ['says that nobody has to sign in', answering('HELLO', () => '* PREAUTH marker\r\n')],
    ])('%s, and gets no password', async (_, script) => {
      const server = await scriptedImapServer({ security: 'starttls', script }, onTestFinished);
      bench.trust(server.certificatePem);
      const mailbox = mailboxAt(server.port, { security: 'starttls' });
      expect(await bench.reader().signIn(mailbox, NEVER_STOPS)).toMatchObject({
        stopped: { problem: 'server-unreachable' },
      });
      expect(server.heard.join('\n')).not.toMatch(/LOGIN|marker-password/);
    });

    it('has a certificate that nobody vouches for, or one for another name, and gets no password', async () => {
      const server = await bench.server();
      const port = await reachableAtAnotherName(server.port, onTestFinished);
      const stopped = { problem: 'bad-certificate' };
      expect(
        await bench.reader().signIn(mailboxAt(port, { host: ANOTHER_NAME }), NEVER_STOPS),
      ).toMatchObject({ stopped });
      bench.trust(createSelfSignedCertificate().certificatePem);
      expect(await bench.read(server, [ID])).toMatchObject({ mails: NOTHING_READ, stopped });
      expect(server.talk).toEqual([]);
    });

    it('has a certificate that nobody vouches for after STARTTLS, and gets no password', async () => {
      const server = await scriptedImapServer(
        { security: 'starttls', script: honest('', 'IMAP4rev1 STARTTLS') },
        onTestFinished,
      );
      const stopped = { problem: 'bad-certificate' };
      const signInAt = (port: number, host?: string): Promise<unknown> =>
        bench
          .reader()
          .signIn(mailboxAt(port, { security: 'starttls', ...(host && { host }) }), NEVER_STOPS);
      bench.trust(createSelfSignedCertificate().certificatePem);
      expect(await signInAt(server.port)).toMatchObject({ stopped });
      // One that is trusted, but for another name.
      bench.trust(server.certificatePem);
      const port = await reachableAtAnotherName(server.port, onTestFinished);
      expect(await signInAt(port, ANOTHER_NAME)).toMatchObject({ stopped });
      expect(server.heard.map((line) => line.replace(/ \S+/, ''))).toEqual(
        ['CAPABILITY', 'STARTTLS', 'CAPABILITY', 'STARTTLS'].map((command) => `(open) ${command}`),
      );
    });

    it.each([
      ['before', 'CAPABILITY'],
      ['before', 'STARTTLS'],
      ['after', 'STARTTLS'],
    ])(
      'says something without encryption, %s its answer to %s, and that does not count',
      async (place, command) => {
        const text = mail(ID, THANKS).raw.replaceAll('\n', '\r\n');
        const honestly = honest(text, 'IMAP4rev1 STARTTLS');
        const isSaid = new Set<string>();
        const script: Script = (tag, asked, rest, socket) => {
          const answer = honestly(tag, asked, rest, socket);
          // Only the first time, which is before the encryption.
          if (asked !== command || isSaid.has(command)) return answer;
          isSaid.add(command);
          const words = '* LIST (\\Junk) "/" "marker"\r\n';
          return place === 'before' ? words + answer : answer + words;
        };
        const server = await scriptedImapServer({ security: 'starttls', script }, onTestFinished);
        bench.trust(server.certificatePem);
        const question = { mailIds: [ID], letters: LETTERS };
        const mailbox = mailboxAt(server.port, { security: 'starttls' });
        expect(await bench.reader().read(mailbox, question, NEVER_STOPS)).toMatchObject({
          mails: [{ content: { text: THANKS } }],
        });
        expect(isSaid).toEqual(new Set([command]));
        const opened = server.heard.filter((line) => line.includes('EXAMINE'));
        expect(opened).toEqual([expect.stringMatching(/EXAMINE "?INBOX"?$/)]);
      },
    );

    it('is down', async () => {
      const server = await bench.server();
      await server.stop();
      expect(await bench.read(server, [ID])).toMatchObject({
        stopped: { problem: 'server-unreachable', code: 111 },
      });
    });

    it('does not give one mail, or search for it, and is asked for the others', async () => {
      for (const refused of ['SEARCH', 'FETCH'] as const) {
        const text = mail('<2@example.net>', THANKS).raw.replaceAll('\n', '\r\n');
        let count = 0;
        const script: Script = (tag, command, rest, socket) => {
          if (command === 'UID' && rest.startsWith(refused)) {
            count += 1;
            if (count <= (refused === 'SEARCH' ? 1 : 2)) return `${tag} NO marker\r\n`;
          }
          return honest(text)(tag, command, rest, socket);
        };
        const server = await scriptedImapServer({ script }, onTestFinished);
        bench.trust(server.certificatePem);
        const { mails, stopped } = await bench.read(server, [ID, '<2@example.net>']);
        expect(stopped).toBeUndefined();
        expect(mails).toMatchObject([
          { outcome: 'not-read', because: 'refused' },
          { outcome: 'read', content: { text: THANKS } },
        ]);
      }
    });

    it.each([
      ['another id', '<2@example.net>'],
      ['an id that has the wanted one in it', `x${ID}`],
      ['no id', undefined],
    ])('gives another mail than the one that was asked for, with %s', async (_, id) => {
      const wanted = mail(ID, THANKS).raw;
      const other = mail(id, 'marker').raw;
      const script: Script = (tag, command, rest, socket) =>
        honest(rest.includes('HEADER') ? wanted : other)(tag, command, rest, socket);
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      const answer = await bench.read(server, [ID]);
      expect(answer.mails).toEqual([
        { mailId: ID, withThisId: 0, outcome: 'not-read', because: 'not-found' },
      ]);
      expect(server.heard.filter((line) => line.includes('BODY.PEEK[]'))).not.toEqual([]);
      expect(JSON.stringify([answer, bench.logger.entries])).not.toContain('marker');
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[job-cycle] a look that takes too long',
  { timeout: 60_000 },
  () => {
    const TOO_SLOW = {
      problem: 'server-unreachable',
      reason: 'the mail server takes too long to answer',
    };
    const limits = { talkMs: 1_500, mailMs: 1_000, killMs: 30_000 };
    const first = mail('<1@example.net>', THANKS).raw.replaceAll('\n', '\r\n');
    const IDS = ['<1@example.net>', '<2@example.net>'];

    /** Honest until somebody asks for the second mail. */
    const until =
      (then: Script): Script =>
      (tag, command, rest, socket) =>
        rest.includes('<2@')
          ? then(tag, command, rest, socket)
          : honest(first)(tag, command, rest, socket);

    it('keeps what it had when the mail server falls silent', async () => {
      const server = await scriptedImapServer({ script: until(() => '') }, onTestFinished);
      bench.trust(server.certificatePem);
      const { mails, stopped } = await bench.read(server, IDS, { limits });
      expect(stopped).toEqual({ ...TOO_SLOW, at: ['<2@example.net>'] });
      expect(mails).toMatchObject([{ content: { text: THANKS } }, { because: 'not-reached' }]);
      expect(bench.running()).toEqual([]);
    });

    it('keeps what it had when the mail server hangs up', async () => {
      const script = until((_tag, _command, _rest, socket) => {
        socket.destroy();
        return '';
      });
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      const all = [...IDS, '<3@example.net>'];
      const { mails, stopped } = await bench.read(server, all);
      // This mail can be the reason, and would be so the next time as well.
      expect(stopped).toMatchObject({ problem: 'server-unreachable', at: ['<2@example.net>'] });
      expect(mails).toMatchObject([
        { content: { text: THANKS } },
        { because: 'not-reached' },
        { because: 'not-reached' },
      ]);
      expect(JSON.stringify(bench.logger.entries)).not.toContain('<2@');
    });

    it('says of which mails it was when the mail server hangs up at one without an id', async () => {
      const script: Script = (tag, command, rest, socket) => {
        if (!rest.includes('SINCE')) return honest(first)(tag, command, rest, socket);
        socket.destroy();
        return '';
      };
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      const hashes = ['0a', '0b'].map((each) => `sha256:${each.repeat(32)}`);
      const { stopped } = await bench.read(server, ['<1@example.net>', ...hashes]);
      expect(stopped).toMatchObject({ problem: 'server-unreachable', at: hashes });
    });

    it.each([
      ['line after line', '* 1 EXISTS\r\n'],
      ['one line without an end', '* marker'],
      ['a text of 100 GB', '* 1 FETCH (BODY[] {100000000000}\r\n'],
    ])('ends at a server that never stops talking, with %s', async (_, words) => {
      const script = until((_tag, _command, _rest, socket) => {
        const speak = (): void => {
          while (!socket.destroyed && socket.write(words.repeat(1_000)));
        };
        socket.on('drain', speak);
        speak();
        return '';
      });
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      const { mails, stopped } = await bench.read(server, IDS);
      expect(stopped).toMatchObject({ problem: 'mailbox-not-read' });
      expect(mails).toMatchObject([{ content: { text: THANKS } }, { because: 'not-reached' }]);
      expect(JSON.stringify(bench.logger.entries)).not.toContain('marker');
      expect(bench.running()).toEqual([]);
    });

    it('may use 768 MB of memory by then, and no more', async () => {
      const controller = new AbortController();
      let limits: readonly string[] = [];
      const script: Script = () => {
        limits = bench.limits();
        controller.abort();
        return '';
      };
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      await expect(
        bench.reader().signIn(mailboxAt(server.port), controller.signal),
      ).rejects.toMatchObject({ problem: 'not-finished' });
      const most = String(768 * 1024 * 1024);
      expect(limits).toEqual([
        // What it may use now, and what it could ask for.
        expect.stringMatching(new RegExp(`^Max address space +${most} +${most} `, 'm')),
      ]);
    });

    it('is killed when it does not end by itself', async () => {
      const server = await scriptedImapServer({ script: () => '' }, onTestFinished);
      bench.trust(server.certificatePem);
      const killed = { talkMs: 50_000, mailMs: 1_000, killMs: 1_000 };
      expect(await bench.read(server, IDS, { limits: killed })).toMatchObject({
        stopped: TOO_SLOW,
        mails: [{ because: 'not-reached' }, { because: 'not-reached' }],
      });
      expect(bench.running()).toEqual([]);
    });

    it('is killed when it is told to stop, and does not start when it was told before', async () => {
      const controller = new AbortController();
      let connections = 0;
      const script: Script = () => {
        connections += 1;
        controller.abort();
        return '';
      };
      const server = await scriptedImapServer({ script }, onTestFinished);
      bench.trust(server.certificatePem);
      const question = { mailIds: IDS, letters: LETTERS };
      for (const count of [1, 1]) {
        await expect(
          bench.reader().read(mailboxAt(server.port), question, controller.signal),
        ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
        expect(connections).toBe(count);
        expect(bench.running()).toEqual([]);
        expect(readdirSync(bench.temporary)).toEqual([]);
      }
    });
  },
);

describe.skipIf(!machine?.landlock)(
  '[isolation-rule-6] what others can see while mail is read',
  { timeout: 60_000 },
  () => {
    it('is no password and nothing about the person on the command line, and no file afterwards', async () => {
      const silent = createServer(() => undefined);
      await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
      onTestFinished(() => {
        silent.close();
      });
      const { port } = silent.address() as AddressInfo;
      const controller = new AbortController();
      const question = { mailIds: ['<1@example.net>'], letters: LETTERS };
      const asked = bench
        .reader()
        .read(mailboxAt(port), question, controller.signal)
        .catch(() => undefined);
      await vi.waitFor(
        () => {
          expect(bench.running()).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
      const [line = ''] = bench.running();
      // The port for reading and the one for looking up names. Sending and websites are not for it.
      expect(line).toContain(`"ports":[${String(port)},53]`);
      for (const secret of [PASSWORD, ZOE, 'example', REF]) expect(line).not.toContain(secret);
      controller.abort();
      await asked;
      expect(readdirSync(bench.temporary)).toEqual([]);
    });

    it('is no password in an error, a result or the log', async () => {
      const upstream = { ...bench.upstream, python: '/nowhere/python3' };
      const error: unknown = await bench
        .read({ port: 993 }, ['<1@example.net>'], { upstream })
        .catch((reason: unknown) => reason);
      expect(error).toMatchObject({ problem: 'not-finished', problemCode: 'JOB-02' });
      const server = await bench.server({ login: { username: 'x', password: 'y' } });
      const answer = await bench.read(server, ['<1@example.net>']);
      const wrong = { ...mailboxAt(993), password: new Secret('marker\npassword') };
      const refusal: unknown = await bench
        .reader()
        .signIn(wrong, NEVER_STOPS)
        .catch((reason: unknown) => reason);
      expect(refusal).toMatchObject({ problem: 'refused' });
      const all = JSON.stringify([
        error,
        String(error),
        answer,
        String(refusal),
        bench.logger.entries,
      ]);
      expect(all).not.toContain('marker');
    });

    it('lets it use no port of the app or its database', async () => {
      const server = await bench.server();
      const upstream = { ...bench.upstream, ownPorts: [server.port] };
      await expect(bench.read(server, ['<1@example.net>'], { upstream })).rejects.toMatchObject({
        problem: 'refused',
        problemCode: 'MAILBOX-01',
      });
      expect(server.talk).toEqual([]);
    });

    it('is refused at the start of the app when a path is not absolute', () => {
      expect(() => bench.reader({ temporaryFolder: 'marker' })).toThrow('must be an absolute path');
      expect(() => bench.reader({ temporaryFolder: join(bench.root, 'x') })).not.toThrow();
    });
  },
);
