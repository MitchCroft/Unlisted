import { HELD, RecordingLogger, sendingWorld, testHash } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId, asRequestRef } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { Job } from '../jobs/job.js';
import {
  UpstreamError,
  type FormProblem,
  type UpstreamRequest,
  type WaitingLetter,
} from '../ports/upstream.js';
import { asReplyId } from '../replies/reply.js';
import { ActOnLetters, type ActOnLettersParts } from './act-on-letters.js';

const { NOW, letter, owner, world, zoe } = sendingWorld;
const REF = asRequestRef('req-00000001');
const REPLY = '00000006-0000-4000-8000-000000000001';
const ABOUT: JobArguments = { action: 'decline-details', letters: [REF], reply: REPLY };
const DECLINE = letter(1, { kind: 'answer', followUp: 'answer-form_details' });
const REMINDER = letter(1, { kind: 'reminder', followUp: 'reminder' });
const ANSWERS_FROM = {
  address: 'privacy@broker.example.org',
  ownDomains: ['broker.example.org'],
  domains: ['broker.example.org'],
};
const request: UpstreamRequest = {
  ...{ ref: REF, brokerKey: 'broker-1', brokerName: 'Broker 1', ownPhoneCompany: false },
  ...{ state: 'answered', via: 'email', sentAt: NOW, answersFrom: ANSWERS_FROM },
  ...{ answer: 'not_sent', reminder: 'not_written', log: [], sendRefused: false },
};

interface Given {
  readonly more?: Partial<UpstreamRequest>;
  readonly waiting?: readonly WaitingLetter[];
  readonly about?: JobArguments;
  readonly isStillSaid?: boolean;
  readonly confirm?: boolean;
  readonly reportForm?: () => Promise<void>;
}

/** Runs the job, and gives what the removal tool was asked and in which order. */
async function run({
  more = {},
  waiting = [],
  about = ABOUT,
  isStillSaid = true,
  confirm = true,
  reportForm = () => Promise.resolve(),
}: Given = {}) {
  const { access, audit, ids, requests, sendings } = await world();
  const logger = new RecordingLogger();
  const steps: string[] = [];
  const no = () => Promise.reject(new Error('Nothing else is asked'));
  const parts: ActOnLettersParts = {
    ...{ access, audit, hash: testHash, ids, logger, requests, answers: { run: no } },
    sendings: {
      listInDoubt: (personId) => sendings.listInDoubt(personId),
      isStillSaid: (personId, reply, meaning) => {
        expect([personId, reply, meaning]).toEqual([zoe, asReplyId(REPLY), 'details']);
        steps.push('still said?');
        return Promise.resolve(isStillSaid);
      },
    },
    gateway: {
      ...{ setAside: no, markSent: no },
      readRecord: () =>
        Promise.resolve({
          ...{ fingerprint: 'record-1', mailRead: [], waiting },
          requests: [{ ...request, ...more }],
        }),
      reportForm: (personId, ref, problem: FormProblem) => {
        expect(personId).toBe(zoe);
        steps.push(`${ref} ${problem}`);
        return reportForm();
      },
    },
  };
  const job: Job = {
    ...{ id: asJobId('act-1'), personId: zoe, kind: 'act', state: 'running', arguments: about },
    ...{ requestedBy: owner.accountId, createdAt: NOW },
  } as Job;
  const result = await new ActOnLetters(parts).run(job, {
    ...HELD,
    confirm: () => Promise.resolve(confirm),
  });
  return { result, steps, logger };
}
const ASKED = ['still said?', `${REF} asks-for-more`];
const NOT_WRITTEN = { outcome: 'failed', failure: 'no-answer-written' };

describe('[reply-classes] the answer that declines to give more details', () => {
  it('is asked for once, right after looking whether somebody still says so', async () => {
    const { result, steps } = await run();
    expect([result, steps]).toEqual([{ outcome: 'done' }, ASKED]);
    // The removal tool takes this one out by itself.
    expect((await run({ waiting: [REMINDER] })).steps).toEqual(ASKED);
  });

  it('is not asked for when somebody has said something else, or a newer answer came', async () => {
    const { result, steps } = await run({ isStillSaid: false });
    expect([result, steps]).toEqual([{ outcome: 'done' }, ['still said?']]);
  });

  it('is not written twice when it waits already', async () => {
    const { result, steps } = await run({ waiting: [DECLINE] });
    expect([result, steps]).toEqual([{ outcome: 'done' }, []]);
  });

  it.each([
    ['another letter waits', { waiting: [letter(1, { kind: 'answer', followUp: 'answer-x' })] }],
    ['no address is known', { more: { answersFrom: undefined } }],
    ['its address does not work', { more: { bouncedTo: 'old@broker.example.org' } }],
    ['it went through a form', { more: { via: 'form' } }],
    ['the company has settled it', { more: { state: 'done' } }],
    ['it never went', { more: { sentAt: undefined } }],
  ] as readonly (readonly [string, Given])[])(
    'is not asked for when %s, and the job says so',
    async (_name, given) => {
      const { logger, result, steps } = await run(given);
      expect([result, steps]).toEqual([NOT_WRITTEN, []]);
      expect(logger.entries).toMatchObject([
        { level: 'warn', message: 'The removal tool was not asked for an answer that declines' },
      ]);
    },
  );

  it('[failure-contract] is not there when the removal tool refuses, and the log says so without a text', async () => {
    const refused = new UpstreamError('refused', 'It said no');
    const { logger, result } = await run({ reportForm: () => Promise.reject(refused) });
    expect(result).toEqual(NOT_WRITTEN);
    expect(logger.entries).toMatchObject([
      { level: 'warn', message: 'The removal tool wrote no answer that declines' },
    ]);
    const broken = new UpstreamError('no-sandbox', 'It cannot start');
    await expect(run({ reportForm: () => Promise.reject(broken) })).rejects.toBe(broken);
  });

  it('is not asked for by a job that has lost its turn or does not say about what', async () => {
    expect((await run({ confirm: false })).steps).toEqual([]);
    for (const about of [
      { action: 'decline-details', letters: [REF] },
      { action: 'decline-details', reply: REPLY },
      { ...ABOUT, letters: [REF, 'req-00000002'] },
    ] as const) {
      const { result, steps } = await run({ about });
      expect([result, steps]).toEqual([{ outcome: 'failed', failure: 'not-started' }, []]);
    }
    const { result, steps } = await run({ about: { ...ABOUT, letters: ['req-00000002'] } });
    expect([result.failure, steps]).toEqual(['letters-changed', []]);
  });
});
