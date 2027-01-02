import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { fingerprintOf } from '../sending/fingerprints.js';
import { countedAsSent, type AnsweredLetter } from './counted-as-sent.js';
import type { KeptLetter, KnownRequest } from './request.js';
import { ref, waits } from './test-support.js';

const hash = { sha256: (text: string) => createHash('sha256').update(text).digest('hex') };
const AT = new Date('2026-12-01T09:30:00Z');

const letter = (more: Partial<KeptLetter> = {}): KeptLetter => {
  const { byHandOnly: _, ...kept } = waits('alpha');
  return { ...kept, ...more };
};
const FIRST = letter();
const REMINDER = letter({ followUp: 'reminder', kind: 'reminder', text: 'Where is my answer?' });

const answer = (about: KeptLetter, said: string): AnsweredLetter => ({
  ref: about.ref,
  ...(about.followUp === undefined ? {} : { followUp: about.followUp }),
  brokerName: about.brokerName,
  fingerprint: fingerprintOf({ to: '', subject: '', ...about, byHandOnly: false }, hash),
  said,
});
type Request = Pick<
  KnownRequest,
  'ref' | 'state' | 'via' | 'reminder' | 'lastLetterId' | 'bouncedTo'
>;
const request = (more: Partial<Request> = {}): Request => ({
  ref: ref('alpha'),
  state: 'sent',
  via: 'email',
  reminder: 'not_written',
  lastLetterId: '<1@example.org>',
  ...more,
});
const found = (
  sent: readonly KeptLetter[],
  answered: readonly AnsweredLetter[],
  { replies = [], ...more }: Partial<Request> & { readonly replies?: readonly string[] } = {},
) => {
  const { letters, requests } = countedAsSent(
    {
      requests: [request(more)],
      sent,
      answered,
      replies: replies.map((kind) => ({ ref: ref('alpha'), kind })),
    },
    hash,
  );
  return { counted: sent.map((each) => letters.has(each)), request: requests.get(ref('alpha')) };
};

describe('[review-approve] which letter only counts as sent', () => {
  it('is one of which somebody said that it counts, and not one that went', () => {
    expect(found([FIRST], [answer(FIRST, 'count-as-sent')]).counted).toEqual([true]);
    expect(found([FIRST], [answer(FIRST, 'went')]).counted).toEqual([false]);
    expect(found([letter({ sentAt: AT })], []).counted).toEqual([false]);
  });

  it('is told apart from the reminder and the answer to the same company', () => {
    const reply = letter({ followUp: 'answer-wants_id', kind: 'answer', sentAt: AT });
    const sent = [letter({ sentAt: AT }), reply, REMINDER];
    expect(found(sent, [answer(REMINDER, 'count-as-sent')]).counted).toEqual([false, false, true]);
  });

  it('is told apart from a letter that went to the same company before or after it', () => {
    const again = letter({ sentAt: AT });
    const elsewhere = letter({ to: 'other@alpha.example.org', sentAt: AT });
    const counted = [answer(FIRST, 'count-as-sent')];
    expect(found([FIRST, again], counted).counted).toEqual([true, false]);
    expect(found([again, FIRST], counted).counted).toEqual([false, true]);
    expect(found([FIRST, elsewhere], counted).counted).toEqual([true, false]);
  });

  it('is told apart from one without a time that went to another address', () => {
    const elsewhere = letter({ to: 'other@alpha.example.org' });
    const both = [answer(FIRST, 'count-as-sent'), answer(elsewhere, 'went')];
    expect(found([FIRST, elsewhere], both).counted).toEqual([true, false]);
    expect(found([elsewhere, FIRST], both).counted).toEqual([false, true]);
  });

  it('is any of them when nobody can tell which one it is, or what was said of it', () => {
    const both = [answer(FIRST, 'went'), answer(FIRST, 'count-as-sent')];
    expect(found([FIRST, { ...FIRST }], both).counted).toEqual([true, true]);
    // Saying "close it anyway" took the place of the first answer.
    expect(found([FIRST], [answer(FIRST, 'close-anyway')]).counted).toEqual([true]);
    expect(found([FIRST], [answer(FIRST, 'a word of a later version')]).counted).toEqual([true]);
  });

  it('is not one that waited again, and that upstream has mailed since', () => {
    const went = letter({ sentAt: AT });
    const answers = [answer(FIRST, 'send-again'), answer(FIRST, 'did-not-go')];
    expect(found([went], answers).counted).toEqual([false]);
    expect(found([FIRST], [answer(FIRST, 'cannot-tell')]).counted).toEqual([false]);
  });

  it('is found in a list that was written anew, where its address is not known', () => {
    const { to: _, ...rebuilt } = FIRST;
    expect(found([rebuilt], [answer(FIRST, 'count-as-sent')]).counted).toEqual([true]);
    expect(found([rebuilt], [answer(FIRST, 'went')]).counted).toEqual([false]);
    // That answer is about the other one.
    expect(found([rebuilt, FIRST], [answer(FIRST, 'count-as-sent')]).counted).toEqual([
      false,
      true,
    ]);
    expect(found([rebuilt], []).counted).toEqual([false]);
  });

  it('is one that upstream counts as sent and never mailed, without an answer in the database', () => {
    const { lastLetterId: _, ...marked } = request();
    const of = (each: Request) =>
      countedAsSent({ requests: [each], sent: [FIRST], answered: [], replies: [] }, hash);
    expect(of(marked).letters.has(FIRST)).toBe(true);
    expect(of(request()).letters.has(FIRST)).toBe(false);
  });

  it('is found among the letters of a request that upstream has forgotten', () => {
    const facts = { requests: [], sent: [FIRST], answered: [answer(FIRST, 'count-as-sent')] };
    const { letters, requests } = countedAsSent({ ...facts, replies: [] }, hash);
    expect([...letters]).toEqual([FIRST]);
    expect([...requests]).toEqual([]);
  });
});

describe('[review-approve] a request of which a letter only counts as sent', () => {
  const counted = [answer(FIRST, 'count-as-sent')];
  const reminded = { reminder: 'sent' } as const;

  it('has no letter that went for certain while that is its only one', () => {
    expect(found([FIRST], counted).request).toEqual({ isFirst: true, isOnly: true });
    expect(found([letter({ sentAt: AT })], []).request).toBeUndefined();
    expect(found([FIRST], [answer(FIRST, 'went')]).request).toBeUndefined();
  });

  it('has one once a reminder went, or the same letter went again', () => {
    const went = { ...REMINDER, sentAt: AT };
    expect(found([FIRST, went], counted, reminded).request).toEqual({ isFirst: true });
    const said = [...counted, answer(REMINDER, 'went')];
    expect(found([FIRST, REMINDER], said, reminded).request).toEqual({ isFirst: true });
    expect(found([FIRST, letter({ sentAt: AT })], counted).request).toEqual({});
  });

  it('has none when the reminder only counts as sent as well', () => {
    const both = [...counted, answer(REMINDER, 'count-as-sent')];
    expect(found([FIRST, REMINDER], both, reminded).request).toEqual({
      isFirst: true,
      isReminder: true,
      isOnly: true,
    });
  });

  it('has none when all that went for certain came back before the newest first letter', () => {
    const old = letter({ to: 'old@alpha.example.org', sentAt: AT });
    const cameBack = { isFirst: true, isOnly: true };
    const bouncedTo = 'old@alpha.example.org';
    expect(found([old, FIRST], counted, { bouncedTo }).request).toEqual(cameBack);
    expect(found([old, FIRST], counted, { replies: ['bounced'] }).request).toEqual(cameBack);
    // Nothing says that it came back, so the company can have it.
    expect(found([old, FIRST], counted).request).toEqual({ isFirst: true });
  });

  it('has one that went after one that came back', () => {
    const old = letter({ to: 'old@alpha.example.org', sentAt: AT });
    const bouncedTo = 'old@alpha.example.org';
    const went = { ...REMINDER, sentAt: AT };
    const withReminder = { ...reminded, bouncedTo };
    expect(found([old, FIRST, went], counted, withReminder).request).toEqual({ isFirst: true });
    const again = letter({ sentAt: AT });
    expect(found([FIRST, again], counted, { bouncedTo }).request).toEqual({});
  });

  it('knows when its newest answer counts as sent, and not when an older one does', () => {
    const reply = letter({ followUp: 'answer-wants_id', kind: 'answer', text: 'I am Zoe.' });
    const later = letter({ followUp: 'answer-wants_details', kind: 'answer', sentAt: AT });
    const first = letter({ sentAt: AT });
    const said = [answer(reply, 'count-as-sent')];
    const answered = { state: 'answered' };
    expect(found([first, reply], said, answered).request).toEqual({ isAnswer: true });
    expect(found([first, reply, later], said, answered).request).toEqual({});
  });

  it('knows when only the reminder counts as sent', () => {
    const sent = [letter({ sentAt: AT }), REMINDER];
    const answers = [answer(REMINDER, 'count-as-sent')];
    expect(found(sent, answers, reminded).request).toEqual({ isReminder: true });
  });

  it('is like any other once the company has answered, but not when the letter came back', () => {
    expect(found([FIRST], counted, { replies: ['received'] }).request).toEqual({ isFirst: true });
    expect(found([FIRST], counted, { state: 'acknowledged' }).request).toEqual({ isFirst: true });
    expect(found([FIRST], counted, { replies: ['bounced'] }).request?.isOnly).toBe(true);
  });

  it('is like any other when it went through the form of the company', () => {
    expect(found([FIRST], counted, { via: 'form' }).request).toEqual({ isFirst: true });
  });
});
