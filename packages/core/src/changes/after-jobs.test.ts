import { randomUUID } from 'node:crypto';
import {
  FakeFolderDetails,
  FakeOpenJobs,
  FakeRequestRepository,
  SequentialIdGenerator,
  asUpstream,
  messagesCast,
  messagesSetup,
  nothingInDoubt,
  nobodyIsTold,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import type { Happened } from '../events/raise-events.js';
import { asJobId, type PersonId } from '../ids.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { RequestRepository } from '../ports/request-repository.js';
import { UpstreamError, type MailProblem, type UpstreamRecord } from '../ports/upstream.js';
import { RecordCheck } from '../record-check/record-check.js';
import { RunRecords } from '../record-check/run-records.js';
import { RequestReadModel } from '../requests/read-model.js';
import { draft, record, ref, sent, waits } from '../requests/test-support.js';
import { AfterJobs } from './after-jobs.js';
import { UpToDate } from './up-to-date.js';

const { ann, ben, olive, admin, MARKER, START } = messagesCast;
const [A, B, C] = ['0000000a', '0000000b', '0000000c'];
const NOTHING: UpstreamRecord = { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
/** The first one was written, and so on. */
const ONE = record([draft(A)], [waits(A)], 'one');
const TWO = record([draft(A), draft(B)], [waits(A), waits(B)], 'two');
const SENT = record([sent(A), sent(B)], [], 'sent');
const LOOK_MS = 15_000;

type Call =
  'load' | 'save' | 'addNews' | 'listNews' | 'removeNews' | 'listBehind' | 'raise' | 'listKeptBack';

/**
 * Everything around a job, with a database and folders in memory. `start` is one process of the app, and
 * what the others share is outside it.
 */
function world() {
  const messages = messagesSetup();
  const { clock, timers, logger } = messages;
  const database = new FakeRequestRepository();
  const folders = new Map<PersonId, UpstreamRecord | Error>();
  /** What the database refuses now, and what it never answers. */
  const [away, silent] = [new Set<Call>(), new Set<Call>()];
  const noAnswer = Object.assign(new Error(MARKER), { code: 'ECONNREFUSED' });
  const asked = async <Answer>(call: Call, answer: () => Promise<Answer>): Promise<Answer> => {
    if (silent.has(call)) return new Promise(() => undefined);
    if (away.has(call)) throw noAnswer;
    return answer();
  };
  const repository: Pick<
    RequestRepository,
    | 'load'
    | 'save'
    | 'replaceMark'
    | 'addNews'
    | 'listNews'
    | 'removeNews'
    | 'listBehind'
    | 'listKeptBack'
  > = {
    load: (...given) => asked('load', () => database.load(...given)),
    save: (...given) => asked('save', () => database.save(...given)),
    listKeptBack: (...given) => asked('listKeptBack', () => database.listKeptBack(...given)),
    replaceMark: (...given) => database.replaceMark(...given),
    addNews: (...given) => asked('addNews', () => database.addNews(...given)),
    listNews: (...given) => asked('listNews', () => database.listNews(...given)),
    removeNews: (...given) => asked('removeNews', () => database.removeNews(...given)),
    listBehind: () => asked('listBehind', () => database.listBehind()),
  };
  const readRecord = async (personId: PersonId): Promise<UpstreamRecord> => {
    await Promise.resolve();
    const found = folders.get(personId) ?? NOTHING;
    if (found instanceof Error) throw found;
    return found;
  };
  /** Which mailboxes need a new connection, and since when. */
  const mailboxes: unknown[] = [];
  const raised: unknown[] = [];

  const start = () => {
    const readModel = new RequestReadModel({
      jobs: noJobsKnown,
      ...{ repository, clock, logger },
      gateway: { readRecord },
      sendings: nothingInDoubt,
    });
    const runs = new RunRecords();
    const check = new RecordCheck({
      gateway: { readRecord },
      repository: database,
      readModel,
      jobs: new FakeOpenJobs(),
      runs,
      folderDetails: new FakeFolderDetails(),
      holds: nobodyIsTold,
      clock,
      ids: { newId: randomUUID },
      logger,
    });
    const upToDate = new UpToDate({
      readModel,
      repository,
      events: {
        raise: (...given) =>
          asked('raise', () => {
            raised.push(given);
            return messages.events.raise(...given);
          }),
      },
      mailboxes: {
        needsNewConnection: (...given) => {
          mailboxes.push(given);
          return Promise.resolve();
        },
      },
      ids: new SequentialIdGenerator(),
      timers,
      logger,
    });
    const afterJobs = new AfterJobs({ upToDate, repository, timers });
    const queue = { finish: () => Promise.resolve(true) } as unknown as JobRepository;
    /** Runs a job as the runner does, until its end is saved. In it, upstream leaves the folder so. */
    const job = async (
      id: string,
      left: UpstreamRecord | Error | undefined,
      {
        kind = 'prepare',
        result = { outcome: 'done' },
        personId = ann,
        hold = HOLD,
        ends = true,
      }: {
        readonly kind?: JobKind;
        readonly result?: JobResult | Error;
        readonly personId?: PersonId;
        readonly hold?: JobHold;
        /** False when the app ends before the end of the job is saved. */
        readonly ends?: boolean;
      } = {},
    ): Promise<JobResult> => {
      const inner: JobHandler = {
        run: async () => {
          await asUpstream(
            runs,
            personId,
            () => readRecord(personId),
            () => {
              if (left !== undefined) folders.set(personId, left);
            },
          );
          if (result instanceof Error) throw result;
          return result;
        },
      };
      const guarded = check.guard(afterJobs.around({ [kind]: inner }), queue);
      try {
        const handler = guarded.handlers[kind];
        if (handler === undefined) throw new Error('Expected a handler');
        return await handler.run(jobOf(id, kind, personId), hold);
      } finally {
        if (ends) {
          const end = { state: 'done', exitCode: undefined, finishedAt: START } as const;
          await guarded.repository.finish({ id: asJobId(id), mark: 'mark' }, end);
        }
      }
    };
    return { job, check, upToDate };
  };

  /** What a person is told, as kind and lists, oldest first. */
  const told = async (): Promise<unknown[]> => {
    const page = await messages.messages.list(olive);
    return [...(page?.messages ?? [])].reverse().map(({ kind, payload }) => [kind, payload]);
  };
  return {
    ...{ clock, timers, logger, database, folders, away, silent, mailboxes, raised, start, told },
    stored: async (personId = ann) => database.load(personId),
    /** The start of the app, as `Worker` does it, with its first look. */
    look: async (app: ReturnType<typeof start>): Promise<void> => {
      app.upToDate.start();
      await timers.advance(0);
    },
  };
}

const jobOf = (id: string, kind: JobKind, personId: PersonId): Job => ({
  id: asJobId(id),
  personId,
  kind,
  state: 'running',
  arguments: {},
  requestedBy: olive.accountId,
  createdAt: START,
  startedAt: START,
  finishedAt: undefined,
  exitCode: undefined,
  failure: undefined,
});
const HOLD: JobHold = {
  stop: { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined },
  confirm: () => Promise.resolve(true),
};
const letters = (...names: string[]) => ['letters_ready', { firstLetters: names.map(ref) }];

describe('[job-cycle] the stored list of requests after a job', () => {
  it.each<[string, JobResult | Error]>([
    ['is done', { outcome: 'done' }],
    ['failed', { outcome: 'failed', failure: 'upstream' }],
    ['threw', new Error(MARKER)],
  ])('is up to date, with the time of the update, when it %s', async (_how, result) => {
    const it = world();
    const { job } = it.start();
    const ended = job('job-1', ONE, { result }).catch((error: unknown) => error);
    expect(await ended).toBe(result);
    expect(await it.stored()).toMatchObject({ readAt: START, readFrom: 'one', requests: [{}] });
    it.clock.advanceMs(60_000);
    // Nothing is new after this one, but the time.
    await job('job-2', undefined);
    expect(await it.stored()).toMatchObject({ readAt: it.clock.now(), requests: [{}] });
    expect(await it.told()).toEqual([letters(A)]);
    expect(it.logger.entries).toEqual([]);
    expect(it.timers.count).toBe(0);
  });

  it('gets what the job has to save before, such as the letters that went', async () => {
    const it = world();
    const { job } = it.start();
    await job('job-1', TWO);
    const gone = {
      ref: ref(A),
      kind: 'first-letter',
      brokerName: 'Broker',
      sentAt: START,
    } as const;
    const { text, subject } = waits(A);
    const saveFirst = () =>
      it.database.addSent(ann, [{ ...gone, text, subject, to: 'a@example.org' }]);
    await job('job-2', SENT, { kind: 'send_approved', result: { outcome: 'done', saveFirst } });
    const letter = (await it.stored())?.sent.filter((each) => each.ref === ref(A));
    // In the other order it would be there twice.
    expect(letter).toMatchObject([{ to: 'a@example.org', sentAt: START }]);
    expect(await it.told()).toEqual([
      letters(A, B),
      ['batch_sent', { firstLetters: [ref(A), ref(B)] }],
    ]);
  });

  it('waits while that cannot be saved, and both are done later, each once', async () => {
    const it = world();
    const app = it.start();
    await app.job('job-1', TWO);
    const saved: string[] = [];
    let isAway = true;
    const saveFirst = (): Promise<void> => {
      if (isAway) return Promise.reject(new Error(MARKER));
      saved.push('letters');
      return Promise.resolve();
    };
    const result = { outcome: 'done', saveFirst } as const;
    expect(await app.job('job-2', SENT, { kind: 'send_approved', result })).toEqual(result);
    expect(await it.stored()).toMatchObject({ readFrom: 'two' });
    await it.look(app);
    expect(await it.stored()).toMatchObject({ readFrom: 'two' });
    isAway = false;
    await it.timers.advance(LOOK_MS);
    await it.timers.advance(LOOK_MS);
    expect(saved).toEqual(['letters']);
    expect(await it.stored()).toMatchObject({ readFrom: 'sent' });
    expect(await it.told()).toHaveLength(2);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('holds up the next jobs of that person only, and the log says so once', async () => {
    const it = world();
    const app = it.start();
    const saveFirst = (): Promise<void> => Promise.reject(new TypeError(MARKER));
    const result = { outcome: 'done', saveFirst } as const;
    await app.job('job-1', ONE, { result });
    await it.look(app);
    for (const id of ['job-2', 'job-3']) {
      expect(await app.job(id, TWO)).toEqual({ outcome: 'failed', failure: 'not-started' });
      await it.timers.advance(LOOK_MS);
    }
    expect(it.folders.get(ann)).toBe(ONE);
    expect(await app.job('job-4', ONE, { personId: ben })).toEqual({ outcome: 'done' });
    // Of another person it says so too.
    await app.job('job-5', TWO, { personId: ben, result });
    const holdsUp = it.logger.entries.filter(({ level }) => level === 'error');
    expect(holdsUp).toMatchObject([
      { fields: { personId: ann, jobId: 'job-1', error: 'TypeError', problemCode: 'JOB-07' } },
      { fields: { personId: ben, jobId: 'job-5' } },
    ]);
    expect(holdsUp[0]?.message).toContain('No other job of this person starts');
    expect(it.logger.contains(MARKER)).toBe(false);

    // What the record says is not lost with the app.
    const again = it.start();
    await it.look(again);
    expect(await it.stored()).toMatchObject({ readFrom: 'one' });
    expect(await again.job('job-6', TWO)).toEqual({ outcome: 'done' });
  });

  it.each<Call>(['load', 'save'])(
    'does not change how the job ended when the database refuses %s, and is not tried again there',
    async (call) => {
      const it = world();
      const app = it.start();
      await app.job('job-1', ONE);
      const result = { outcome: 'done', exitCode: 0 } as const;
      let tries = 0;
      const saveFirst = () => {
        it.away.add(call);
        tries += 1;
        return Promise.resolve();
      };
      expect(await app.job('job-2', TWO, { result: { ...result, saveFirst } })).toMatchObject(
        result,
      );
      expect(tries).toBe(1);
      expect(await it.stored()).toMatchObject({ readFrom: 'one' });
      expect(it.logger.entries).toMatchObject([
        { level: 'warn', fields: { personId: ann, code: 'ECONNREFUSED', problemCode: 'JOB-07' } },
      ]);
      // No other job comes, and the app was not started again.
      await it.look(app);
      it.away.clear();
      await it.timers.advance(LOOK_MS);
      expect(await it.stored()).toMatchObject({ readFrom: 'two' });
      expect(await it.told()).toEqual([letters(A), letters(B)]);
      expect(it.logger.entries).toHaveLength(1);
      expect(it.logger.contains(MARKER)).toBe(false);
    },
  );

  it('is not touched by a look while the job is not over, and nothing is saved twice', async () => {
    const it = world();
    const app = it.start();
    await app.job('job-1', ONE);
    let saved = 0;
    const saveFirst = (): Promise<void> => {
      saved += 1;
      return new Promise((resolve) => {
        it.timers.after(5_000, resolve);
      });
    };
    const ended = app.job('job-2', TWO, { result: { outcome: 'done', saveFirst } });
    await it.timers.advance(1_000);
    await it.look(app);
    await it.timers.advance(5_000);
    await ended;
    expect(saved).toBe(1);

    // This one is cut off, as far as the database knows.
    it.away.add('save');
    await app.job('job-3', SENT, { ends: false });
    it.away.clear();
    await it.timers.advance(LOOK_MS);
    expect(await it.stored()).toMatchObject({ readFrom: 'two' });
  });

  it('comes up to date after a restart, when no job comes', async () => {
    const it = world();
    const first = it.start();
    await first.job('job-1', ONE);
    await first.job('job-2', TWO, {
      result: {
        outcome: 'done',
        saveFirst: () => {
          it.away.add('save');
          return Promise.resolve();
        },
      },
    });
    it.away.clear();
    await it.look(it.start());
    expect(await it.stored()).toMatchObject({ readFrom: 'two' });
    expect(await it.told()).toEqual([letters(A), letters(B)]);
  });

  it('comes up to date before the next job, whose own changes are told apart', async () => {
    const it = world();
    const app = it.start();
    await app.job('job-1', ONE);
    const saveFirst = () => {
      it.away.add('save');
      return Promise.resolve();
    };
    await app.job('job-2', TWO, { result: { outcome: 'done', saveFirst } });
    it.away.clear();
    await app.job(
      'job-3',
      record([draft(A), draft(B), draft(C)], [waits(A), waits(B), waits(C)], '3'),
    );
    expect(await it.told()).toEqual([letters(A), letters(B), letters(C)]);
    expect(it.raised.map((given) => (given as unknown[])[1])).toEqual(['job-1', 'job-2', 'job-3']);
  });

  it('holds the person for 10 seconds at most when the database never answers', async () => {
    const it = world();
    const { job } = it.start();
    await job('job-1', ONE);
    const saveFirst = () => {
      it.silent.add('save');
      return Promise.resolve();
    };
    let isOver = false;
    const ended = job('job-2', TWO, { result: { outcome: 'done', saveFirst } }).then((result) => {
      isOver = true;
      return result;
    });
    await it.timers.advance(9_999);
    expect(isOver).toBe(false);
    await it.timers.advance(1);
    expect(await ended).toMatchObject({ outcome: 'done' });
    expect(it.logger.entries).toMatchObject([{ fields: { error: 'NoAnswerInTimeError' } }]);
    expect(it.timers.count).toBe(0);
  });

  it.each([true, false])(
    'takes 2 seconds at most when the app stops (before: %s)',
    async (before) => {
      const it = world();
      const { job } = it.start();
      await job('job-1', ONE);
      const controller = new AbortController();
      const saveFirst = () => {
        it.silent.add('save');
        if (before) controller.abort();
        return Promise.resolve();
      };
      const hold = { ...HOLD, stop: controller.signal };
      let isOver = false;
      const ended = job('job-2', TWO, { hold, result: { outcome: 'failed', saveFirst } }).then(
        () => {
          isOver = true;
        },
      );
      await it.timers.advance(0);
      controller.abort();
      await it.timers.advance(2_000);
      expect(isOver).toBe(true);
      await ended;
      expect(it.timers.count).toBe(0);
    },
  );

  it('is no reason to start a job when it cannot be made right before it', async () => {
    const it = world();
    const { job } = it.start();
    it.away.add('load');
    expect(await job('job-1', ONE)).toEqual({ outcome: 'failed', failure: 'not-started' });
    expect(it.folders.size).toBe(0);
    expect(it.logger.entries).toMatchObject([{ level: 'warn', fields: { personId: ann } }]);
  });

  it('says once what is wrong with the record, tries again, and holds up nobody else', async () => {
    const it = world();
    const app = it.start();
    await app.job('job-1', ONE);
    await app.job('job-2', new UpstreamError('unreadable-record', 'It is damaged'));
    await app.job('job-3', ONE, { personId: ben });
    await it.look(app);
    await it.timers.advance(3 * LOOK_MS);
    const about = it.logger.entries.filter(({ fields }) => fields['problemCode'] === 'JOB-07');
    expect(about).toMatchObject([{ level: 'error', fields: { personId: ann } }]);
    expect(await it.stored(ben)).toMatchObject({ readFrom: 'one' });
  });
});

describe('[events] what a person is told after a job', () => {
  it('is nothing the first time for somebody who has requests, and then what is new', async () => {
    const it = world();
    it.folders.set(ann, ONE);
    await it.database.replaceMark(ann, { kind: 'none' }, { kind: 'left', fingerprint: 'one' });
    await it.start().job('job-1', TWO);
    expect(await it.told()).toEqual([letters(B)]);
  });

  it('is what a first job did for somebody who had nothing', async () => {
    const it = world();
    await it.start().job('job-1', ONE);
    expect(await it.told()).toEqual([letters(A)]);
  });

  it('comes from the first look after an upgrade without a word about what is there', async () => {
    const it = world();
    it.folders.set(ann, ONE);
    await it.database.replaceMark(ann, { kind: 'none' }, { kind: 'left', fingerprint: 'one' });
    await it.look(it.start());
    expect(await it.stored()).toMatchObject({ readFrom: 'one' });
    expect(await it.told()).toEqual([]);
  });

  it.each<Call>(['listNews', 'raise', 'removeNews'])(
    'is told once when the app ends after the list was saved, before %s',
    async (call) => {
      const it = world();
      const first = it.start();
      it.away.add(call);
      await first.job('job-1', ONE);
      expect(await it.stored()).toMatchObject({ readFrom: 'one' });
      it.away.clear();
      const again = it.start();
      await it.look(again);
      await again.job('job-2', undefined);
      expect(await it.told()).toEqual([letters(A)]);
      expect(await it.database.listNews()).toEqual([]);
    },
  );

  it('is told once by two processes that look at the same moment', async () => {
    const it = world();
    it.away.add('raise');
    await it.start().job('job-1', ONE);
    it.away.clear();
    const before = it.logger.entries.length;
    await it.database.replaceMark(
      ann,
      { kind: 'left', fingerprint: 'one' },
      { kind: 'left', fingerprint: 'two' },
    );
    it.folders.set(ann, TWO);
    const [one, other] = [it.start(), it.start()];
    one.upToDate.start();
    other.upToDate.start();
    await it.timers.advance(LOOK_MS);
    const all = await it.told();
    expect(all).toHaveLength(2);
    expect(all).toEqual(expect.arrayContaining([letters(A), letters(B)]));
    expect(it.logger.entries).toHaveLength(before);
  });

  it('is told of a job that was cut off when an admin says "use what is there"', async () => {
    const it = world();
    await it.start().job('job-1', ONE);
    // The app ends in the middle of the next job, after upstream has done its work.
    it.away.add('save');
    await it.start().job('job-2', TWO, { ends: false });
    it.away.clear();
    const app = it.start();
    await it.look(app);
    expect(await it.stored()).toMatchObject({ readFrom: 'one' });
    expect(await app.check.useWhatIsThere(admin, ann, 'two')).toEqual({ ok: true });
    await it.timers.advance(LOOK_MS);
    await app.job('job-3', undefined);
    expect(await it.told()).toEqual([letters(A), letters(B)]);
  });

  it.each<[string, string[], unknown[]]>([
    ['a letter that went', ['<1@example.org>'], [['batch_sent', { firstLetters: [ref(A)] }]]],
    ['a letter that the person marked as sent, about which it says nothing', [], []],
  ])('is right after a restart for %s', async (_what, letterIds, expected) => {
    const it = world();
    const app = it.start();
    await app.job('job-1', ONE);
    const saveFirst = () => {
      it.away.add('save');
      return Promise.resolve();
    };
    const left = record([sent(A, { letterIds })], [], 'went');
    await app.job('job-2', left, { kind: 'act', result: { outcome: 'done', saveFirst } });
    it.away.clear();
    await it.look(it.start());
    expect(await it.stored()).toMatchObject({ readFrom: 'went' });
    expect(await it.told()).toEqual([letters(A), ...expected]);
  });

  it('is nothing of an older copy that an admin has accepted, and later only what is new', async () => {
    const it = world();
    const app = it.start();
    await app.job('job-1', TWO);
    await app.job('job-2', SENT, { kind: 'send_approved' });
    it.folders.set(ann, ONE);
    expect(await app.check.useWhatIsThere(admin, ann, 'one')).toEqual({ ok: true });
    await it.look(app);
    await app.job('job-3', undefined);
    expect(await it.told()).toHaveLength(2);
    await app.job('job-4', TWO);
    expect((await it.told()).at(-1)).toEqual(letters(B));
  });

  it('has also what the job did about a request that could not be read, which is repaired first', async () => {
    const it = world();
    const { job } = it.start();
    await job('job-1', TWO);
    it.database.damage(ann, 'request', ref(A));
    await job('job-2', SENT, { kind: 'send_approved' });
    expect(await it.told()).toEqual([
      letters(A, B),
      ['batch_sent', { firstLetters: [ref(A), ref(B)] }],
    ]);
  });

  it('has everything of a job in one message for each kind', async () => {
    const it = world();
    const happened: Happened[] = [
      { kind: 'letters_ready', payload: { answers: [ref(C)] } },
      { kind: 'reply_received', payload: { requests: [ref(C)] } },
    ];
    await it.start().job('job-1', ONE, { result: { outcome: 'done', happened } });
    expect(await it.told()).toEqual(
      expect.arrayContaining([
        ['letters_ready', { firstLetters: [ref(A)], answers: [ref(C)] }],
        ['reply_received', { requests: [ref(C)] }],
      ]),
    );
    expect(it.raised).toHaveLength(1);
  });

  it('is told of the others when one of them is damaged or cannot be told', async () => {
    const it = world();
    it.away.add('raise');
    const { job } = it.start();
    await job('job-1', ONE);
    await job('job-2', TWO);
    it.away.clear();
    const [first] = await it.database.listNews();
    it.database.damageNews(first?.id ?? 0);
    const before = it.logger.entries.length;
    const app = it.start();
    await it.look(app);
    await it.timers.advance(LOOK_MS);
    expect(await it.told()).toEqual([letters(B)]);
    expect(await it.database.listNews()).toEqual([]);
    expect(it.logger.entries.slice(before)).toMatchObject([
      { level: 'error', fields: { personId: ann, problemCode: 'JOB-07' } },
    ]);
  });
});

describe('[notify-privacy] what a job says itself', () => {
  it('is refused as a whole when it holds anything but references, and the job counts', async () => {
    const it = world();
    const happened = [
      { kind: 'reply_received', payload: { requests: [MARKER], text: MARKER } },
    ] as unknown as Happened[];
    const result = { outcome: 'done', happened } as const;
    expect(await it.start().job('job-1', ONE, { result })).toEqual(result);
    expect(await it.told()).toEqual([letters(A)]);
    expect(it.logger.entries).toMatchObject([
      { level: 'error', fields: { error: 'EventError', jobId: 'job-1' } },
    ]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });
});

describe('[events] a mailbox that refuses the password', () => {
  it('raises an event, needs a new connection, and is why the job failed', async () => {
    const it = world();
    const result = { outcome: 'failed', stopped: 'wrong-password' } as const;
    const ended = await it.start().job('job-1', undefined, { kind: 'read_replies', result });
    expect(ended).toMatchObject({ outcome: 'failed', failure: 'wrong-password' });
    expect(await it.told()).toEqual([['credentials_failed', {}]]);
    expect(it.mailboxes).toEqual([[ann, START]]);
  });

  it('is noted after a restart when the database was away, also if the record is damaged', async () => {
    const it = world();
    it.away.add('raise');
    const result = { outcome: 'failed', stopped: 'wrong-password' } as const;
    const damaged = new UpstreamError('unreadable-record', 'It is damaged');
    await it.start().job('job-1', damaged, { kind: 'read_replies', result });
    expect(it.mailboxes).toEqual([]);
    it.away.clear();
    await it.look(it.start());
    expect(await it.told()).toEqual([['credentials_failed', {}]]);
    expect(it.mailboxes).toEqual([[ann, START]]);
  });

  it.each<MailProblem | undefined>(['server-unreachable', 'sender-refused', undefined])(
    'is another thing than %s, after which the same password works again',
    async (stopped) => {
      const it = world();
      const result = { outcome: 'failed', ...(stopped === undefined ? {} : { stopped }) } as const;
      expect(await it.start().job('job-1', undefined, { result })).toEqual(result);
      expect(await it.told()).toEqual([]);
      expect(it.mailboxes).toEqual([]);
    },
  );
});

describe('[job-cycle] the look at what is still to do', () => {
  it('ends with the app, and starts nothing new after that', async () => {
    const it = world();
    const app = it.start();
    await it.look(app);
    await app.upToDate.stop();
    expect(it.timers.count).toBe(0);
    it.away.add('listBehind');
    await it.timers.advance(10 * LOOK_MS);
    expect(it.logger.entries).toEqual([]);
  });

  it('keeps the app for 5 seconds at most when the database never answers', async () => {
    const it = world();
    const app = it.start();
    it.silent.add('listBehind');
    await it.look(app);
    let isOver = false;
    const stopped = app.upToDate.stop().then(() => {
      isOver = true;
    });
    await it.timers.advance(4_999);
    expect(isOver).toBe(false);
    await it.timers.advance(1);
    await stopped;
    expect(it.timers.count).toBe(0);
  });

  it('goes on after the database was away, with one entry in the log for each time', async () => {
    const it = world();
    await it.look(it.start());
    for (let times = 0; times < 2; times += 1) {
      it.away.add('listBehind');
      await it.timers.advance(3 * LOOK_MS);
      it.away.clear();
      await it.timers.advance(LOOK_MS);
    }
    expect(it.logger.entries).toHaveLength(2);
    expect(it.logger.contains(MARKER)).toBe(false);
  });
});
