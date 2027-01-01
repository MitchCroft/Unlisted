import {
  FakeClock,
  FakeRequestRepository,
  RecordingLogger,
  nothingInDoubt,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asAccountId, asJobId, asPersonId } from '../ids.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { RecordMark } from '../ports/request-repository.js';
import type {
  DetailPrints,
  TextDetails,
  UpstreamRecord,
  UpstreamRequest,
} from '../ports/upstream.js';
import { oldDetailsOf } from './old-details.js';
import { RequestReadModel } from './read-model.js';
import { draft, record, ref, sent, waits } from './test-support.js';

const zoe = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const JOB = asJobId('0c6d3b1e-5f0a-4b7e-9d53-00000000000a');
const START = new Date('2026-12-04T09:00:00Z');

const OLD: DetailPrints = {
  name: 'zoe',
  addresses: 'a',
  where: 'perth',
  place: 'australia',
  law: 'app',
};
const RENAMED: DetailPrints = { ...OLD, name: 'zoe-new' };
const MOVED: DetailPrints = { ...OLD, place: 'hong_kong' };

const LETTER: TextDetails = {
  ...{ what: 'letter', text: 'letter' },
  has: ['name', 'addresses', 'where', 'place'],
};
const FORM: TextDetails = { what: 'form', text: 'form', has: ['name'] };
const ANSWER: TextDetails = {
  ...{ what: 'follow-up', followUp: 'answer-wants_id', text: 'answer', has: ['name'] },
};
const REMINDER: TextDetails = {
  ...{ what: 'follow-up', followUp: 'reminder', text: 'reminder', has: ['name'] },
};

const withTexts = (
  request: UpstreamRequest,
  now: DetailPrints,
  ...texts: readonly TextDetails[]
): UpstreamRequest => ({ ...request, details: { now, texts } });
const ALPHA = sent('alpha');
const one = (now: DetailPrints, ...texts: readonly TextDetails[]) =>
  withTexts(ALPHA, now, ...texts);

/** The app, and the record that it reads: first a letter to alpha that waits. Each step is as after a restart. */
async function world(first: UpstreamRequest = withTexts(draft('alpha'), OLD, LETTER)) {
  const repository = new FakeRequestRepository();
  const jobs: Job[] = [];
  let folder = record([first], [], 'start');
  let mark: RecordMark = { kind: 'none' };
  const setMark = async (next: RecordMark) => {
    expect(await repository.replaceMark(zoe, mark, next)).toBe(true);
    mark = next;
  };
  const rebuild = (options: Parameters<RequestReadModel['rebuild']>[1] = {}) =>
    new RequestReadModel({
      gateway: { readRecord: () => Promise.resolve(folder) },
      repository,
      sendings: nothingInDoubt,
      jobs: {
        find: (_, id) => Promise.resolve(jobs.find((job) => job.id === id)),
        listNewest: () => Promise.resolve([...jobs].reverse()),
      },
      clock: new FakeClock(START),
      logger: new RecordingLogger(),
    }).rebuild(zoe, options);
  let step = 0;
  /** A job of this kind leaves this record, and the list is read. */
  const after = async (
    kind: JobKind,
    requests: readonly UpstreamRequest[],
    {
      waiting = [],
      ...options
    }: Parameters<typeof rebuild>[0] & {
      readonly waiting?: UpstreamRecord['waiting'];
    } = {},
  ) => {
    step += 1;
    jobs.splice(0, jobs.length, {
      ...{ id: JOB, personId: zoe, kind, arguments: {}, requestedBy: asAccountId('owner') },
      ...{ state: 'running', createdAt: START, startedAt: START, finishedAt: undefined },
      ...{ exitCode: undefined, failure: undefined },
    });
    await setMark({ kind: 'job', jobId: JOB, before: folder.fingerprint ?? '' });
    folder = record(requests, waiting, `step-${String(step)}`);
    await rebuild(options);
    await setMark({ kind: 'left', fingerprint: `step-${String(step)}` });
  };
  await rebuild();
  await setMark({ kind: 'left', fingerprint: 'start' });
  const found = async (name = 'alpha') => {
    const request = (await repository.find(zoe, ref(name)))?.request;
    if (request === undefined) throw new Error('not there');
    return request;
  };
  return {
    ...{ after, found, repository },
    old: async (text: TextDetails, name?: string) => oldDetailsOf(await found(name), text),
  };
}

const SINCE_NAME = { isCertain: true, changed: ['name'] };
const NOBODY_KNOWS = { isCertain: false, changed: [] };

describe('[review-approve] a text that was written before the details changed', () => {
  it('is marked, and one that was written after the change is not', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)]);
    expect(await it.old(ANSWER)).toBeUndefined();

    await it.after('update_profile', [one(RENAMED, LETTER, ANSWER)]);
    expect(await it.old(ANSWER)).toEqual(SINCE_NAME);

    await it.after('read_replies', [one(RENAMED, LETTER, ANSWER, REMINDER)]);
    expect(await it.old(ANSWER)).toEqual(SINCE_NAME);
    expect(await it.old(REMINDER)).toBeUndefined();
  });

  it('is not marked any more when it is written again, or the old details are back', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, ANSWER)]);
    await it.after('update_profile', [one(RENAMED, ANSWER)]);
    const rewritten = { ...ANSWER, text: 'answer 2' };
    await it.after('read_replies', [one(RENAMED, rewritten, REMINDER)]);
    expect(await it.old(rewritten)).toBeUndefined();
    await it.after('update_profile', [one(OLD, rewritten, REMINDER)]);
    expect(await it.old(rewritten)).toEqual(SINCE_NAME);
    await it.after('update_profile', [one(RENAMED, rewritten, REMINDER)]);
    expect(await it.old(rewritten)).toBeUndefined();
  });

  it('is not marked when only something changed that is not in it', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)]);
    await it.after('update_profile', [one({ ...OLD, where: 'hobart' }, LETTER, ANSWER)]);
    expect(await it.old(ANSWER)).toBeUndefined();
    expect(await it.old(LETTER)).toEqual({ isCertain: true, changed: ['place'] });
  });

  it('is marked also for a form, when a letter went before', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, FORM)]);
    await it.after('update_profile', [one(RENAMED, LETTER, FORM)]);
    expect(await it.old(FORM)).toEqual(SINCE_NAME);
  });

  it('is marked also for a letter that went with the old name and goes again after the change', async () => {
    const it = await world();
    await it.after('send_approved', [one(OLD, LETTER)]);
    await it.after('update_profile', [one(RENAMED, LETTER)]);
    await it.after('read_replies', [withTexts(sent('alpha', { state: 'draft' }), RENAMED, LETTER)]);
    expect(await it.old(LETTER)).toEqual(SINCE_NAME);
  });

  it('is never marked as long as nothing went: then it was written again', async () => {
    const it = await world();
    const unsent = (now: DetailPrints, text: string) => [
      withTexts(draft('beta'), now, { ...LETTER, text }),
    ];
    await it.after('prepare', unsent(OLD, 'old'));
    await it.after('update_profile', unsent(RENAMED, 'new'));
    expect(await it.old(LETTER, 'beta')).toBeUndefined();
    // And what goes then has the details of now.
    await it.after('send_approved', [withTexts(sent('beta'), RENAMED, { ...LETTER, text: 'new' })]);
    expect(await it.old({ ...LETTER, text: 'new' }, 'beta')).toBeUndefined();
  });
});

describe('[review-approve] nobody says that a text has old details when that is not certain', () => {
  it('such as of one that was there before the app noted it', async () => {
    // Only the version from before notes nothing.
    const { details: _, ...before } = one(OLD, ANSWER);
    const it = await world(before);
    await it.after('read_replies', [one(OLD, ANSWER)]);
    expect(await it.old(ANSWER)).toEqual(NOBODY_KNOWS);
    // What comes after it is known.
    await it.after('read_replies', [one(OLD, ANSWER, REMINDER)]);
    expect(await it.old(REMINDER)).toBeUndefined();
    expect(await it.old(ANSWER)).toEqual(NOBODY_KNOWS);
  });

  it('such as of one that came between the same two reads as the change', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER)]);
    await it.after('update_profile', [one(RENAMED, LETTER, ANSWER)]);
    expect(await it.old(ANSWER)).toEqual(NOBODY_KNOWS);
  });

  it('such as of one in an older copy that an admin accepted', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER)]);
    await it.after('read_replies', [withTexts(sent('alpha', { log: [] }), OLD, ANSWER)], {
      acceptOlder: true,
    });
    expect(await it.old(ANSWER)).toEqual(NOBODY_KNOWS);
  });

  it('such as of a kind whose text may say nothing of it', async () => {
    const it = await world();
    const odd: TextDetails = { ...ANSWER, isCertain: false };
    await it.after('read_replies', [one(OLD, odd)]);
    expect(await it.old(odd)).toBeUndefined();
    await it.after('update_profile', [one(RENAMED, odd)]);
    expect(await it.old(odd)).toEqual({ isCertain: false, changed: ['name'] });
  });
});

describe('[review-approve] an answer that the removal tool set aside after a move', () => {
  const ASIDE = '2026-12-04  Answer wants id set aside, not sent.';
  const waiting = [waits('alpha', { kind: 'answer', followUp: 'answer-wants_id' })];
  const aside = (now: DetailPrints, more: readonly string[] = []) => [
    withTexts(
      sent('alpha', {
        log: [...ALPHA.log, ASIDE, ...more],
        setAside: { line: ALPHA.log.length, what: 'answer' },
      }),
      now,
      LETTER,
    ),
  ];
  const NOTED = { line: ALPHA.log.length, what: 'answer', at: START };

  it('is known, also after the next job', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)], { waiting });
    await it.after('update_profile', aside(MOVED));
    expect((await it.found()).details?.setAside).toEqual(NOTED);
    await it.after('read_replies', aside(MOVED, ['2026-12-05  Reply: received.']));
    expect((await it.found()).details?.setAside).toEqual(NOTED);
  });

  it('is not said when somebody set it aside, or they live where they did', async () => {
    for (const [kind, now] of [
      ['act', MOVED],
      ['update_profile', RENAMED],
    ] as const) {
      const it = await world();
      await it.after('read_replies', [one(OLD, LETTER, ANSWER)], { waiting });
      await it.after(kind, aside(now));
      expect((await it.found()).details?.setAside).toBeUndefined();
    }
  });

  it('is not said any more when another answer waits', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)], { waiting });
    await it.after('update_profile', aside(MOVED));
    await it.after('read_replies', aside(MOVED), { waiting });
    expect((await it.found()).details?.setAside).toBeUndefined();
  });
});
