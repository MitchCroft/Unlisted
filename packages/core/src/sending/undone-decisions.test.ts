import { describe, expect, it } from 'vitest';
import { asJobId, asRequestRef } from '../ids.js';
import {
  isAbout,
  listVersionShown,
  undoneDecisions,
  type StoredActJob,
} from './undone-decisions.js';
import { testHash } from '@unlisted/testing';

const [ONE, TWO] = [asRequestRef('req-00000001'), asRequestRef('req-00000002')];
const PRINT = 'a'.repeat(64);
let count = 0;
const job = (state: string, about: unknown): StoredActJob => {
  count += 1;
  return { id: asJobId(`job-${String(count)}`), state, arguments: about };
};
const about = (action: string, ...letters: readonly string[]) => ({
  ...{ action, letters },
  shown: letters.map(() => PRINT),
});

const REPLY = '00000006-0000-4000-8000-000000000001';

describe('[review-approve] [manual-send] what somebody decided about letters, and no job got done', () => {
  it('is about each letter of a job that failed, whatever it was told to do', () => {
    const marked = job('failed', about('mark-sent', ONE, `${TWO}:reminder`));
    const aside = job('failed', about('set-aside', ONE));
    expect(undoneDecisions([marked, aside])).toEqual([
      { jobId: marked.id, action: 'mark-sent', letter: { ref: ONE } },
      { jobId: marked.id, action: 'mark-sent', letter: { ref: TWO, followUp: 'reminder' } },
      { jobId: aside.id, action: 'set-aside', letter: { ref: ONE } },
    ]);
  });

  it('is over once a later job has done one of the two, and not before', () => {
    const failed = job('failed', about('mark-sent', ONE, TWO));
    const done = job('done', about('set-aside', ONE));
    expect(undoneDecisions([failed, done]).map(({ letter }) => letter)).toEqual([{ ref: TWO }]);
    expect(undoneDecisions([done, failed])).toHaveLength(2);
    // Another letter of the same request is another matter.
    const other = job('done', about('mark-sent', `${ONE}:reminder`));
    expect(undoneDecisions([failed, other])).toHaveLength(2);
  });

  it('is nothing of a job that waits or runs, of what went, and of a form that was reported', () => {
    expect(
      undoneDecisions([
        job('queued', about('mark-sent', ONE)),
        job('running', about('set-aside', ONE)),
        job('failed', { action: 'mark-sent' }),
        job('failed', { ...about('report-form', ONE), problem: 'broken' }),
        job('failed', { action: 'decline-details', letters: [ONE], reply: REPLY }),
      ]),
    ).toEqual([]);
  });

  it('has the letter that somebody said they had sent when they pasted its answer', () => {
    const one = job('failed', about('add-reply', ONE));
    const without = job('failed', { action: 'add-reply' });
    expect(undoneDecisions([one, without])).toEqual([
      { jobId: one.id, action: 'mark-sent', letter: { ref: ONE } },
    ]);
  });

  it('can be about any letter when it cannot be read, so it counts as "I sent this myself"', () => {
    for (const damaged of [undefined, 'marker', [], {}, about('mark-sent', 'marker'), { a: 1 }]) {
      const one = job('failed', damaged);
      const [decision, ...others] = undoneDecisions([one]);
      expect(decision).toEqual({ jobId: one.id, action: 'mark-sent', letter: undefined });
      expect(others).toEqual([]);
      if (decision !== undefined) expect(isAbout(decision, { ref: TWO })).toBe(true);
    }
    // A job that was done has left nothing.
    expect(undoneDecisions([job('done', undefined)])).toEqual([]);
    expect(undoneDecisions([job('marker', about('mark-sent', ONE))])).toHaveLength(1);
  });

  it('gives the list that a page shows another version, as long as one of the letters waits', () => {
    const [decision] = undoneDecisions([job('failed', about('set-aside', ONE))]);
    if (decision === undefined) throw new Error('No decision');
    const version = (undone: Parameters<typeof listVersionShown>[1], stored = 'list') =>
      listVersionShown(stored, undone, testHash);
    const shown = version([decision]);
    expect(version([])).toBe('list');
    expect(shown).toMatch(/^list\.[0-9a-f]{32}$/);
    expect(version([decision, decision])).toBe(shown);
    expect(version([{ ...decision, jobId: asJobId('another') }])).not.toBe(shown);
    // Nothing is stored under an empty one, so nothing can be approved with it.
    expect(version([decision], '')).toBe('');
  });
});
