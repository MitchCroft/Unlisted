import { describe, expect, it } from 'vitest';
import { asRequestRef } from '../ids.js';
import type { WaitingLetter } from '../ports/upstream.js';
import type { KeptLetter } from '../requests/request.js';
import { goneBefore } from './gone-before.js';

const LETTER: WaitingLetter = {
  ref: asRequestRef('ref-1'),
  kind: 'first-letter',
  brokerName: 'Company',
  to: 'privacy@company.example.org',
  subject: 'Request',
  text: 'Please delete it.',
  byHandOnly: false,
};
const { brokerName, kind, ref, text } = LETTER;
const KEPT: KeptLetter = { brokerName, kind, ref, text };

describe('[review-approve] letters that wait although they went already', () => {
  it('are those of the same request with the same text, whatever address they have now', () => {
    expect(goneBefore([LETTER], [KEPT])).toEqual([{ ref }]);
    expect(goneBefore([{ ...LETTER, to: 'new@company.example.org' }], [KEPT])).toEqual([{ ref }]);
    const answer = { ...LETTER, followUp: 'answer' } as const;
    expect(goneBefore([LETTER, answer], [{ ...KEPT, followUp: 'answer' }])).toEqual([
      { ref, followUp: 'answer' },
    ]);
  });

  it('are not those of another request, of another kind, or that say something else', () => {
    for (const other of [
      { ...KEPT, ref: asRequestRef('ref-2') },
      { ...KEPT, followUp: 'answer' },
      { ...KEPT, text: 'Please delete it now.' },
    ] as const) {
      expect(goneBefore([LETTER], [other])).toEqual([]);
    }
    expect(goneBefore([LETTER], [])).toEqual([]);
  });
});
