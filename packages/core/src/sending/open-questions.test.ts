import { sendingWorld, noJobsKnown } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { JOB_KINDS, type Job } from '../jobs/job.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { UpstreamRecord, UpstreamRequest, WaitingLetter } from '../ports/upstream.js';
import { RequestReadModel } from '../requests/read-model.js';
import { draft, record, sent } from '../requests/test-support.js';
import { OpenQuestions } from './open-questions.js';
import type { Said } from './sending.js';

const { BY_HAND, FIRST, REMINDER, SECOND, letter, owner, shown, world, zoe } = sendingWorld;

/** The request of a letter, whose letter waits. */
const requestOf = ({ ref, brokerName }: WaitingLetter, more: Partial<UpstreamRequest> = {}) =>
  draft('x', { ref, brokerName, brokerKey: `key-${ref}`, ...more });
/** The same, after the letter went. */
const sentOf = (its: WaitingLetter, more: Partial<UpstreamRequest> = {}): UpstreamRequest =>
  sent('x', {
    ref: its.ref,
    brokerName: its.brokerName,
    brokerKey: `key-${its.ref}`,
    sentLetter: { subject: its.subject, text: its.text },
    ...more,
  });
const reminded = (more: Partial<UpstreamRequest> = {}): UpstreamRequest =>
  sentOf({ ...REMINDER, text: 'The first letter' }, { reminder: 'queued', ...more });

const WAITING = [FIRST, SECOND, REMINDER, BY_HAND];
const EVERYTHING_WAITS = record(
  [requestOf(FIRST), requestOf(SECOND), reminded(), requestOf(BY_HAND)],
  WAITING,
);

/** Zoë, whose send was cut off, and what upstream has in her folder. */
async function afterCrash(folder: UpstreamRecord = EVERYTHING_WAITS) {
  const it = await world(WAITING);
  const inFolder = { record: folder, reads: 0 };
  const gateway = {
    readRecord: () => {
      inFolder.reads += 1;
      return Promise.resolve(inFolder.record);
    },
  };
  const { clock, jobs, logger, requests, sendings, service } = it;
  const readModel = new RequestReadModel({
    jobs: noJobsKnown,
    gateway,
    repository: requests,
    sendings,
    clock,
    logger,
  });
  const questions = new OpenQuestions({ sendings, readModel, logger });
  const sendId = await it.approved();
  await it.cutOff(sendId);

  const ran: Job['kind'][] = [];
  const handlers = questions.guard(
    Object.fromEntries(
      JOB_KINDS.map((kind) => [
        kind,
        {
          run: () => {
            ran.push(kind);
            return Promise.resolve({ outcome: 'done' as const });
          },
        },
      ]),
    ),
  );
  /** Whether a job of this kind gets to do its work now. */
  const runs = async (kind: Job['kind'], about: JobArguments = {}): Promise<boolean> => {
    const before = ran.length;
    const job = { id: `job-${kind}`, kind, personId: zoe, arguments: about } as unknown as Job;
    const hold = {} as Parameters<NonNullable<(typeof handlers)['prepare']>['run']>[1];
    const result = await handlers[kind]?.run(job, hold);
    const isDone = ran.length > before;
    expect(result).toEqual(
      isDone ? { outcome: 'done' } : { outcome: 'failed', failure: 'letters-in-doubt' },
    );
    return isDone;
  };
  const kindsThatRun = async (): Promise<Job['kind'][]> => {
    const kinds: Job['kind'][] = [];
    for (const kind of JOB_KINDS) if (await runs(kind)) kinds.push(kind);
    return kinds;
  };
  const say = async (said: Said, letters: readonly WaitingLetter[]): Promise<void> => {
    expect(await service.answer(owner, zoe, { sendId, letters, said })).toEqual({ ok: true });
    // The job that tells upstream is not part of these tests.
    await finishJobs(jobs);
  };
  return { ...it, inFolder, readModel, questions, runs, kindsThatRun, say, sendId };
}

async function finishJobs(jobs: Awaited<ReturnType<typeof world>>['jobs']): Promise<void> {
  for (;;) {
    const job = await jobs.claimNext({ mark: 'm', startedAt: new Date(0), except: [] });
    if (job === undefined) return;
    const end = { state: 'done', exitCode: undefined, finishedAt: new Date(0) } as const;
    await jobs.finish({ id: job.id, mark: 'm' }, end);
  }
}

const statesIn = async ({ sendings }: Awaited<ReturnType<typeof afterCrash>>): Promise<string[]> =>
  ((await sendings.findLast(zoe))?.letters ?? []).map(({ state }) => state);

describe('[review-approve] while nobody knows whether letters went', () => {
  it('no job of the person starts, and the log says why without a word about the letters', async () => {
    const it = await afterCrash();
    expect(await it.kindsThatRun()).toEqual([]);
    const entries = it.logger.entries.filter(({ message }) => message.includes('not done'));
    expect(entries).toHaveLength(JOB_KINDS.length);
    expect(entries[0]).toMatchObject({
      level: 'warn',
      fields: { jobId: 'job-update_profile', kind: 'update_profile', letters: 3 },
    });
    for (const text of ['Broker', 'example.org', 'delete my data', FIRST.ref]) {
      expect(it.logger.contains(text)).toBe(false);
    }
  });

  it('only the job starts that tells upstream what the person said', async () => {
    const it = await afterCrash();
    expect(await it.runs('act', { action: 'mark-sent' })).toBe(true);
    // One that names letters is about what somebody sent by hand. It says nothing about these.
    const letters = { letters: [FIRST.ref], shown: [shown(FIRST).fingerprint] };
    const named: JobArguments = { action: 'mark-sent', ...letters };
    expect(await it.runs('act', named)).toBe(false);
    await it.say('cannot-tell', [FIRST, SECOND, REMINDER]);
    expect(await it.runs('act', named)).toBe(false);
    await it.say('count-as-sent', [FIRST, SECOND, REMINDER]);
    expect(await it.runs('act', named)).toBe(false);
    expect(await it.runs('act', { action: 'mark-sent' })).toBe(true);
    expect(await it.runs('act', { action: 'set-aside' })).toBe(false);
    expect(await it.runs('act', { action: 'report-form' })).toBe(false);
  });

  it('all of them have to be answered, not only one', async () => {
    const it = await afterCrash();
    await it.say('did-not-go', [FIRST, SECOND]);
    expect(await it.kindsThatRun()).toEqual([]);
    await it.say('did-not-go', [REMINDER]);
    expect(await it.kindsThatRun()).toEqual([...JOB_KINDS]);
  });

  it('after "I cannot tell", letters are written with a word about these, and nothing is sent', async () => {
    const it = await afterCrash();
    await it.say('cannot-tell', [FIRST, SECOND, REMINDER]);
    expect(await it.kindsThatRun()).toEqual(['prepare', 'read_replies', 'chase']);
    expect(await it.questions.mayHaveGone(zoe)).toEqual([FIRST.ref, SECOND.ref, REMINDER.ref]);
    await it.say('send-again', [FIRST, SECOND, REMINDER]);
    expect(await it.kindsThatRun()).toEqual([...JOB_KINDS]);
    expect(await it.questions.mayHaveGone(zoe)).toEqual([]);
  });

  it('after "it went", nothing is sent until upstream counts it as sent too', async () => {
    const it = await afterCrash();
    await it.say('did-not-go', [SECOND, REMINDER]);
    await it.say('went', [FIRST]);
    expect(await it.kindsThatRun()).toEqual(['prepare', 'read_replies', 'chase']);
    it.inFolder.record = record(
      [sentOf(FIRST), requestOf(SECOND), reminded(), requestOf(BY_HAND)],
      [SECOND, REMINDER, BY_HAND],
    );
    expect(await it.kindsThatRun()).toEqual([...JOB_KINDS]);
    // It is among the letters that went once, with the address that only the app knows.
    const { sent: kept } = (await it.requests.load(zoe)) ?? { sent: [] };
    expect(kept.filter(({ ref }) => ref === FIRST.ref)).toMatchObject([{ to: FIRST.to }]);
  });

  it('does not look into the folder when there is no question', async () => {
    const it = await afterCrash();
    await it.say('did-not-go', [FIRST, SECOND, REMINDER]);
    const { reads } = it.inFolder;
    expect(await it.runs('prepare')).toBe(true);
    expect(it.inFolder.reads).toBe(reads);
  });
});

describe('[review-approve] what the record tells about letters in doubt', () => {
  it('settles those that upstream has written down, and keeps them with their address', async () => {
    const it = await afterCrash(
      record(
        [
          sentOf(FIRST),
          requestOf(SECOND, { state: 'bounced', bouncedTo: SECOND.to }),
          reminded({ reminder: 'sent' }),
          requestOf(BY_HAND),
        ],
        [BY_HAND],
      ),
    );
    expect(await it.readModel.rebuild(zoe)).toMatchObject({ ok: true });
    expect(await statesIn(it)).toEqual(['went', 'not-delivered', 'went', 'waits']);
    const { sent: kept } = (await it.requests.load(zoe)) ?? { sent: [] };
    expect(kept.map(({ ref, followUp, to }) => [ref, followUp, to])).toEqual([
      [FIRST.ref, undefined, FIRST.to],
      [REMINDER.ref, 'reminder', REMINDER.to],
      // The first letter to that company, from before the app.
      [REMINDER.ref, undefined, undefined],
    ]);
  });

  it('settles nothing from a record that is older than what the app has read', async () => {
    const it = await afterCrash();
    it.inFolder.record = record([requestOf(FIRST), sentOf(SECOND), requestOf(BY_HAND)], [FIRST]);
    // The request that is not in the first one makes that an older one.
    const older = record([sentOf(FIRST)], []);
    expect(await it.readModel.rebuild(zoe)).toMatchObject({ ok: true });
    const before = await statesIn(it);
    expect(before.slice(0, 2)).toEqual(['open', 'went']);
    it.inFolder.record = older;
    expect(await it.readModel.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
    expect(await statesIn(it)).toEqual(before);
  });

  it.each<readonly [string, readonly UpstreamRequest[], readonly WaitingLetter[]]>([
    ['it still waits, although one went before', [sentOf(FIRST, { state: 'draft' })], [FIRST]],
    ['its request is gone', [], []],
    ['another text went', [sentOf(FIRST, { sentLetter: { text: 'Other' } })], []],
    ['upstream does not know which text went', [sentOf(FIRST, { sentLetter: 'unknown' })], []],
    ['it was left out and nothing went', [requestOf(FIRST, { state: 'skipped' })], []],
    [
      'another address was refused',
      [requestOf(FIRST, { state: 'bounced', bouncedTo: 'other@example.org' })],
      [],
    ],
  ])('leaves a first letter open when %s', async (_name, requests, waiting) => {
    const it = await afterCrash(record(requests, waiting));
    await it.readModel.rebuild(zoe);
    expect((await statesIn(it))[0]).toBe('open');
  });

  it('leaves a follow-up open when its first letter was in doubt too', async () => {
    const answer = letter(1, { followUp: 'answer-wants_id', kind: 'answer', text: 'My answer' });
    const it = await world([FIRST, answer]);
    await it.cutOff(await it.approved());
    const { clock, logger, requests, sendings } = it;
    const now = record([sentOf(FIRST, { answer: 'sent' })]);
    const gateway = { readRecord: () => Promise.resolve(now) };
    await new RequestReadModel({
      jobs: noJobsKnown,
      gateway,
      repository: requests,
      sendings,
      clock,
      logger,
    }).rebuild(zoe);
    expect(await sendings.listInDoubt(zoe)).toMatchObject([{ followUp: answer.followUp }]);
  });

  // Upstream takes all letters of a request off its list when one of them is refused, and names only the
  // address. So the answer may have gone before that.
  it.each([
    ['the first letter to the same company', FIRST],
    ['another answer', letter(1, { followUp: 'reminder', kind: 'reminder' })],
    ['nothing else', undefined],
  ])('never takes an answer for not delivered when it went with %s', async (_name, other) => {
    const answer = letter(1, { followUp: 'answer-wants_id', kind: 'answer', text: 'My answer' });
    const it = await world([...(other === undefined ? [] : [other]), answer]);
    await it.cutOff(await it.approved());
    const { clock, logger, requests, sendings } = it;
    const now = record([requestOf(FIRST, { state: 'bounced', bouncedTo: FIRST.to })], []);
    const gateway = { readRecord: () => Promise.resolve(now) };
    await new RequestReadModel({
      jobs: noJobsKnown,
      gateway,
      repository: requests,
      sendings,
      clock,
      logger,
    }).rebuild(zoe);
    const inDoubt = await sendings.listInDoubt(zoe);
    expect(inDoubt.map(({ followUp }) => followUp)).toContain(answer.followUp);
    // The first letter is another matter: either it was refused, or it never had its turn.
    expect(inDoubt.map(({ followUp }) => followUp)).not.toContain(undefined);
  });

  it('leaves all of them open after an admin accepted an older copy, where they wait', async () => {
    const it = await afterCrash();
    const before = await it.requests.load(zoe);
    expect(await it.readModel.rebuild(zoe, { acceptOlder: true })).toMatchObject({ ok: true });
    expect(await it.sendings.listInDoubt(zoe)).toHaveLength(3);
    // Whatever was approved before that does not count, although the same letters wait.
    expect((await it.requests.load(zoe))?.lettersVersion).not.toBe(before?.lettersVersion);
  });

  it('does not change the version of the list with a look that finds nothing new', async () => {
    const it = await world(WAITING);
    const { clock, logger, requests, sendings } = it;
    const gateway = { readRecord: () => Promise.resolve(EVERYTHING_WAITS) };
    const model = new RequestReadModel({
      jobs: noJobsKnown,
      gateway,
      repository: requests,
      sendings,
      clock,
      logger,
    });
    const seen = await it.page();
    await model.rebuild(zoe);
    await model.rebuild(zoe);
    expect(await it.service.approve(owner, zoe, seen)).toMatchObject({ ok: true });
  });
});
