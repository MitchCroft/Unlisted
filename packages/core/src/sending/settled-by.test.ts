import { describe, expect, it } from 'vitest';
import { asJobId, asSendId } from '../ids.js';
import { record, ref, sent } from '../requests/test-support.js';
import { settledBy } from './changes.js';
import type { LetterInDoubt } from './sending.js';

const TEXT = 'Dear alpha, delete my data.';
const ASKED: LetterInDoubt = {
  ...{ sendId: asSendId('send-1'), jobId: asJobId('job-1'), ref: ref('alpha') },
  ...{ kind: 'first-letter', brokerName: 'Broker alpha', fingerprint: 'print' },
  ...{ state: 'cannot-tell', isWithFirst: false },
  letter: { to: 'dpo@alpha.example.org', subject: 'Privacy request alpha', text: TEXT },
};

describe('[review-approve] a letter of which nobody knows whether it went', () => {
  it('is no question any more when the record says that it went', () => {
    expect(settledBy(record([sent('alpha')]), [ASKED])).toMatchObject([{ state: 'went' }]);
  });

  it('stays a question when upstream may only have taken it for sent', () => {
    const taken = sent('alpha', { perhapsNotSent: { line: 1, day: '2026-12-01' } });
    expect(settledBy(record([taken]), [ASKED])).toEqual([]);
    // Somebody has said since that it went, and that counts.
    const said = { ...ASKED, state: 'to-mark' } as const;
    expect(settledBy(record([taken]), [said])).toMatchObject([{ state: 'went' }]);
  });
});
