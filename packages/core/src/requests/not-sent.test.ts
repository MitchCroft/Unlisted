import {
  FakeClock,
  FakeRequestRepository,
  RecordingLogger,
  nothingInDoubt,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asJobId, asPersonId, asSendId, type JobId } from '../ids.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { RecordMark } from '../ports/request-repository.js';
import type { UpstreamRecord, UpstreamRequest } from '../ports/upstream.js';
import type { LetterInDoubt } from '../sending/sending.js';
import { RequestReadModel } from './read-model.js';
import { ref, record, replied, sent, waits, went } from './test-support.js';

const zoe = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const READING = asJobId('0c6d3b1e-5f0a-4b7e-9d53-00000000000a');
const BEFORE = asJobId('0c6d3b1e-5f0a-4b7e-9d53-00000000000b');
const START = new Date('2026-12-04T09:00:00Z');
const NEW_ADDRESS = 'dpo@alpha.example.org';
const LETTER = {
  to: NEW_ADDRESS,
  subject: 'Privacy request alpha',
  text: 'Dear alpha, delete my data.',
};

const job = (id: JobId, kind: JobKind, more: Partial<Job> = {}): Job => ({
  ...{ id, personId: zoe, kind, arguments: {}, requestedBy: asAccountId('account-owner') },
  ...{ state: 'running', createdAt: START, startedAt: START, finishedAt: undefined },
  ...{ exitCode: undefined, failure: undefined },
  ...more,
});

/** The letter went to the first address, and waits to go to another. */
const again = (): UpstreamRequest =>
  replied(sent('alpha'), ['moved'], { state: 'draft', sentLetter: 'unknown' });
const waiting = waits('alpha', { to: NEW_ADDRESS });
/** Another mail came. So upstream noted that the letter went, and then the reply. */
function taken(before: UpstreamRequest = again()): UpstreamRequest {
  const marked = went(before, 'first-letter', { byHand: true, state: 'sent' });
  return replied(marked, ['received'], {
    perhapsNotSent: { line: before.log.length, day: '2026-12-04', letter: LETTER },
  });
}

/** The record as the last job left it, and the app that reads it. */
async function world(first: UpstreamRecord = record([again()], [waiting], 'one')) {
  const repository = new FakeRequestRepository();
  const clock = new FakeClock(START);
  const jobs: Job[] = [];
  const state = { folder: first, inDoubt: [] as LetterInDoubt[] };
  /** As after a restart: nothing but what is stored is known. */
  const rebuild = (options: Parameters<RequestReadModel['rebuild']>[1] = {}) =>
    new RequestReadModel({
      gateway: { readRecord: () => Promise.resolve(state.folder) },
      repository,
      sendings: {
        ...nothingInDoubt,
        listInDoubt: () => Promise.resolve(state.inDoubt),
      },
      jobs: {
        find: (personId, id) =>
          Promise.resolve(jobs.find((each) => each.personId === personId && each.id === id)),
        listNewest: () => Promise.resolve([...jobs].reverse()),
      },
      clock,
      logger: new RecordingLogger(),
    }).rebuild(zoe, options);
  let mark: RecordMark = { kind: 'none' };
  const setMark = async (next: RecordMark) => {
    expect(await repository.replaceMark(zoe, mark, next)).toBe(true);
    mark = next;
  };
  await rebuild();
  await setMark({ kind: 'left', fingerprint: 'one' });
  return {
    ...{ clock, jobs, rebuild, repository, setMark, state },
    /** A job of this kind leaves this record, and the list is not read again yet. */
    runs: async (kind: JobKind, folder: UpstreamRecord, more: Partial<Job> = {}) => {
      jobs.push(job(READING, kind, more));
      await setMark({ kind: 'job', jobId: READING, before: state.folder.fingerprint ?? '' });
      state.folder = folder;
    },
    notSent: async () => (await repository.find(zoe, ref('alpha')))?.request.notSent,
    sentTexts: async () =>
      (await repository.find(zoe, ref('alpha')))?.sent.map((letter) =>
        letter === 'unreadable' ? letter : [letter.to, letter.text],
      ),
  };
}

const NOT_SENT = { line: 3, at: START, letter: LETTER };

describe('[sent-log] a letter that was only taken for one that went', () => {
  it('is known as not sent, with its new address, and is not among the sent ones', async () => {
    const it = await world();
    const before = await it.sentTexts();
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    expect(await it.notSent()).toEqual(NOT_SENT);
    expect(await it.sentTexts()).toEqual(before);
  });

  it('is known also when the new address and the other mail came in one look', async () => {
    const it = await world(record([sent('alpha')], [], 'one'));
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    expect(await it.notSent()).toEqual(NOT_SENT);
  });

  it('is known without its text when upstream has that no more', async () => {
    const it = await world(record([sent('alpha')], [], 'one'));
    const { letter: _, ...bare } = { line: 3, day: '2026-12-04', letter: LETTER };
    const request = { ...taken(), perhapsNotSent: bare };
    await it.runs('read_replies', record([request], [], 'two'));
    await it.rebuild();
    expect(await it.notSent()).toEqual({ line: 3, at: START });
  });

  it('stays known after the next jobs and a restart, and is kept once', async () => {
    const it = await world();
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    await it.setMark({ kind: 'left', fingerprint: 'two' });
    it.state.folder = record([replied(taken(), ['unclear'])], [], 'three');
    await it.rebuild();
    expect(await it.notSent()).toEqual(NOT_SENT);
  });

  it('is found after a crash that came before anything of the job was saved', async () => {
    const it = await world();
    await it.runs('read_replies', record([taken()], [], 'two'), { state: 'failed' });
    // An admin says "use what is there".
    await it.rebuild({ acceptOlder: true });
    expect(await it.notSent()).toEqual(NOT_SENT);
  });

  it('is found after a crash between the end of the job and the next read', async () => {
    const it = await world();
    it.clock.advanceMs(60_000);
    const startedAt = it.clock.now();
    await it.runs('read_replies', record([taken()], [], 'two'), { startedAt });
    await it.setMark({ kind: 'left', fingerprint: 'two' });
    await it.rebuild({ onlyAsLeft: true });
    expect(await it.notSent()).toEqual({ ...NOT_SENT, at: startedAt });
  });

  it('is gone once it waits again or went', async () => {
    for (const [next, waitingNow] of [
      [replied(taken(), ['moved'], { state: 'draft' }), [waiting]],
      [went(taken(), 'first-letter'), []],
    ] as const) {
      const it = await world();
      await it.runs('read_replies', record([taken()], [], 'two'));
      await it.rebuild();
      await it.setMark({ kind: 'left', fingerprint: 'two' });
      it.state.folder = record([next], waitingNow, 'three');
      await it.rebuild();
      expect(await it.notSent()).toBeUndefined();
    }
  });

  it('is gone when an older copy was put back in which it waits no more or does not wait yet', async () => {
    const it = await world();
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    it.state.folder = record([sent('alpha')], [], 'older');
    await it.rebuild({ acceptOlder: true });
    expect(await it.notSent()).toBeUndefined();
  });
});

describe('[sent-log] nobody says that a letter was not sent when that is not certain', () => {
  it.for<JobKind>(['act', 'send_approved'])(
    'such as after a job that can note a letter as sent: %s',
    async (kind) => {
      const it = await world();
      await it.runs(kind, record([taken()], [], 'two'));
      await it.rebuild();
      expect(await it.notSent()).toBeUndefined();
    },
  );

  it('such as when the job is not known, or began with another record than the one that was read', async () => {
    const unknown = await world();
    await unknown.runs('read_replies', record([taken()], [], 'two'));
    unknown.jobs.length = 0;
    await unknown.rebuild();
    expect(await unknown.notSent()).toBeUndefined();

    const other = await world();
    other.jobs.push(job(READING, 'read_replies'));
    await other.setMark({ kind: 'job', jobId: READING, before: 'between' });
    other.state.folder = record([taken()], [], 'two');
    await other.rebuild();
    expect(await other.notSent()).toBeUndefined();
  });

  it('such as when another job may have noted it before, and the list was not read since', async () => {
    const it = await world();
    it.clock.advanceMs(60_000);
    it.jobs.push(job(BEFORE, 'act', { startedAt: it.clock.now(), finishedAt: it.clock.now() }));
    it.jobs.push(job(READING, 'read_replies', { startedAt: it.clock.now() }));
    await it.setMark({ kind: 'left', fingerprint: 'two' });
    it.state.folder = record([taken()], [], 'two');
    await it.rebuild({ onlyAsLeft: true });
    expect(await it.notSent()).toBeUndefined();
  });

  it('such as after an older database was put back, whose job is from another day', async () => {
    const it = await world();
    const startedAt = new Date('2026-12-01T09:00:00Z');
    await it.runs('read_replies', record([taken()], [], 'two'), { startedAt });
    await it.rebuild({ acceptOlder: true });
    expect(await it.notSent()).toBeUndefined();
  });

  it('such as when another copy is there that no job of the app left', async () => {
    const it = await world();
    it.state.folder = record([taken()], [], 'two');
    await it.rebuild({ acceptOlder: true });
    expect(await it.notSent()).toBeUndefined();
  });

  it('such as when somebody was asked whether it went, and could not tell', async () => {
    const it = await world();
    it.state.inDoubt = [
      {
        ...{ sendId: asSendId('send-1'), jobId: BEFORE, ref: ref('alpha'), kind: 'first-letter' },
        ...{ brokerName: 'Broker alpha', fingerprint: 'print', state: 'cannot-tell' },
        ...{ isWithFirst: false, letter: LETTER },
      },
    ];
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    expect(await it.notSent()).toBeUndefined();
  });

  it('such as of a first letter that nothing went for before: then somebody sent it', async () => {
    const draft = sent('alpha', { state: 'draft', wentLines: [], letterIds: [] });
    const { sentAt: _, ...unsent } = draft;
    const it = await world(record([unsent], [waiting], 'one'));
    await it.runs('read_replies', record([taken()], [], 'two'));
    await it.rebuild();
    expect(await it.notSent()).toBeUndefined();
  });
});
