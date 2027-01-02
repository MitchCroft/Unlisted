import {
  FakeClock,
  FakeRequestRepository,
  RecordingLogger,
  nothingInDoubt,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId, asPersonId } from '../ids.js';
import { PersonFolderError } from '../ports/person-folders.js';
import type {
  RecordMark,
  RequestRepository,
  StoredMark,
  StoredRequests,
} from '../ports/request-repository.js';
import { UpstreamError, type UpstreamRecord, type UpstreamRequest } from '../ports/upstream.js';
import { RequestReadModel } from './read-model.js';
import { SENT_AT, draft, record, ref, sent, waits } from './test-support.js';

const zoe = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000001');
const ben = asPersonId('0c6d3b1e-5f0a-4b7e-9d53-000000000002');
const START = new Date('2026-12-29T00:00:00Z');
/** Stands for anything personal. */
const MARKER = 'marker-of-something-personal';

/** What is stored for somebody who is there. */
async function storedOf(repository: RequestRepository, person = zoe): Promise<StoredRequests> {
  const stored = await repository.load(person);
  if (stored === undefined) throw new Error('Expected a person');
  return stored;
}

/** What is in each person's folder: a record, or what goes wrong when it is read. */
type Folder = UpstreamRecord | Error;

function world(repository: RequestRepository = new FakeRequestRepository()) {
  const clock = new FakeClock(START);
  const logger = new RecordingLogger();
  const folders = new Map<string, Folder>();
  /** Runs before each read has its answer. */
  const reading: { before: () => Promise<void> | void } = { before: () => undefined };
  const gateway = {
    readRecord: async (personId: string): Promise<UpstreamRecord> => {
      const found = folders.get(personId);
      await reading.before();
      if (found instanceof Error) throw found;
      return found ?? { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
    },
  };
  const model = new RequestReadModel({
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway,
    repository,
    clock,
    logger,
  });
  return {
    repository,
    clock,
    logger,
    reading,
    model,
    put: (folder: Folder, person = zoe) => folders.set(person, folder),
  };
}
type World = ReturnType<typeof world>;

/** A person with one letter that went and one that waits, both read. */
async function withTwo(): Promise<World> {
  const it = world();
  it.put(record([sent('alpha'), draft('bravo')], [waits('bravo')]));
  expect(await it.model.rebuild(zoe)).toMatchObject({ ok: true });
  return it;
}

describe('[read-model] a rebuild from one read', () => {
  it('stores each request, what waits, what went, and when it was read', async () => {
    const { repository, model, put } = world();
    const answer = waits('alpha', { followUp: 'answer-wants_id', kind: 'answer' });
    put(record([sent('alpha', { answer: 'queued' }), draft('bravo')], [answer, waits('bravo')]));

    await model.rebuild(zoe);

    const whole = sent('alpha', { answer: 'queued' });
    const { sentLetter: _, log, wentLines: __, letterIds, ...alpha } = whole;
    const { log: ___, ...bravo } = draft('bravo');
    expect(await repository.list(zoe)).toEqual({
      readAt: START,
      requests: [
        { ...alpha, byHandOnly: false, lastEvent: '2026-12-01 sent' },
        { ...bravo, byHandOnly: false, lastEvent: '2026-12-01 written' },
      ],
      waiting: [
        {
          ref: answer.ref,
          followUp: 'answer-wants_id',
          kind: 'answer',
          byHandOnly: answer.byHandOnly,
        },
        { ref: bravo.ref, kind: 'first-letter', byHandOnly: false },
      ],
      damaged: [],
    });
    expect(await repository.find(zoe, ref('alpha'))).toEqual({
      request: {
        ...alpha,
        byHandOnly: false,
        lastEvent: '2026-12-01 sent',
        log,
        lastLetterId: letterIds?.[0],
      },
      waiting: [answer],
      sent: [
        {
          ref: ref('alpha'),
          kind: 'first-letter',
          brokerName: 'Broker alpha',
          subject: 'Privacy request alpha',
          text: 'Dear alpha, delete my data.',
        },
      ],
      damaged: [],
    });
    expect(await repository.listWaiting(zoe)).toEqual([answer, waits('bravo')]);
  });

  it('takes nothing along that the app does not know, such as a field of a later upstream', async () => {
    const { repository, model, put } = world();
    const numbers = { numbers: [{ number: MARKER }] };
    put(record([{ ...sent('alpha'), ...numbers }]));
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    expect(JSON.stringify(await storedOf(repository))).not.toContain(MARKER);
  });

  it('says that the person sends it when a letter of the request is left to them', async () => {
    const { repository, model, put } = world();
    const waiting = [waits('alpha', { byHandOnly: true }), waits('bravo')];
    put(record([draft('alpha'), draft('bravo')], waiting));
    await model.rebuild(zoe);
    expect((await repository.list(zoe)).requests).toMatchObject([
      { ref: ref('alpha'), byHandOnly: true },
      { ref: ref('bravo'), byHandOnly: false },
    ]);
  });

  it('changes nothing the second time but when it was read', async () => {
    const { repository, clock, model } = await withTwo();
    const before = await storedOf(repository);
    clock.advanceMs(60_000);
    await model.rebuild(zoe);
    const readAt = new Date(START.getTime() + 60_000);
    const { version: _, ...after } = await storedOf(repository);
    expect({ version: before.version, ...after }).toEqual({ ...before, readAt });
  });

  it('follows upstream: requests change, drafts go, and the list of what waits is replaced', async () => {
    const { repository, model, put } = await withTwo();
    const moved = waits('charlie', { to: 'dpo@charlie.example.org' });
    const answered = sent('alpha', {
      state: 'answered',
      answer: 'sent',
      log: ['2026-12-01 written', '2026-12-01 sent', '2026-12-09 they want an ID'],
    });
    put(record([answered, draft('charlie')], [moved], 'fingerprint-2'));
    await model.rebuild(zoe);
    const { requests } = await repository.list(zoe);
    expect(requests).toMatchObject([
      { ref: ref('alpha'), state: 'answered', lastEvent: '2026-12-09 they want an ID' },
      { ref: ref('charlie'), state: 'draft' },
    ]);
    expect(await repository.listWaiting(zoe)).toEqual([moved]);
  });

  it('says that it was read when the read began, because it can be older than the end of it', async () => {
    const { repository, clock, reading, model, put } = world();
    put(record([draft('alpha')]));
    reading.before = () => {
      clock.advanceMs(60_000);
    };
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true, after: { readAt: START } });
    expect(await repository.list(zoe)).toMatchObject({ readAt: START });
  });

  it('gives what was there before and what is there now, and nothing before the first time', async () => {
    const { model, put } = world();
    put(record([draft('alpha')], [waits('alpha')]));
    const first = await model.rebuild(zoe);
    expect(first).toMatchObject({ ok: true, before: undefined });

    put(record([sent('alpha')], [], 'fingerprint-2'));
    const second = await model.rebuild(zoe);
    expect(second).toMatchObject({
      ok: true,
      before: { requests: [{ state: 'draft' }], waiting: [waits('alpha')] },
      after: { readAt: START, requests: [{ state: 'sent' }], waiting: [] },
    });
  });

  it('is fine with somebody for whom upstream has nothing yet', async () => {
    const { repository, logger, model } = world();
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    expect(await repository.list(zoe)).toEqual({
      readAt: START,
      requests: [],
      waiting: [],
      damaged: [],
    });
    expect(logger.entries).toEqual([]);
  });

  it('replaces characters that Postgres cannot store', async () => {
    const { repository, model, put } = world();
    const odd = 'a\u0000b\ud800c\udc00d 😀';
    const text = 'a\ufffdb\ufffdc\ufffdd 😀';
    put(
      record(
        [
          sent('alpha', {
            brokerName: odd,
            theirRef: odd,
            formText: odd,
            log: [odd],
            sentLetter: { subject: odd, text: odd },
          }),
        ],
        [waits('alpha', { followUp: 'answer-odd', kind: 'answer', text: odd })],
      ),
    );
    await model.rebuild(zoe);
    expect(await repository.find(zoe, ref('alpha'))).toMatchObject({
      request: { brokerName: text, theirRef: text, formText: text, log: [text], lastEvent: text },
      waiting: [{ text }],
      sent: [{ brokerName: text, subject: text, text }],
    });
    // What is stored is not another text than what is read, so nothing is kept twice.
    await model.rebuild(zoe);
    expect((await storedOf(repository)).sent).toHaveLength(1);
  });
});

describe('[read-model] letters that went', () => {
  const kept = async ({ repository }: World) =>
    (await storedOf(repository)).sent.map(({ subject, text }) => [subject, text]);
  const LETTER = ['Privacy request alpha', 'Dear alpha, delete my data.'];

  it('stay when upstream has their text no longer, or only another subject', async () => {
    const world = await withTwo();
    for (const sentLetter of [
      'unknown',
      { text: 'Dear alpha, delete my data.' },
      { subject: 'Privacy request alpha', text: 'Dear alpha, delete my data.' },
      undefined,
    ] as const) {
      const { sentLetter: _, ...alpha } = sent('alpha');
      world.put(record([sentLetter === undefined ? alpha : { ...alpha, sentLetter }]));
      expect(await world.model.rebuild(zoe)).toMatchObject({ ok: true });
      expect(await kept(world)).toEqual([LETTER]);
    }
  });

  it('are joined by a new letter, which takes the place of none', async () => {
    const world = await withTwo();
    const again = { subject: 'Again', text: 'Dear alpha, I moved.' };
    world.put(record([sent('alpha', { sentLetter: again })]));
    await world.model.rebuild(zoe);
    await world.model.rebuild(zoe);
    expect(await kept(world)).toEqual([LETTER, ['Again', 'Dear alpha, I moved.']]);
  });

  it('are joined by one with the same words and another subject', async () => {
    const world = await withTwo();
    const again = { subject: 'Again', text: 'Dear alpha, delete my data.' };
    world.put(record([sent('alpha', { sentLetter: again })]));
    await world.model.rebuild(zoe);
    expect(await kept(world)).toEqual([LETTER, ['Again', 'Dear alpha, delete my data.']]);
  });

  it('are kept once when the app wrote down where and when they went', async () => {
    const world = await withTwo();
    const { repository, model, put } = world;
    const { byHandOnly: _, ...bravo } = waits('bravo');
    await repository.addSent(zoe, [{ ...bravo, sentAt: SENT_AT }]);
    put(record([sent('alpha'), sent('bravo')], [], 'fingerprint-2'));
    await model.rebuild(zoe);
    expect((await repository.find(zoe, ref('bravo')))?.sent).toEqual([
      { ...bravo, sentAt: SENT_AT },
    ]);
  });

  it('do not hide the first letter behind an answer with the same words', async () => {
    const { repository, model, put } = world();
    const [{ sentLetter }, { byHandOnly: _, ...answer }] = [sent('alpha'), waits('alpha')];
    await repository.addSent(zoe, [{ ...answer, kind: 'answer', followUp: 'answer-wants_id' }]);
    put(record([sent('alpha')]));
    await model.rebuild(zoe);
    expect((await repository.find(zoe, ref('alpha')))?.sent).toMatchObject([
      { followUp: 'answer-wants_id' },
      { kind: 'first-letter', ...(sentLetter as object) },
    ]);
  });
});

describe('[read-model] a read that failed, or that is not the newest', () => {
  const unreadable = new UpstreamError('unreadable-record', 'The record is damaged');
  const gone = new PersonFolderError('missing', `gone: ${MARKER}`, 'this-person');
  const log = ['2026-12-01 written'];
  const older: readonly [string, Folder, string][] = [
    ['is damaged', unreadable, 'cannot-read'],
    ['is not there with its folder', gone, 'cannot-read'],
    ['is not there', { ...record([]), fingerprint: undefined }, 'lost'],
    ['lacks a request whose letter went', record([draft('bravo')], [waits('bravo')]), 'older'],
    ['has it as a draft', record([draft('alpha')], [waits('alpha')]), 'older'],
    ['has another time for it', record([sent('alpha', { sentAt: START })]), 'older'],
    ['lacks a line of its history', record([sent('alpha', { log })]), 'older'],
    ['has another history', record([sent('alpha', { log: [...log, 'a', 'b'] })]), 'older'],
  ];

  it.each(older)(
    'changes no row and says so once when the record %s',
    async (_name, folder, problem) => {
      const { repository, clock, logger, model, put } = await withTwo();
      const before = await storedOf(repository);
      put(folder);
      clock.advanceMs(60_000);
      expect(await model.rebuild(zoe)).toEqual({ ok: false, problem });
      expect(await model.rebuild(zoe)).toEqual({ ok: false, problem });
      expect(await storedOf(repository)).toEqual(before);
      expect(logger.entries).toMatchObject([{ level: 'error', fields: { personId: zoe } }]);
      expect(logger.contains(MARKER)).toBe(false);
    },
  );

  it('passes on what has nothing to do with the folder, such as a database that does not answer', async () => {
    const { repository, logger, model, put } = await withTwo();
    const before = await storedOf(repository);
    const error = new TypeError(MARKER);
    put(error);
    await expect(model.rebuild(zoe)).rejects.toBe(error);
    expect(await storedOf(repository)).toEqual(before);
    // The caller logs it. It would send an operator to the disk.
    expect(logger.entries).toEqual([]);
  });

  const left: RecordMark = { kind: 'left', fingerprint: 'fingerprint-1' };
  const jobId = asJobId('4f0c2a7e-6b1d-4d52-9a83-1e5b7c9d0f21');
  it.each<readonly [string, RecordMark | undefined, UpstreamRecord, readonly string[]]>([
    ['only a record without requests', left, record([]), []],
    ['only that a job began with one', { kind: 'job', jobId, before: 'x' }, record([]), []],
    ['only a request', undefined, record([draft('alpha')]), []],
    ['only a request that is damaged', undefined, record([draft('alpha')]), ['alpha']],
  ])('is lost when it is not there and the app knows %s', async (_name, mark, first, damaged) => {
    const repository = new FakeRequestRepository();
    const { model, put } = world(repository);
    put(first);
    await model.rebuild(zoe);
    if (mark !== undefined) await repository.replaceMark(zoe, { kind: 'none' }, mark);
    for (const name of damaged) repository.damage(zoe, 'request', ref(name));
    const before = await storedOf(repository);
    put({ ...record([]), fingerprint: undefined });
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'lost' });
    expect(await storedOf(repository)).toEqual(before);
  });

  it('is not lost when no job has left one yet', async () => {
    const marks: readonly StoredMark[] = [
      { kind: 'none' },
      { kind: 'job', jobId },
      { kind: 'damaged' },
    ];
    for (const mark of marks) {
      const repository = new FakeRequestRepository();
      if (mark.kind === 'job') await repository.replaceMark(zoe, { kind: 'none' }, mark);
      if (mark.kind === 'damaged') repository.damageMark(zoe);
      const { model } = world(repository);
      expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
      expect((await storedOf(repository)).mark).toEqual(mark);
    }
  });

  it('says why it could not be read, in words that hold nothing personal', async () => {
    const { logger, model, put } = await withTwo();
    put(unreadable);
    await model.rebuild(zoe);
    put(gone);
    await model.rebuild(zoe);
    expect(logger.entries.map(({ fields }) => fields)).toEqual([
      {
        personId: zoe,
        error: 'UpstreamError',
        failure: 'unreadable-record',
        reason: 'The record is damaged',
        problemCode: 'JOB-07',
      },
      {
        personId: zoe,
        error: 'PersonFolderError',
        problem: 'missing',
        affects: 'this-person',
        problemCode: 'JOB-07',
      },
    ]);
  });

  it('is in the log again when it happens again after it worked', async () => {
    const { logger, model, put } = await withTwo();
    for (const folder of [unreadable, record([sent('alpha')]), unreadable]) {
      put(folder);
      await model.rebuild(zoe);
    }
    expect(logger.entries).toHaveLength(2);
  });

  it('goes on with an older copy when the operator says so, and keeps what went', async () => {
    const { repository, logger, model, put } = await withTwo();
    put(record([draft('charlie')], [waits('charlie')]));
    const result = await model.rebuild(zoe, { acceptOlder: true });
    expect(result).toMatchObject({ ok: true });
    expect((await repository.list(zoe)).requests).toMatchObject([{ ref: ref('charlie') }]);
    expect((await storedOf(repository)).sent).toMatchObject([{ ref: ref('alpha') }]);
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    expect(logger.entries).toEqual([]);
  });

  it('does not take the place of a newer one that was saved while it was read', async () => {
    const world = await withTwo();
    const { repository, reading, model, put } = world;
    const newer = record([
      sent('alpha', { log: ['2026-12-01 written', '2026-12-01 sent', 'new'] }),
    ]);
    let reads = 0;
    reading.before = async () => {
      reads += 1;
      if (reads > 1) return;
      // This read already has the old record. Another one overtakes it.
      put(newer);
      expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    };
    const result = await model.rebuild(zoe);
    expect(result).toMatchObject({ ok: true, before: { requests: [{ lastEvent: 'new' }] } });
    expect((await repository.list(zoe)).requests).toMatchObject([{ lastEvent: 'new' }]);
  });

  it('has a reason of its own for somebody who is not there any more, and reads no folder', async () => {
    const repository = new FakeRequestRepository();
    const { logger, reading, model } = world(repository);
    let reads = 0;
    // The first time the person goes while their folder is read, and then they are gone.
    reading.before = () => {
      reads += 1;
      repository.deletePerson(zoe);
    };
    for (let times = 0; times < 2; times += 1) {
      expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'gone' });
    }
    expect(reads).toBe(1);
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('not in the app any more') as string,
        fields: { personId: zoe },
      },
    ]);
  });

  it('gives up when others are always faster, and changes nothing', async () => {
    const { repository, logger, reading, model } = await withTwo();
    reading.before = async () => {
      await repository.addSent(zoe, []);
    };
    const { version: _, lettersVersion: __, ...before } = await storedOf(repository);
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'busy' });
    expect(await storedOf(repository)).toMatchObject(before);
    expect(logger.entries).toMatchObject([{ level: 'error', fields: { personId: zoe } }]);
  });

  it('passes on what goes wrong in the database, and has changed nothing', async () => {
    const repository = new FakeRequestRepository();
    const { logger, model, put } = world(
      Object.assign(Object.create(repository) as RequestRepository, {
        save: () => Promise.reject(new Error('The database is gone')),
      }),
    );
    put(record([sent('alpha')]));
    await expect(model.rebuild(zoe)).rejects.toThrow('The database is gone');
    expect(await repository.list(zoe)).toEqual({
      readAt: undefined,
      requests: [],
      waiting: [],
      damaged: [],
    });
    expect(logger.entries).toEqual([]);
  });
});

describe('[read-model] stored rows that are damaged', () => {
  it('are written again from what upstream has, with one entry in the log', async () => {
    const repository = new FakeRequestRepository();
    const { logger, model, put } = world(repository);
    put(record([sent('alpha'), draft('bravo')], [waits('bravo')]));
    await model.rebuild(zoe);
    const before = await repository.list(zoe);
    repository.damage(zoe, 'request', ref('alpha'));
    expect((await repository.list(zoe)).requests).toHaveLength(1);

    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    await model.rebuild(zoe);

    expect(await repository.list(zoe)).toEqual(before);
    expect(logger.entries).toEqual([
      {
        level: 'warn',
        message: expect.stringContaining('written again') as string,
        fields: { personId: zoe, places: ['request_view.reminder'] },
      },
    ]);
  });
});

describe('[read-model] a damaged row of a request', () => {
  /** Zoe has these. The rows of some are damaged, but not the values that an older copy is told by. */
  async function withDamaged(
    names: readonly string[],
    {
      what = 'request',
      has = [sent('alpha'), draft('bravo')],
    }: { readonly what?: 'request' | 'checksum'; readonly has?: readonly UpstreamRequest[] } = {},
  ) {
    const repository = new FakeRequestRepository();
    const it = world(repository);
    it.put(record(has));
    await it.model.rebuild(zoe);
    for (const name of names) repository.damage(zoe, what, ref(name));
    return { ...it, before: await storedOf(repository) };
  }
  /** It may be the reference that is damaged. */
  const what = 'checksum';
  const two = [sent('alpha'), sent('charlie')];

  it('does not let an older copy through that lacks the request', async () => {
    const { repository, model, put, before } = await withDamaged(['alpha']);
    // Upstream has taken `charlie` off its list since.
    put(record([draft('bravo'), draft('charlie')]));
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
    expect(await storedOf(repository)).toEqual(before);
  });

  it.each([
    ['is a draft again', draft('alpha')],
    ['went at another time', sent('alpha', { sentAt: START })],
    ['lacks a line of its history', sent('alpha', { log: ['2026-12-01 written'] })],
  ])('does not let an older copy through in which the request %s', async (_name, alpha) => {
    const { repository, model, put, before } = await withDamaged(['alpha']);
    put(record([alpha, draft('bravo')]));
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
    expect(await storedOf(repository)).toEqual(before);
  });

  it('does not let a new request take its place when its reference is not what is damaged', async () => {
    const { model, put } = await withDamaged(['alpha']);
    put(record([sent('other'), draft('bravo')]));
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
  });

  it('may go when nothing went for the request', async () => {
    for (const part of ['request', 'checksum'] as const) {
      const { repository, model, put } = await withDamaged(['bravo'], { what: part });
      put(record([sent('alpha')]));
      expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
      expect(await repository.list(zoe)).toMatchObject({ requests: [{}], damaged: [] });
    }
  });

  it('is written again under the right reference when that was the damaged part', async () => {
    const { repository, model, put } = await withDamaged(['alpha'], { what });
    put(record([sent('other'), draft('bravo')]));
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    const { requests } = await repository.list(zoe);
    expect(requests.map((request) => request.ref)).toEqual([ref('bravo'), ref('other')]);
  });

  it('does not take a request that the app knows already for the one with the damaged reference', async () => {
    const { model, put } = await withDamaged(['alpha'], { what, has: two });
    put(record([sent('charlie')]));
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
  });

  it('needs a new request for each damaged reference', async () => {
    const { model, put } = await withDamaged(['alpha', 'charlie'], { what, has: two });
    put(record([sent('other')]));
    expect(await model.rebuild(zoe)).toEqual({ ok: false, problem: 'older' });
    put(record([sent('other'), sent('another')]));
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
  });
});

describe('[read-model] stored letters that are damaged', () => {
  it('go when upstream has sent them since', async () => {
    const repository = new FakeRequestRepository();
    const { model, put } = world(repository);
    put(record([draft('bravo')], [waits('bravo')]));
    await model.rebuild(zoe);
    repository.damage(zoe, 'waiting', ref('bravo'));
    put(record([sent('bravo')], []));
    expect(await model.rebuild(zoe)).toMatchObject({ ok: true });
    expect(await repository.listWaiting(zoe)).toEqual([]);
  });

  it('are written again when they wait', async () => {
    const repository = new FakeRequestRepository();
    const { logger, model, put } = world(repository);
    put(record([sent('alpha'), draft('bravo')], [waits('bravo')]));
    await model.rebuild(zoe);
    repository.damage(zoe, 'waiting', ref('bravo'));
    await expect(repository.listWaiting(zoe)).rejects.toMatchObject({ personId: zoe });
    await model.rebuild(zoe);
    expect(await repository.listWaiting(zoe)).toEqual([waits('bravo')]);
    expect(logger.entries).toMatchObject([{ level: 'warn', fields: { places: ['letter.kind'] } }]);
  });

  it('are left alone when they went, and kept anew if upstream still has them', async () => {
    const repository = new FakeRequestRepository();
    const { logger, model, put } = world(repository);
    put(record([sent('alpha')]));
    await model.rebuild(zoe);
    repository.damage(zoe, 'sent', ref('alpha'));
    for (let times = 0; times < 3; times += 1) await model.rebuild(zoe);
    expect((await repository.find(zoe, ref('alpha')))?.sent).toMatchObject([
      'unreadable',
      sent('alpha').sentLetter,
    ]);
    expect(logger.entries).toEqual([
      {
        level: 'error',
        message: expect.stringContaining('cannot be read') as string,
        fields: { personId: zoe, places: ['letter.kind'] },
      },
    ]);
  });
});

describe('[isolation-rule-1] a rebuild of one person', () => {
  it('leaves everybody else alone, also with the same references', async () => {
    const { repository, model, put } = await withTwo();
    put(record([sent('alpha', { brokerName: 'Of Ben' })]), ben);
    await model.rebuild(ben);
    const [ofZoe, ofBen] = [await storedOf(repository), await storedOf(repository, ben)];
    expect(ofBen.requests).toMatchObject([{ brokerName: 'Of Ben' }]);
    expect(ofZoe.requests).toMatchObject([{ brokerName: 'Broker alpha' }, {}]);

    put(record([sent('alpha', { state: 'done' })], [], 'fingerprint-2'));
    await model.rebuild(zoe);
    expect(await storedOf(repository, ben)).toEqual(ofBen);
  });

  it('logs the problem of each', async () => {
    const { logger, model, put } = await withTwo();
    for (const person of [zoe, ben, zoe, ben]) {
      put(new UpstreamError('disk', 'The disk does not answer'), person);
      await model.rebuild(person);
    }
    expect(logger.entries.map(({ fields }) => fields['personId'])).toEqual([zoe, ben]);
  });
});

describe('[events] what a rebuild notes for the person', () => {
  const jobId = asJobId('4f0c2a7e-6b1d-4d52-9a83-1e5b7c9d0f21');
  const tell = { jobId, kind: 'prepare', startedAt: START } as const;
  const [first, second] = ['0000000a', '0000000b'];
  const one = record([draft(first)], [waits(first)], 'one');
  const both = record([draft(first), draft(second)], [waits(first), waits(second)], 'both');
  const told = (name: string) => ({
    jobId,
    startedAt: START,
    happened: [{ kind: 'letters_ready', payload: { firstLetters: [ref(name)] } }],
  });
  const newsOf = async ({ repository }: World) =>
    (await repository.listNews(zoe)).map(({ news }) => news);

  it('is what changed since the last one, once, and nothing the first time', async () => {
    const it = world();
    it.put(one);
    await it.model.rebuild(zoe, { tell });
    expect(await newsOf(it)).toEqual([]);
    expect(await storedOf(it.repository)).toMatchObject({ readFrom: 'one' });
    it.put(both);
    await Promise.all([it.model.rebuild(zoe, { tell }), it.model.rebuild(zoe, { tell })]);
    await it.model.rebuild(zoe, { tell });
    expect(await newsOf(it)).toEqual([told(second)]);
    expect(await storedOf(it.repository)).toMatchObject({ readFrom: 'both' });
  });

  it('has nothing of a reminder that is kept back', async () => {
    const repository = new FakeRequestRepository();
    const it = world(repository);
    it.put(record([sent(first)]));
    await it.model.rebuild(zoe);
    repository.keepBack(zoe, [ref(first)], START);
    const reminder = waits(first, { kind: 'reminder', followUp: 'reminder' });
    it.put(record([sent(first, { reminder: 'queued' })], [reminder], 'reminded'));
    await it.model.rebuild(zoe, { tell });
    expect(await newsOf(it)).toEqual([]);
    // What the removal tool has is stored all the same: that is what a send would take.
    expect((await storedOf(it.repository)).waiting).toHaveLength(1);
  });

  it('is nothing when nobody says which job it was', async () => {
    const it = world();
    it.put(one);
    await it.model.rebuild(zoe);
    it.put(both);
    await it.model.rebuild(zoe);
    expect(await newsOf(it)).toEqual([]);
  });

  it('is nothing when an older copy takes the place of what was there', async () => {
    const it = world();
    it.put(record([sent(first)]));
    await it.model.rebuild(zoe);
    it.put(both);
    expect(await it.model.rebuild(zoe, { tell, acceptOlder: true })).toMatchObject({ ok: true });
    expect(await newsOf(it)).toEqual([]);
  });

  it('is there when only the time of the last read was damaged', async () => {
    const it = world();
    it.put(one);
    await it.model.rebuild(zoe);
    it.put(both);
    const place = { ref: undefined, place: 'read_model.read_at' };
    const model = new RequestReadModel({
      jobs: noJobsKnown,
      gateway: { readRecord: () => Promise.resolve(both) },
      sendings: nothingInDoubt,
      repository: {
        load: async (person) => {
          const stored = await it.repository.load(person);
          return (
            stored && {
              ...stored,
              readAt: undefined,
              damaged: { ...stored.damaged, record: [place] },
            }
          );
        },
        save: (...given) => it.repository.save(...given),
        listKeptBack: (...given) => it.repository.listKeptBack(...given),
      },
      clock: it.clock,
      logger: it.logger,
    });
    expect(await model.rebuild(zoe, { tell })).toMatchObject({ ok: true, before: {} });
    expect(await newsOf(it)).toEqual([told(second)]);
  });
});

describe('[job-cycle] a rebuild of only what the last job left', () => {
  const left = (fingerprint: string): RecordMark => ({ kind: 'left', fingerprint });
  const only = { onlyAsLeft: true };

  it('reads the record that the job left', async () => {
    const { repository, model } = await withTwo();
    await repository.replaceMark(zoe, { kind: 'none' }, left('fingerprint-1'));
    expect(await model.rebuild(zoe, only)).toMatchObject({ ok: true });
  });

  it('takes in no other record, and says so once', async () => {
    const { repository, logger, model, put } = await withTwo();
    await repository.replaceMark(zoe, { kind: 'none' }, left('fingerprint-1'));
    const before = await storedOf(repository);
    put(record([sent('alpha'), sent('bravo')], [], 'other'));
    for (let times = 0; times < 2; times += 1) {
      expect(await model.rebuild(zoe, only)).toEqual({ ok: false, problem: 'other' });
    }
    expect(await storedOf(repository)).toEqual(before);
    expect(logger.entries).toMatchObject([{ level: 'error', fields: { problemCode: 'JOB-07' } }]);
  });

  it('leaves the person alone while a job is at work, also one that began since', async () => {
    const { repository, logger, model, put, reading } = await withTwo();
    const job: RecordMark = { kind: 'job', jobId: asJobId('job-1'), before: 'fingerprint-1' };
    await repository.replaceMark(zoe, { kind: 'none' }, left('fingerprint-1'));
    put(record([sent('alpha'), sent('bravo')], [], 'half'));
    reading.before = async () => {
      await repository.replaceMark(zoe, left('fingerprint-1'), job);
    };
    const before = { ...(await storedOf(repository)), mark: job };
    expect(await model.rebuild(zoe, only)).toEqual({ ok: false, problem: 'at-work' });
    expect(await model.rebuild(zoe, only)).toEqual({ ok: false, problem: 'at-work' });
    expect(await storedOf(repository)).toEqual(before);
    expect(logger.entries).toEqual([]);
  });
});
