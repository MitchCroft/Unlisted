import { asRequestRef } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { toldBy, type Asked } from './answer.js';
import { canBeLookedFor } from './mail-ids.js';

const REF = asRequestRef('req-1a2b3c4d');
const asked: Asked = {
  mailIds: ['<1@example.net>', '<2@example.net>'],
  letters: [{ ref: REF, sentAt: new Date('2026-12-01'), mailIds: [] }],
  folders: ['INBOX', 'Replies'],
};
const READ = {
  mail: 0,
  different: 1,
  is: 'read',
  request: 0,
  from: 'Alpha <a@example.net>',
  address: 'a@example.net',
  subject: 'Re: hello',
  text: 'Hello',
  cut: false,
  attachments: false,
  arrived: 1_798_000_000,
};
const ABOUT = { mailId: '<1@example.net>', withThisId: 1 };
const END = { step: 'read', missing: [], failure: null };
const told = (...lines: readonly unknown[]): ReturnType<typeof toldBy> =>
  toldBy(lines.map((line) => JSON.stringify(line)).join('\n'), asked);

describe('[untrusted-content] the answer of the program that takes mail apart', () => {
  it('is read when it is as it should be', () => {
    const { mails, look } = told(
      READ,
      { mail: 1, different: 1, is: 'only-in-text', request: 0 },
      { ...END, missing: [1] },
    );
    expect(look).toEqual({ foldersNotFound: ['Replies'] });
    expect([...mails]).toEqual([
      [
        0,
        [
          {
            mailId: '<1@example.net>',
            withThisId: 1,
            outcome: 'read',
            ref: REF,
            receivedAt: new Date(1_798_000_000_000),
            senderAddress: 'a@example.net',
            content: {
              sender: 'Alpha <a@example.net>',
              subject: 'Re: hello',
              text: 'Hello',
              isCut: false,
              hasAttachments: false,
            },
          },
        ],
      ],
      [
        1,
        [
          {
            mailId: '<2@example.net>',
            withThisId: 1,
            outcome: 'not-read',
            because: 'only-in-text',
            ref: REF,
          },
        ],
      ],
    ]);
  });

  it('has the text of a mail that names the request only there apart from the others', () => {
    const inText = { ...READ, is: 'only-in-text', at: [0, 7] };
    expect(told(inText, END).mails.get(0)).toMatchObject([
      { outcome: 'named-in-text', ref: REF, place: [0, 7], content: { text: 'Hello' } },
    ]);
    // Without a whole text there is none.
    for (const odd of [{ text: 5 }, { address: null }, { text: undefined, from: undefined }]) {
      expect(told({ ...inText, ...odd }, END).mails.get(0)).toEqual([
        { ...ABOUT, outcome: 'not-read', because: 'only-in-text', ref: REF },
      ]);
    }
    expect(told({ ...inText, request: null }, END).mails.get(0)).toEqual([
      { ...ABOUT, outcome: 'not-read', because: 'only-in-text' },
    ]);
  });

  it.each([
    ['another mail than asked for', { ...READ, mail: 2 }],
    ['a place that is none', { ...READ, mail: 'length' }],
    ['a place before the first', { ...READ, mail: -1 }],
    ['another request', { ...READ, request: 1 }],
    ['no request', { ...READ, request: null }],
    ['a text that is none', { ...READ, text: 5 }],
    ['no word on attachments', { ...READ, attachments: undefined }],
    ['no word on what was cut', { ...READ, cut: 'no' }],
    ['no sender', { ...READ, from: null }],
    ['no address', { ...READ, address: null }],
    ['an unknown reason', { mail: 0, different: 1, is: 'marker' }],
    ['a list', [READ]],
  ])('counts for nothing with %s', (_, line) => {
    const { mails, look } = told(line, END);
    expect([...mails]).toEqual([]);
    expect(look.stopped).toBeUndefined();
  });

  it('is cleaned and cut again', () => {
    const long = 'a\u202eb'.repeat(60_000);
    const { mails } = told(
      {
        ...READ,
        ...{ text: long, from: `x\r\ny\0${'z'.repeat(2_000)}`, subject: '\u200b\u2066s\tt' },
        ...{ address: 'a\n@b', arrived: 9e15, different: 1e9 },
      },
      END,
    );
    const [mail] = mails.get(0) ?? [];
    expect(mail).toMatchObject({
      withThisId: 1_000,
      receivedAt: undefined,
      senderAddress: 'a @b',
      content: { subject: 's t', isCut: true },
    });
    if (mail?.outcome !== 'read') throw new Error('Not read');
    expect(mail.content.text).toBe('ab'.repeat(50_000));
    expect(mail.content.sender).toHaveLength(1_000);
    expect(mail.content.sender).toMatch(/^x ?yz+$/);
  });

  it('is not cut in the middle of a character, and has no half ones', () => {
    const { mails } = told({ ...READ, text: `\ud800${'a'.repeat(99_998)}👩` }, END);
    const [mail] = mails.get(0) ?? [];
    expect(mail).toMatchObject({ content: { text: `\ufffd${'a'.repeat(99_998)}`, isCut: true } });
  });

  it.each([
    ['nothing at the end', [READ]],
    ['an end without a reason', [READ, { missing: [], failure: 'marker' }]],
    ['an end with an unknown reason', [READ, { missing: [], failure: { kind: 'marker' } }]],
  ])('keeps what was found, and says that it stopped, with %s', (_, lines) => {
    const { mails, look } = told(...lines);
    expect(mails.size).toBe(1);
    expect(look.stopped).toMatchObject({ problem: 'mailbox-not-read' });
    expect(JSON.stringify(look)).not.toContain('marker');
  });

  it('gives the name of an error only when it is one', () => {
    const codeOf = (error: unknown): unknown =>
      told({ ...END, failure: { kind: 'other', error } }).look.stopped?.code;
    expect(codeOf('MemoryError')).toBe('MemoryError');
    for (const odd of ['zoe@example.org', 'a b', 'a'.repeat(41), 7, null]) {
      expect(codeOf(odd)).toBeUndefined();
    }
  });

  it('names the mails at which it stopped, if they are some that were asked for', () => {
    const failure = { kind: 'lost', number: null };
    const atOf = (at: unknown): unknown => told({ ...END, failure, at }).look.stopped?.at;
    expect(atOf([1])).toEqual(['<2@example.net>']);
    expect(atOf([7, 'length', 0])).toEqual(['<1@example.net>']);
    for (const odd of [[], [2], 1, 'marker', null, undefined]) expect(atOf(odd)).toBeUndefined();
    expect(told({ ...END, at: [1] }).look).toEqual({ foldersNotFound: [] });
  });

  it('can be no JSON at all', () => {
    expect(toldBy('marker {\n[]\nnull', asked)).toMatchObject({
      look: { stopped: { problem: 'mailbox-not-read' } },
    });
  });
});

describe('[untrusted-content] the id of a mail that a stranger chose', () => {
  it.each(['<1@example.net>', 'no brackets', `sha256:${'0a'.repeat(32)}`, '<"a\\"b"@x>', 'x'])(
    'can be looked for: %s',
    (id) => {
      expect(canBeLookedFor(id)).toBe(true);
    },
  );

  it.each(['', ' ', '<a\r\nb>', '<a\tb>', '<a\0>', '<ä@x>', ' <a>', '<a> ', 'a'.repeat(901)])(
    'cannot be looked for: %j',
    (id) => {
      expect(canBeLookedFor(id)).toBe(false);
    },
  );
});
