import { describe, expect, it } from 'vitest';
import { asAccountId, asJobId, asRequestRef } from '../ids.js';
import { MEANING_WORDS, type MeaningWord } from './meaning.js';
import { asReplyId } from './reply.js';
import {
  decideMeaning,
  isFor,
  isLastSaid,
  isRequestOpen,
  isTellingAbout,
  whyNoAnswer,
  type BeforeMeaning,
  type MeaningToSave,
} from './say-meaning.js';

const AT = new Date('2026-12-31T12:00:00Z');
const by = asAccountId('account-1');
const ref = asRequestRef('req-00000001');
const replyId = asReplyId('reply-1');
const say = (meaning: MeaningWord) => ({ meaning, by, at: AT });

const before = (more: Partial<BeforeMeaning> = {}): BeforeMeaning => ({
  isPersonThere: true,
  reply: { said: undefined, text: 'Your request was handled.' },
  last: { id: replyId, isClear: false },
  listVersion: 'list-1',
  send: undefined,
  inDoubt: [],
  isActing: false,
  ...more,
});
const press = (more: Partial<MeaningToSave> = {}): MeaningToSave => ({
  ...{ replyId, ref, meaning: 'deleted', by, at: AT },
  seen: { meaning: undefined, text: 'Your request was handled.', listVersion: 'list-1' },
  ...more,
});
const act = {
  about: { action: 'decline-details' as const, letters: [ref], reply: replyId },
  job: { id: asJobId('job-1'), requestedBy: by, createdAt: AT },
};
const result = (...given: Parameters<typeof decideMeaning>) => decideMeaning(...given).result;

describe('[reply-classes] whether what somebody says about an answer counts', () => {
  it('counts for the answer as it was on their screen', () => {
    expect(decideMeaning(before(), press())).toEqual({ result: 'said', endsSend: false });
  });

  it('counts for no answer that they did not see', () => {
    const newer = { id: asReplyId('reply-2'), isClear: true };
    expect(result(before({ last: newer }), press())).toBe('newer-answer');
    expect(result(before({ last: { ...newer, isClear: false } }), press())).toBe('newer-answer');
    expect(result(before({ last: undefined }), press())).toBe('newer-answer');
    expect(result(before({ last: { id: replyId, isClear: true } }), press())).toBe('is-clear');
    const other = { said: undefined, text: 'Other words.' };
    expect(result(before({ reply: other }), press())).toBe('look-again');
    expect(result(before({ reply: undefined }), press())).toBe('no-such-reply');
    expect(result(before({ isPersonThere: false }), press())).toBe('no-such-person');
  });

  it('counts for nothing when somebody else said something meanwhile, or the letters changed', () => {
    const text = 'Your request was handled.';
    const said = { said: say('refused'), text };
    expect(result(before({ reply: said }), press())).toBe('look-again');
    expect(result(before({ reply: said }), press({ meaning: 'refused' }))).toBe('look-again');
    expect(result(before({ listVersion: 'list-2' }), press())).toBe('look-again');
    const seen = { meaning: 'refused' as const, text, listVersion: 'list-1' };
    expect(result(before({ reply: said }), press({ seen }))).toBe('said');
  });

  it('changes nothing when it counts already, and has the removal tool asked again', () => {
    const text = 'Your request was handled.';
    const reply = { said: say('details'), text };
    const seen = { meaning: 'details' as const, text, listVersion: 'list-1' };
    expect(result(before({ reply }), press({ meaning: 'details', seen }))).toBe('same');
    expect(result(before({ reply }), press({ meaning: 'details', seen, act }))).toBe('same');
    const doubt = before({ reply, inDoubt: ['open'] });
    expect(result(doubt, press({ meaning: 'details', seen, act }))).toBe('open-question');
  });

  it('can be said again when what was said is damaged', () => {
    const reply = { said: 'damaged' as const, text: 'Your request was handled.' };
    expect(result(before({ reply }), press())).toBe('said');
  });

  it('ends a send that has not begun and has a letter for this request, and no other', () => {
    const send = { isAtWork: false, hasItsLetter: true };
    expect(decideMeaning(before({ send }), press())).toEqual({ result: 'said', endsSend: true });
    const other = { ...send, hasItsLetter: false };
    expect(decideMeaning(before({ send: other }), press()).endsSend).toBe(false);
  });

  it('waits while the job for a letter of this request is at work, or the tool has something to do', () => {
    const send = { isAtWork: true, hasItsLetter: true };
    expect(result(before({ send }), press())).toBe('on-their-way');
    const other = { ...send, hasItsLetter: false };
    expect(result(before({ send: other }), press())).toBe('said');
    expect(result(before({ send: other }), press({ act }))).toBe('on-their-way');
    expect(result(before({ isActing: true }), press())).toBe('still-telling');
  });

  it('gives the tool nothing to do while nobody knows what became of a letter', () => {
    expect(result(before({ inDoubt: ['open', 'to-mark'] }), press({ act }))).toBe('open-question');
    expect(result(before({ inDoubt: ['to-mark'] }), press({ act }))).toBe('still-telling');
    // It keeps reminders back all the same.
    expect(result(before({ inDoubt: ['open'] }), press())).toBe('said');
  });
});

describe('[reply-classes] whether the removal tool is asked for its answer that declines', () => {
  const request = { via: 'email', state: 'answered', sentAt: AT, bouncedTo: undefined } as const;

  it('is for a request that went by mail, and that the company can still answer', () => {
    for (const state of ['sent', 'acknowledged', 'answered'] as const) {
      expect(whyNoAnswer({ ...request, state }, [])).toBeUndefined();
    }
    for (const state of ['draft', 'form', 'form_followup', 'suppressed', 'done'] as const) {
      expect(whyNoAnswer({ ...request, state }, [])).toBe('not-by-mail');
    }
    expect(whyNoAnswer({ ...request, via: 'form' }, [])).toBe('not-by-mail');
    expect(whyNoAnswer({ ...request, sentAt: undefined }, [])).toBe('not-by-mail');
  });

  it('is not while another letter waits, except for a reminder that the tool takes out itself', () => {
    expect(whyNoAnswer(request, [{ kind: 'answer' }])).toBe('another-waits');
    expect(whyNoAnswer(request, [{ kind: 'final-notice' }])).toBe('another-waits');
    expect(whyNoAnswer(request, [{ kind: 'reminder' }])).toBeUndefined();
  });

  it('is not without an address that works, because that would put the request on hold', () => {
    const bouncedTo = 'privacy@broker.example.org';
    expect(whyNoAnswer({ ...request, bouncedTo }, [])).toBe('no-address');
  });

  it('is not for a company that the tool writes nothing more to, whatever else is so', () => {
    for (const more of [
      { noLongerHandled: 'left-out' },
      { noLongerHandled: 'off-the-list' },
      { notCovered: true },
    ] as const) {
      expect(whyNoAnswer({ ...request, ...more }, [])).toBe('nothing-goes');
      expect(whyNoAnswer({ ...request, ...more }, [{ kind: 'answer' }])).toBe('nothing-goes');
    }
  });
});

describe('[reply-classes] what is asked around it', () => {
  it('takes every letter of an approval to this company for one, also when it was left out', () => {
    for (const part of ['send', 'set-aside', 'by-hand'] as const) {
      expect([{ ref, part }].some(isFor(ref))).toBe(true);
      expect([{ ref, part }].some(isFor(asRequestRef('req-00000002')))).toBe(false);
    }
  });

  it('is open only until the company has settled it, and only once it was sent', () => {
    for (const state of ['sent', 'answered', 'form_followup', 'suppressed'] as const) {
      expect(isRequestOpen({ state, sentAt: AT })).toBe(true);
      expect(isRequestOpen({ state, sentAt: undefined })).toBe(false);
    }
    for (const state of ['done', 'no_record', 'refused', 'id_wall', 'bounced', 'draft'] as const) {
      expect([state, isRequestOpen({ state, sentAt: AT })]).toEqual([state, false]);
    }
  });

  it('knows which job is about the request, and takes one that it cannot read for one', () => {
    expect(isTellingAbout([{ action: 'set-aside', letters: [`${ref}:reminder`] }], ref)).toBe(true);
    expect(isTellingAbout([{ action: 'mark-sent', letters: ['req-00000002'] }], ref)).toBe(false);
    expect(isTellingAbout([{ action: 'mark-sent' }], ref)).toBe(true);
    expect(isTellingAbout([null], ref)).toBe(true);
    expect(isTellingAbout([], ref)).toBe(false);
  });

  it('is still said only for the newest answer of its own request', () => {
    const answer = { id: replyId, ref, kind: 'unclear', number: 1, said: say('details') };
    expect(isLastSaid([answer], replyId, 'details')).toBe(true);
    for (const meaning of MEANING_WORDS.filter((each) => each !== 'details')) {
      expect(isLastSaid([answer], replyId, meaning)).toBe(false);
    }
    const newer = { ...answer, id: asReplyId('reply-2'), number: 2, said: undefined };
    expect(isLastSaid([answer, newer], replyId, 'details')).toBe(false);
    const elsewhere = { ...newer, ref: asRequestRef('req-00000002') };
    expect(isLastSaid([answer, elsewhere], replyId, 'details')).toBe(true);
    expect(isLastSaid([], replyId, 'details')).toBe(false);
  });
});
