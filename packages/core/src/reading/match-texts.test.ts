import { describe, expect, it } from 'vitest';
import { asRequestRef } from '../ids.js';
import type { FoundMail, NotReadBecause } from '../ports/reply-text-reader.js';
import { asReplyId } from '../replies/reply.js';
import {
  isOfCompany,
  matchTexts,
  MOST_TEXTS_OF_A_REQUEST,
  type MailWithText,
  type ToMatch,
} from './match-texts.js';

const ALPHA = asRequestRef('req-0000000a');
const BRAVO = asRequestRef('req-0000000b');
const from = (name: string) => ({
  address: `privacy@${name}.example.org`,
  domains: [`${name}.example.org`, 'platform.example.net'],
});
const REQUESTS = [
  { ref: ALPHA, answersFrom: from('alpha') },
  { ref: BRAVO, answersFrom: from('bravo') },
];

let number = 0;
function mail(mailId: string, more: Partial<MailWithText> = {}): MailWithText {
  number += 1;
  return {
    mailId,
    withThisId: 1,
    outcome: 'read',
    ref: ALPHA,
    receivedAt: undefined,
    place: [0, number],
    senderAddress: 'privacy@alpha.example.org',
    content: { sender: '', subject: mailId, text: '', isCut: false, hasAttachments: false },
    ...more,
  };
}
const notRead = (mailId: string, because: NotReadBecause, ref = ALPHA): FoundMail => ({
  ...{ mailId, withThisId: 1, outcome: 'not-read', because, ref },
});

/** Replies of Alpha that wait, and these mails. Gives `reply: mail` for each text. */
function match(replies: number, found: readonly FoundMail[], more: Partial<ToMatch> = {}) {
  const { done, texts, tried, ...others } = matchTexts({
    waiting: Array.from({ length: replies }, (_, index) => ({
      ...{ id: asReplyId(`r${String(index + 1)}`), ref: ALPHA, place: index + 3 },
    })),
    found,
    requests: REQUESTS,
    unconfirmed: new Set(),
    cameBack: new Map(),
    isAll: true,
    ...more,
  });
  return {
    ...others,
    ...{ done: [...done].sort(), tried: [...tried].sort() },
    texts: texts.map(({ id, mail: its }) => `${id}: ${its.mailId}`),
  };
}

describe('[replies] [reply-text] which text belongs to which reply', () => {
  it('goes by the order in which upstream reads the mail, and not by the ids', () => {
    const [first, second, third] = [
      mail('z', { place: [0, 9] }),
      mail('a', { place: [0, 10] }),
      mail('m', { place: [1, 1] }),
    ];
    expect(match(3, [third, second, first])).toMatchObject({
      texts: ['r1: z', 'r2: a', 'r3: m'],
      done: ['a', 'm', 'z'],
      tried: [],
    });
  });

  it('leaves out what a stranger wrote who names the request', () => {
    const stranger = mail('x', { senderAddress: 'privacy@alpha.example.org.evil.example.net' });
    expect(match(1, [stranger, mail('a')])).toMatchObject({ texts: ['r1: a'], sameId: [] });
    expect(match(1, [stranger])).toMatchObject({ texts: [], done: ['x'] });
  });

  it.each<[string, number, readonly FoundMail[], Partial<ToMatch>]>([
    ['there is one mail more than replies', 1, [mail('a'), mail('b')], {}],
    ['there is one less', 2, [mail('a')], {}],
    ['another mail names the request', 1, [mail('a'), notRead('b', 'only-in-text')], {}],
    [
      'upstream named a mail that changed nothing',
      1,
      [mail('a')],
      { unconfirmed: new Set([ALPHA]) },
    ],
    ['two mails have one id', 1, [mail('a', { withThisId: 2 })], {}],
    ['nobody can tell which came first', 2, [mail('a'), withoutPlace(mail('b'))], {}],
    ['nobody knows from where the company writes', 1, [mail('a')], { requests: [{ ref: ALPHA }] }],
  ])('gives none when %s', (_what, replies, found, more) => {
    const ids = [...new Set(found.map(({ mailId }) => mailId))].sort();
    expect(match(replies, found, more)).toMatchObject({ texts: [], done: ids, tried: [] });
    // While other mails are left, these are needed again.
    const later = match(replies, found, { ...more, isAll: false });
    expect(later).toMatchObject({ texts: [], done: [], tried: ids });
  });

  it('takes one unread mail for each letter that came back', () => {
    const found = [mail('a'), notRead('b', 'only-in-text')];
    expect(match(1, found, { cameBack: new Map([[ALPHA, 1]]) }).texts).toEqual(['r1: a']);
  });

  it('keeps the requests apart, and is done with mail about nothing that waits', () => {
    const bravo = mail('b', { ref: BRAVO, senderAddress: 'privacy@bravo.example.org' });
    const other: FoundMail = {
      ...{ mailId: 'o', withThisId: 1, outcome: 'not-read', because: 'names-no-request' },
    };
    expect(match(1, [bravo, other, mail('a')], { isAll: false })).toMatchObject({
      texts: ['r1: a'],
      done: ['a', 'b', 'o'],
      tried: [],
    });
  });

  it('says of which mail there is another one with the same id', () => {
    expect(match(1, [mail('a', { withThisId: 2 })]).sameId.map(({ mailId }) => mailId)).toEqual([
      'a',
    ]);
  });

  it('[abuse-limits] gives only the newest of very many', () => {
    const many = MOST_TEXTS_OF_A_REQUEST + 2;
    const found = Array.from({ length: many }, (_, index) => mail(`m${String(index + 1)}`));
    const { hadMore, texts } = match(many, found);
    expect(texts).toHaveLength(MOST_TEXTS_OF_A_REQUEST);
    expect([hadMore, texts[0]]).toEqual([true, 'r3: m3']);
  });
});

function withoutPlace({ place: _, ...rest }: MailWithText): MailWithText {
  return rest;
}

describe('[replies] whether a sender is one of the company', () => {
  it.each([
    ['privacy@alpha.example.org', true],
    ['x@mail.alpha.example.org', true],
    ['notice@platform.example.net', true],
    ['x@notalpha.example.org', false],
    ['x@example.org', false],
    ['mailer-daemon@alpha.example.org', false],
    ['postmaster@alpha.example.org', false],
    ['@alpha.example.org', false],
    ['alpha.example.org', false],
    ['', false],
  ])('%s: %s', (address, expected) => {
    expect(isOfCompany(address, from('alpha'))).toBe(expected);
    expect(isOfCompany(address, undefined)).toBe(false);
  });

  it('is so for the address itself, also where anybody can have one', () => {
    const its = { address: 'alpha.privacy@mail.example.net', domains: [] };
    expect(isOfCompany('alpha.privacy@mail.example.net', its)).toBe(true);
    expect(isOfCompany('somebody@mail.example.net', its)).toBe(false);
  });
});
