import {
  asJobId,
  asPersonId,
  asRequestRef,
  type Job,
  type SendingRepository,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { runAnswer } from './run-answer.js';
import { RunResults } from './run-results.js';

const ZOE = asPersonId('zoe');
const NOON = new Date('2026-12-31T12:00:00.000Z');
const job = (more: Partial<Job>): Job => ({
  id: asJobId('job-1'),
  personId: ZOE,
  kind: 'prepare',
  state: 'done',
  arguments: {},
  requestedBy: undefined,
  createdAt: NOON,
  startedAt: NOON,
  finishedAt: NOON,
  exitCode: 0,
  failure: undefined,
  ...more,
});

/** Something is stored for each job that somebody asks about. */
const results = new RunResults({
  events: {
    broughtBy: (_personId, _kind, ids) =>
      Promise.resolve(
        new Map(ids.map((id) => [id, { firstLetters: [asRequestRef('req-0000000a')] }])),
      ),
  },
  sendings: {
    findByJob: () =>
      Promise.resolve({ letters: [{ part: 'send', state: 'went' }] } as unknown as Awaited<
        ReturnType<SendingRepository['findByJob']>
      >),
  },
});

const STORED = [
  ['prepare', '1 new letter was written.'],
  ['send_approved', '1 letter went.'],
] as const;

// Two places look at this, and each has to hold without the other.
describe.each(STORED)('[job-cycle] a stored result of a job: %s', (kind, result) => {
  it('is told when the job is done', async () => {
    const it = job({ kind });
    expect([...(await results.of(ZOE, [it]))]).toEqual([[it.id, result]]);
    expect(runAnswer(it, undefined, result).outcome).toBe(result);
  });

  it.each([
    ['failed', job({ kind, state: 'failed', exitCode: 1, failure: 'upstream' })],
    ['was cut off', job({ kind, state: 'failed', exitCode: undefined, failure: 'cut-off' })],
  ])('is not looked up when it %s', async (_case, ended) => {
    expect([...(await results.of(ZOE, [ended]))]).toEqual([]);
  });

  it.each([
    ['failed', 'upstream', /fail|not work|wrong/i],
    ['was cut off', 'cut-off', /^This was cut off\./],
  ] as const)('does not take the place of the reason when it %s', (_case, failure, reason) => {
    const { outcome } = runAnswer(job({ kind, state: 'failed', failure }), undefined, result);
    expect(outcome).toMatch(reason);
    expect(outcome).not.toContain(result);
  });
});
