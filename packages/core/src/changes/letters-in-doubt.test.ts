import { randomUUID } from 'node:crypto';
import {
  FakeEventRepository,
  FakeFolderDetails,
  FakeOpenJobs,
  FakeTimers,
  SequentialIdGenerator,
  asUpstream,
  sendingWorld,
  nobodyIsTold,
  noJobsKnown,
} from '@unlisted/testing';
import { describe, expect, it, vi } from 'vitest';
import { Events } from '../events/raise-events.js';
import { asJobId } from '../ids.js';
import type { JobHandler, JobHold, JobResult } from '../jobs/job-handler.js';
import type { Job, JobKind } from '../jobs/job.js';
import { Messages } from '../events/messages.js';
import type { JobRepository } from '../ports/job-repository.js';
import type { UpstreamRecord, UpstreamRequest, WaitingLetter } from '../ports/upstream.js';
import { RecordCheck } from '../record-check/record-check.js';
import { RunRecords } from '../record-check/run-records.js';
import { RequestReadModel } from '../requests/read-model.js';
import { draft, record, sent, went } from '../requests/test-support.js';
import { OpenQuestions } from '../sending/open-questions.js';
import { AfterJobs } from './after-jobs.js';
import { UpToDate } from './up-to-date.js';

const { FIRST, NOW, REMINDER, SECOND, owner, stranger: admin, world, zoe } = sendingWorld;

const of = ({ ref, brokerName }: WaitingLetter) => ({ ref, brokerName, brokerKey: `key-${ref}` });
const waiting = (its: WaitingLetter): UpstreamRequest => draft('x', of(its));
const gone = (its: WaitingLetter, more: Partial<UpstreamRequest> = {}): UpstreamRequest =>
  sent('x', { ...of(its), sentLetter: { subject: its.subject, text: its.text }, ...more });

/** What is in the folder: before the send, when the app was killed in it, and after each answer. */
const REMINDED = gone({ ...REMINDER, text: 'The first letter' }, { reminder: 'queued' });
const BEFORE = record(
  [waiting(FIRST), waiting(SECOND), REMINDED],
  [FIRST, SECOND, REMINDER],
  'before',
);
const KILLED = record([gone(FIRST), waiting(SECOND), REMINDED], [SECOND, REMINDER], 'killed');
/** Upstream has no id of a letter that somebody marked. */
const SECOND_MARKED = gone(SECOND, { letterIds: [] });
const MARKED = record([gone(FIRST), SECOND_MARKED, REMINDED], [REMINDER], 'marked');
const DONE = record(
  [gone(FIRST), SECOND_MARKED, went(REMINDED, 'reminder', { reminder: 'sent' })],
  [],
  'done',
);

/** Zoë, with everything around her jobs as the server puts it together. `start` is one process. */
async function around() {
  const it = await world([FIRST, SECOND, REMINDER]);
  const { access, clock, jobs, logger, requests, sendings } = it;
  const timers = new FakeTimers();
  // For all processes, as no id comes twice.
  const ids = new SequentialIdGenerator();
  const events = new FakeEventRepository(it.people, [owner]).addPerson(zoe);
  let folder: UpstreamRecord = BEFORE;
  await requests.replaceMark(zoe, { kind: 'none' }, { kind: 'left', fingerprint: 'before' });
  const gateway = { readRecord: () => Promise.resolve(folder) };

  const start = () => {
    const readModel = new RequestReadModel({
      jobs: noJobsKnown,
      gateway,
      repository: requests,
      sendings,
      clock,
      logger,
    });
    const runs = new RunRecords();
    const check = new RecordCheck({
      ...{ gateway, repository: requests, readModel, runs, logger },
      jobs: new FakeOpenJobs(),
      folderDetails: new FakeFolderDetails(),
      holds: nobodyIsTold,
      clock,
      ids: { newId: randomUUID },
    });
    const upToDate = new UpToDate({
      ...{ readModel, repository: requests, ids, timers, logger },
      events: new Events({
        ...{ repository: events, access, clock, ids, logger },
        outside: { send: () => undefined },
      }),
      mailboxes: { needsNewConnection: () => Promise.resolve() },
    });
    const afterJobs = new AfterJobs({ upToDate, repository: requests, timers });
    const questions = new OpenQuestions({ sendings, readModel, logger });
    /** Runs a job. In it, upstream leaves this in the folder. */
    const job = async (
      id: string,
      kind: JobKind,
      left: UpstreamRecord,
      { work = () => Promise.resolve({ outcome: 'done' }), action }: Doing = {},
    ): Promise<JobResult> => {
      const inner: JobHandler = {
        run: () =>
          asUpstream(runs, zoe, gateway.readRecord, async () => {
            const result = await work(() => (folder = left));
            folder = left;
            return result;
          }),
      };
      const queue = { finish: () => Promise.resolve(true) } as unknown as JobRepository;
      const guarded = check.guard(afterJobs.around(questions.guard({ [kind]: inner })), queue);
      const its = { id: asJobId(id), personId: zoe, kind, arguments: { action }, startedAt: NOW };
      const result = await guarded.handlers[kind]?.run(its as unknown as Job, HOLD);
      await guarded.repository.finish({ id: asJobId(id), mark: 'mark' }, END);
      if (result === undefined) throw new Error('Expected a handler');
      return result;
    };
    return { job, check, upToDate };
  };

  const told = async (): Promise<unknown[]> => {
    const page = await new Messages({ repository: events, access, clock, logger }).list(owner);
    return [...(page?.messages ?? [])].reverse().map(({ kind, payload }) => [kind, payload]);
  };
  const look = async (app: ReturnType<typeof start>): Promise<void> => {
    app.upToDate.start();
    await timers.advance(0);
  };
  /** The jobs that the answers queued. What they do is up to the test. */
  const endQueued = async (): Promise<void> => {
    for (;;) {
      const queued = await jobs.claimNext({ mark: 'mark', startedAt: NOW, except: [] });
      if (queued === undefined) return;
      await jobs.finish({ id: queued.id, mark: 'mark' }, END);
    }
  };
  return { ...it, start, told, look, endQueued };
}
interface Doing {
  /** What the job does. It can leave the folder as it is to be before its end. */
  readonly work?: (leave: () => void) => Promise<JobResult>;
  readonly action?: string;
}
const END = { state: 'done', exitCode: undefined, finishedAt: NOW } as const;
const HOLD: JobHold = {
  stop: { aborted: false, addEventListener: () => undefined, removeEventListener: () => undefined },
  confirm: () => Promise.resolve(true),
};

describe('[events] letters of which nobody knows after a crash whether they went', () => {
  it('are asked about, and every change is told once', async () => {
    const it = await around();
    const first = it.start();
    await first.job('job-0', 'read_replies', BEFORE);
    const already = (await it.told()).length;
    const since = async () => (await it.told()).slice(already);

    // One letter goes, and the app is killed. Nothing after that happens in this process.
    const sendId = await it.approved();
    await new Promise<void>((killed, wrong) => {
      const work = async (leave: () => void): Promise<never> => {
        await it.cutOff(sendId);
        leave();
        killed();
        return new Promise(() => undefined);
      };
      first.job('job-1', 'send_approved', KILLED, { work }).then(() => {
        wrong(new Error('Expected that it never ends'));
      }, wrong);
    });
    it.clock.advanceMs(60_000);
    const app = it.start();
    await it.look(app);
    expect(await since()).toEqual([]);

    expect(await app.check.useWhatIsThere(admin, zoe, 'killed')).toEqual({ ok: true });
    await it.look(app);
    const batch = ['batch_sent', { firstLetters: [FIRST.ref] }];
    expect(await since()).toEqual([batch]);
    // The record tells about the first letter, and nobody has to be asked about that one.
    expect((await it.sendings.listInDoubt(zoe)).map(({ ref }) => ref)).toEqual([
      SECOND.ref,
      REMINDER.ref,
    ]);
    expect(await app.job('job-2', 'prepare', KILLED)).toEqual({
      outcome: 'failed',
      failure: 'letters-in-doubt',
    });

    const answer = (said: 'went' | 'did-not-go', letters: readonly WaitingLetter[]) =>
      it.service.answer(owner, zoe, { sendId, letters, said });
    expect(await answer('went', [SECOND])).toEqual({ ok: true });
    expect(await answer('did-not-go', [REMINDER])).toEqual({ ok: true });
    await it.endQueued();
    // The person knows that it went. The app did not send it now.
    await app.job('job-3', 'act', MARKED, { action: 'mark-sent' });
    expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
    expect(await since()).toEqual([batch]);

    const again = await it.approved();
    await app.job('job-4', 'send_approved', DONE, {
      work: async () => {
        // It only begins here. This job lives on, and says itself what became of the letter.
        await it.cutOff(again);
        const { ref, followUp = '' } = REMINDER;
        const outcomes = [{ ref, followUp, state: 'went' }] as const;
        const end = { at: NOW, mayHaveGone: 'none', tries: 1, isOneMore: false, outcomes } as const;
        return { outcome: 'done', saveFirst: () => it.sendings.end(zoe, again, end, []) };
      },
    });
    const everything = [batch, ['batch_sent', { reminders: [REMINDER.ref] }]];
    expect(await since()).toEqual(everything);

    // Neither a restart nor another job tells any of it again, and each letter is kept once.
    const last = it.start();
    await it.look(last);
    await last.job('job-5', 'read_replies', DONE);
    expect(await since()).toEqual(everything);
    const { sent: kept = [] } = (await it.requests.load(zoe)) ?? {};
    const withAddress = kept.filter(({ to }) => to !== undefined);
    expect(withAddress.map(({ ref }) => ref).sort()).toEqual(
      [FIRST, SECOND, REMINDER].map(({ ref }) => ref),
    );
    expect(kept).toHaveLength(4);
  });

  it('are looked at only after what the send did is noted, also when that did not work at once', async () => {
    const it = await around();
    const app = it.start();
    await app.job('job-0', 'read_replies', BEFORE);
    const already = (await it.told()).length;
    const sendId = await it.approved();
    const saveFirst = vi.fn(() => Promise.resolve(true));
    saveFirst.mockRejectedValueOnce(new Error('No answer'));
    await app.job('job-1', 'send_approved', KILLED, {
      work: async () => {
        await it.cutOff(sendId);
        return { outcome: 'failed', saveFirst };
      },
    });
    expect(await it.told()).toHaveLength(already);

    const result = await app.job('job-2', 'prepare', KILLED);
    expect(result).toEqual({ outcome: 'failed', failure: 'letters-in-doubt' });
    expect((await it.told()).slice(already)).toEqual([
      ['batch_sent', { firstLetters: [FIRST.ref] }],
    ]);
  });
});
