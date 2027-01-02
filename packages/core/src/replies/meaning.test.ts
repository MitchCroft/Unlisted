import { describe, expect, it } from 'vitest';
import { asAccountId, asRequestRef } from '../ids.js';
import { standingOf, type AnswerInTurn, type MeaningWord } from './meaning.js';
import { asReplyId } from './reply.js';

const AT = new Date('2026-12-31T12:00:00Z');
const by = asAccountId('account-1');
const say = (meaning: MeaningWord) => ({ meaning, by, at: AT });

/** In the order in which the app stored them. */
type Answer = readonly [kind: string | undefined, said?: AnswerInTurn['said']];
const standing = (...answers: readonly Answer[]) =>
  standingOf(
    answers.map(([kind, said], number) => ({
      ...{ id: asReplyId(`reply-${String(number)}`), ref: asRequestRef('req-00000001') },
      ...{ kind, number, said },
    })),
  );
const why = (...answers: readonly Answer[]) => standing(...answers).keptBack?.reason;

describe('[reply-classes] what somebody said that an answer means', () => {
  it('keeps reminders back after an end and after a no, and not after a question', () => {
    expect(why(['unclear', say('deleted')])).toBe('said');
    expect(why(['unclear', say('nothing')])).toBe('said');
    expect(why(['unclear', say('refused')])).toBe('said');
    expect(why(['unclear', say('details')])).toBeUndefined();
    expect(why(['unclear', say('not-sure')])).toBeUndefined();
    expect(why(['unclear'])).toBeUndefined();
    expect(why()).toBeUndefined();
  });

  it('says since when, and who said what about the newest answer', () => {
    expect(standing(['unclear', say('deleted')])).toEqual({
      last: { id: 'reply-0', isClear: false, said: say('deleted') },
      keptBack: { reason: 'said', since: AT },
    });
    expect(standing(['unclear', say('not-sure')]).last).toEqual({ id: 'reply-0', isClear: false });
  });

  it('ends with any newer answer that the app can tell the meaning of', () => {
    const wants = { refused: 'refused', wants_id: 'more', wants_details: 'more' };
    for (const [kind, its] of [
      ...['done', 'no_record', 'use_form'].map((kind) => [kind, undefined] as const),
      ...Object.entries(wants),
    ]) {
      const now = standing(['unclear', say('deleted')], [kind]);
      expect([kind, now.keptBack, now.last]).toEqual([
        kind,
        undefined,
        { id: 'reply-1', isClear: true, ...(its === undefined ? {} : { wants: its }) },
      ]);
    }
  });

  it('stays after a receipt, a mail that came back and a link to open', () => {
    for (const kind of ['received', 'bounced', 'click_link']) {
      const now = standing(['unclear', say('refused')], [kind]);
      expect([kind, now.keptBack?.reason, now.last?.id]).toEqual([kind, 'said', 'reply-0']);
    }
  });

  it('asks again about another unclear answer, and lets no reminder go until somebody says', () => {
    const now = standing(['unclear', say('deleted')], ['unclear']);
    expect(now).toEqual({
      last: { id: 'reply-1', isClear: false },
      keptBack: { reason: 'said', since: AT },
    });
    expect(why(['unclear', say('deleted')], ['unclear', say('details')])).toBeUndefined();
    expect(why(['unclear', say('deleted')], ['unclear', say('not-sure')])).toBeUndefined();
    expect(why(['unclear', say('details')], ['unclear'])).toBeUndefined();
  });

  it('goes by the order in which the app stored them, however they are given', () => {
    const inOrder: AnswerInTurn[] = [say('deleted'), undefined].map((said, number) => ({
      ...{ id: asReplyId(`reply-${String(number)}`), ref: asRequestRef('req-00000001') },
      ...{ kind: number === 0 ? 'unclear' : 'refused', number, said },
    }));
    expect(standingOf([...inOrder].reverse())).toEqual(standingOf(inOrder));
  });

  it('keeps the reminder back when nobody can tell any more what was said', () => {
    expect(why(['unclear', 'damaged'])).toBe('unclear');
    expect(standing(['unclear', 'damaged']).last).toEqual({ id: 'reply-0', isClear: false });
    // The kind is damaged, or the app of another version wrote it. Nobody said anything about such a one.
    expect(why([undefined, say('deleted')])).toBe('said');
    expect(why(['done', say('deleted')])).toBe('said');
    expect(why(['unclear', say('deleted')], [undefined])).toBe('said');
  });
});
