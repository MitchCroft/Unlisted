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
import { hasOldNameInSubject, oldDetailsOf } from './old-details.js';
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
  letter: 'app',
  law: 'app',
};
const RENAMED: DetailPrints = { ...OLD, name: 'zoe-new' };
const MOVED: DetailPrints = { ...OLD, place: 'hong_kong', letter: 'pdpo' };

const LETTER: TextDetails = {
  ...{ what: 'letter', text: 'letter' },
  has: ['name', 'addresses', 'where', 'place'],
};
const FORM: TextDetails = { what: 'form', text: 'form', has: ['name'] };
const ANSWER: TextDetails = {
  ...{ what: 'follow-up', followUp: 'answer-wants_id', text: 'answer', has: ['name'] },
};
const NOTICE: TextDetails = {
  ...{ what: 'follow-up', followUp: 'final-notice', text: 'notice', has: ['name', 'law'] },
};
const REMINDER: TextDetails = {
  ...{ what: 'follow-up', followUp: 'reminder', text: 'reminder', has: ['name'] },
};

const SUBJECT = { text: 'subject', has: ['name'] } as const;
const continuing = (text: TextDetails, subject = 'subject'): TextDetails => ({
  ...text,
  continues: subject,
});
/** With the subject of its first letter. */
const headed = (
  request: UpstreamRequest,
  subject: NonNullable<UpstreamRequest['details']>['subject'] = SUBJECT,
): UpstreamRequest => ({
  ...request,
  ...(request.details && subject && { details: { ...request.details, subject } }),
});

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
    old: async (text: TextDetails, name?: string, isBehind = false) =>
      oldDetailsOf(await found(name), text, isBehind),
    oldSubject: async (text: TextDetails, isBehind = false) =>
      hasOldNameInSubject(await found(), text, isBehind),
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

describe('[review-approve] a letter after another choice for the place', () => {
  const EU: DetailPrints = { ...OLD, place: 'eu', letter: 'gdpr', law: 'gdpr' };
  const SWEDEN: DetailPrints = { ...EU, place: 'sweden', law: 'se_gdpr' };
  const from = async (then: DetailPrints, now: DetailPrints) => {
    const it = await world(withTexts(draft('alpha'), then, LETTER));
    await it.after('read_replies', [one(then, LETTER, NOTICE)]);
    await it.after('update_profile', [one(now, LETTER, NOTICE)]);
    return { letter: await it.old(LETTER), notice: await it.old(NOTICE) };
  };

  it('is not old when its words would be the same, and a final notice names another authority', async () => {
    expect(await from(EU, SWEDEN)).toEqual({
      letter: undefined,
      notice: { isCertain: true, changed: ['authority'] },
    });
  });

  it('is old because of the law when it names another one, and not because of where they live', async () => {
    const [other, own] = [
      { ...OLD, place: 'us_other', letter: 'us_other' },
      { ...OLD, place: 'oklahoma', letter: 'oklahoma' },
    ];
    expect(await from(other, own)).toEqual({
      letter: { isCertain: true, changed: ['law'] },
      notice: undefined,
    });
    expect((await from(OLD, { ...MOVED, where: 'kowloon' })).letter).toEqual({
      isCertain: true,
      changed: ['place', 'law'],
    });
  });

  it('is never called old for sure when nobody knows whether its words would be the same', async () => {
    const { letter: _, ...unclear } = { ...OLD, place: 'paraguay' };
    const other = { ...OLD, place: 'other', letter: 'other' };
    expect((await from(other, unclear)).letter).toEqual(NOBODY_KNOWS);
    expect((await from(unclear, other)).letter).toEqual(NOBODY_KNOWS);
    expect((await from(unclear, unclear)).letter).toBeUndefined();
    // Something else of it is old for sure.
    expect((await from(other, { ...unclear, name: 'zoe-new' })).letter).toEqual(SINCE_NAME);
  });

  it('is not old when only the removal tool has another letter for the same place', async () => {
    expect((await from(OLD, { ...OLD, letter: 'of-a-newer-version' })).letter).toBeUndefined();
  });
});

describe('[review-approve] the removal tool finds a place of its own for somebody who lives where they did', () => {
  // `update_profile` is not among these jobs: only the version of the tool is another one.
  const BEFORE: DetailPrints = { ...OLD, place: 'us_other', letter: 'us_other', law: 'us_other' };
  const AFTER: DetailPrints = { ...BEFORE, place: 'oklahoma', letter: 'oklahoma' };

  it('and what it writes in the same job has the details of now, if it does not name the law', async () => {
    const it = await world(withTexts(draft('alpha'), BEFORE, LETTER));
    await it.after('read_replies', [one(AFTER, LETTER, REMINDER, NOTICE)]);
    expect(await it.old(REMINDER)).toBeUndefined();
    expect(await it.old(NOTICE)).toBeUndefined();
  });

  it('and a letter that waits keeps its words, so it is old once it goes again', async () => {
    const it = await world(withTexts(draft('alpha'), BEFORE, LETTER));
    await it.after('read_replies', [withTexts(draft('alpha'), AFTER, LETTER)]);
    await it.after('send_approved', [one(AFTER, LETTER)]);
    expect(await it.old(LETTER)).toEqual({ isCertain: true, changed: ['law'] });
    // Written again for the new place, before it went.
    const now = { ...LETTER, text: 'names the law' };
    const other = await world(withTexts(draft('alpha'), BEFORE, LETTER));
    await other.after('update_profile', [withTexts(draft('alpha'), AFTER, now)]);
    await other.after('send_approved', [one(AFTER, now)]);
    expect(await other.old(now)).toBeUndefined();
  });
});

describe('[review-approve] a text while the newest details are not with the removal tool', () => {
  it('may have old details, also one of which nothing went, and nobody says so for sure', async () => {
    const BEHIND = { isCertain: false, changed: [], isBehind: true };
    const it = await world();
    expect(await it.old(LETTER, 'alpha', true)).toEqual(BEHIND);
    expect(await it.old(LETTER, 'alpha', false)).toBeUndefined();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)]);
    await it.after('update_profile', [one(RENAMED, LETTER, ANSWER)]);
    // The name can be the one from before again.
    expect(await it.old(ANSWER, 'alpha', true)).toEqual(BEHIND);
    expect(await it.old(ANSWER)).toEqual(SINCE_NAME);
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

  it('such as of one whose request is new when some of what is stored is damaged', async () => {
    const it = await world();
    const gamma = withTexts(draft('gamma'), OLD, LETTER);
    await it.after('prepare', [one(OLD, LETTER), gamma]);
    it.repository.damage(zoe, 'request', ref('alpha'));
    const beta = withTexts(sent('beta'), OLD, ANSWER);
    await it.after('read_replies', [one(OLD, LETTER), gamma, beta]);
    // It can be the damaged one, and was there before then.
    expect(await it.old(ANSWER, 'beta')).toEqual(NOBODY_KNOWS);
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

  it('is not said any more once they live elsewhere again', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)], { waiting });
    await it.after('update_profile', aside(MOVED));
    await it.after('update_profile', aside(OLD));
    expect((await it.found()).details?.setAside).toBeUndefined();
  });

  it('is not said any more when another answer waits', async () => {
    const it = await world();
    await it.after('read_replies', [one(OLD, LETTER, ANSWER)], { waiting });
    await it.after('update_profile', aside(MOVED));
    await it.after('read_replies', aside(MOVED), { waiting });
    expect((await it.found()).details?.setAside).toBeUndefined();
  });
});

describe('[review-approve] the subject of a follow-up, which continues that of the first letter', () => {
  const [answer, reminder] = [continuing(ANSWER), continuing(REMINDER)];
  const start = () => world(headed(withTexts(draft('alpha'), OLD, LETTER)));
  const sentWith = (now: DetailPrints, ...texts: readonly TextDetails[]) =>
    headed(one(now, ...texts));

  it('has the old name in one that was written after a change of the name, whose text has the new one', async () => {
    const it = await start();
    await it.after('send_approved', [sentWith(OLD, LETTER)]);
    await it.after('update_profile', [sentWith(RENAMED, LETTER)]);
    await it.after('prepare', [sentWith(RENAMED, LETTER, reminder)]);
    expect(await it.oldSubject(reminder)).toBe(true);
    expect(await it.old(reminder)).toBeUndefined();
  });

  it('has it in one that was written before, too', async () => {
    const it = await start();
    await it.after('read_replies', [sentWith(OLD, LETTER, answer)]);
    expect(await it.oldSubject(answer)).toBe(false);
    await it.after('update_profile', [sentWith(RENAMED, LETTER, answer)]);
    expect(await it.oldSubject(answer)).toBe(true);
    expect(await it.old(answer)).toEqual(SINCE_NAME);
  });

  it('has the right one without a change, after a change of something else, and when the old name is back', async () => {
    const it = await start();
    await it.after('read_replies', [sentWith(OLD, LETTER, answer)]);
    await it.after('update_profile', [sentWith({ ...OLD, where: 'hobart' }, LETTER, answer)]);
    expect(await it.oldSubject(answer)).toBe(false);
    await it.after('update_profile', [sentWith(RENAMED, LETTER, answer)]);
    await it.after('update_profile', [sentWith(OLD, LETTER, answer)]);
    expect(await it.oldSubject(answer)).toBe(false);
  });

  it('has the right one when the first letter was written again before it went', async () => {
    const it = await start();
    const subject = { ...SUBJECT, text: 'subject 2' };
    await it.after('update_profile', [headed(withTexts(draft('alpha'), RENAMED, LETTER), subject)]);
    const later = continuing(REMINDER, 'subject 2');
    await it.after('prepare', [headed(one(RENAMED, LETTER, later), subject)]);
    expect(await it.oldSubject(later)).toBe(false);
  });

  it('has none where the kind of subject has none', async () => {
    const without = { ...SUBJECT, has: [] };
    const it = await world(headed(withTexts(draft('alpha'), OLD, LETTER), without));
    await it.after('update_profile', [headed(one(RENAMED, LETTER, reminder), without)]);
    expect(await it.oldSubject(reminder)).toBe(false);
  });

  it('is known also while the text for a form stands in the place of the first letter, and after that', async () => {
    const it = await start();
    await it.after('read_replies', [sentWith(OLD, FORM)]);
    await it.after('update_profile', [sentWith(RENAMED, FORM)]);
    await it.after('prepare', [sentWith(RENAMED, FORM, answer)]);
    expect(await it.oldSubject(answer)).toBe(true);
    // After an answer about the form went, the removal tool has the text for the form as the letter.
    const asLetter = { ...LETTER, text: FORM.text };
    await it.after('send_approved', [sentWith(RENAMED, asLetter, reminder)]);
    expect(await it.oldSubject(reminder)).toBe(true);
    await it.after('update_profile', [sentWith(OLD, asLetter, reminder)]);
    expect(await it.oldSubject(reminder)).toBe(false);
  });

  it('is of the letter that it continues, and not of a newer one', async () => {
    const it = await start();
    await it.after('send_approved', [sentWith(OLD, LETTER)]);
    await it.after('update_profile', [sentWith(RENAMED, LETTER)]);
    const subject = { ...SUBJECT, text: 'subject 2' };
    const rewritten = { ...LETTER, text: 'letter 2' };
    const [newer, older] = [continuing(REMINDER, 'subject 2'), continuing(ANSWER)];
    await it.after('read_replies', [headed(one(RENAMED, rewritten, newer, older), subject)]);
    expect(await it.oldSubject(newer)).toBe(false);
    expect(await it.oldSubject(older)).toBe(false);
  });

  it('is not said to be old while nobody knows with which name it was written', async () => {
    // It was there before the app noted it.
    const it = await world();
    await it.after('read_replies', [sentWith(OLD, LETTER)]);
    await it.after('update_profile', [sentWith(RENAMED, LETTER, reminder)]);
    expect(await it.oldSubject(reminder)).toBe(false);
    // It came between the same two reads as the change.
    const other = await start();
    const subject = { ...SUBJECT, text: 'subject 2' };
    const later = continuing(REMINDER, 'subject 2');
    await other.after('update_profile', [headed(one(RENAMED, LETTER, later), subject)]);
    await other.after('update_profile', [headed(one(OLD, LETTER, later), subject)]);
    expect(await other.oldSubject(later)).toBe(false);
  });

  it('is not said to be old while the newest details are not with the removal tool, or of a first letter', async () => {
    const it = await start();
    await it.after('send_approved', [sentWith(OLD, LETTER)]);
    await it.after('update_profile', [sentWith(RENAMED, LETTER, reminder)]);
    expect(await it.oldSubject(reminder, true)).toBe(false);
    expect(await it.oldSubject(LETTER)).toBe(false);
    expect(await it.oldSubject(reminder)).toBe(true);
  });
});
