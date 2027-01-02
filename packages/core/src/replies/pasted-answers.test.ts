import {
  FakeJobRepository,
  FakePastedAnswerRepository,
  HELD,
  KillSteps,
  readingWorld,
  sendingWorld,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId, asRequestRef, type JobId, type RequestRef } from '../ids.js';
import type { JobHold, JobResult } from '../jobs/job-handler.js';
import { UpstreamError, type AddReplyResult } from '../ports/upstream.js';
import { PastedAnswers, type PastedAnswersParts } from './pasted-answers.js';
import { ReplyKeeper } from './reply-keeper.js';

const { owner, zoe } = sendingWorld;
/** Stands for what a company wrote. It may be in no log and in no job. */
const MARKER = 'marker-of-what-came-by-post';
const NEVER = new Promise<never>(() => undefined);

interface Run {
  readonly steps?: KillSteps;
  readonly hold?: JobHold;
  readonly more?: Partial<PastedAnswersParts>;
}

/** Zoë, whose letters to two companies have gone. */
async function world() {
  const it = await readingWorld.lettersWent();
  const { clock, gateway, ids, logger, refs, replies } = it;
  // Its own queue: nothing else is in it.
  const jobs = new FakeJobRepository();
  const answers = new FakePastedAnswerRepository(jobs);
  const [ref] = refs;
  if (ref === undefined) throw new Error('No request');
  let last = 0;
  const service = ({ more, steps }: Run = {}) => {
    const around = <Target extends object>(name: string, target: Target): Target =>
      steps === undefined ? target : steps.around(name, target);
    const keeper = new ReplyKeeper({ repository: replies, clock, ids, logger });
    return new PastedAnswers({
      ...{ clock, logger, replies },
      answers: around('answers', answers),
      gateway: around('gateway', gateway),
      keeper: around('keeper', keeper),
      ...more,
    });
  };
  const paste = async (text: string, its: RequestRef = ref): Promise<JobId | undefined> => {
    last += 1;
    const jobId = asJobId(`job-${String(last)}`);
    const pasted = { jobId, ref: its, pastedBy: owner.accountId, pastedAt: clock.now(), text };
    if (!(await answers.add(zoe, pasted)).added) return undefined;
    const about = { personId: zoe, kind: 'act', arguments: { action: 'add-reply' } } as const;
    await jobs.add({
      ...{ id: jobId, ...about, requestedBy: owner.accountId, createdAt: clock.now() },
    });
    return jobId;
  };
  /** The next job, in an app that has just started. Undefined when it is killed in it. */
  const run = async (how: Run = {}): Promise<JobResult | undefined> => {
    const start = { mark: 'mark', startedAt: clock.now(), except: [] };
    const job = await jobs.claimNext(start);
    if (job === undefined) throw new Error('No job waits');
    const its = service(how);
    const { act } = its.around({ act: { run: (each, hold) => its.run(each, hold) } });
    if (act === undefined) throw new Error('There is no handler');
    const { hold = HELD, steps } = how;
    const ended = await Promise.race([act.run(job, hold), steps?.killed ?? NEVER]);
    const queue = service().forgetWith(jobs);
    const times = { exitCode: undefined, finishedAt: clock.now() };
    if (ended === 'killed') {
      const end = { ...times, state: 'failed', failure: 'cut-off' } as const;
      await queue.finish({ id: job.id, mark: 'mark' }, end);
      return undefined;
    }
    await queue.finish(
      { id: job.id, mark: 'mark' },
      ended.outcome === 'done'
        ? { ...times, state: 'done' }
        : { ...times, state: 'failed', failure: ended.failure ?? 'other' },
    );
    return ended;
  };
  /** Another job that could add a reply begins. */
  const settle = async (): Promise<void> => {
    const its = service().around({
      read_replies: { run: () => Promise.resolve({ outcome: 'done' }) },
    });
    const at = { createdAt: clock.now(), startedAt: clock.now(), finishedAt: undefined };
    await its.read_replies?.run(
      {
        ...{ id: asJobId('look'), personId: zoe, kind: 'read_replies', state: 'running' },
        ...{ arguments: {}, requestedBy: undefined, exitCode: undefined, failure: undefined },
        ...at,
      },
      HELD,
    );
  };
  const given = () => gateway.calls.filter(({ method }) => method === 'addReply').length;
  const inTool = async (): Promise<readonly string[]> => {
    const { requests } = await gateway.readRecord(zoe);
    return (requests.find((each) => each.ref === ref)?.replyLines ?? []).map(({ kind }) => kind);
  };
  return { ...it, answers, jobs, ref, paste, run, service, settle, given, inTool };
}

describe('[reply-classes] an answer that somebody pasted', () => {
  it('is given to the removal tool once, and is stored with its words', async () => {
    const it = await world();
    await it.paste(`Dear Zoë, ${MARKER}`);
    expect(await it.run()).toEqual({ outcome: 'done' });
    expect(it.given()).toBe(1);
    expect(await it.stored()).toMatchObject([
      { ref: it.ref, origin: 'pasted', content: { text: `Dear Zoë, ${MARKER}`, sender: '' } },
    ]);
    expect((await it.stored())[0]?.kind).toBe((await it.inTool())[0]);
    expect(it.answers.texts).toEqual([]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('is never given twice, also not when a look at the mailbox has its text', async () => {
    const it = await world();
    await it.paste(MARKER);
    await it.run();
    expect(await it.paste(` ${MARKER.toUpperCase()}\n`)).toBeUndefined();

    const other = await world();
    other.receive(other.ref, 'wants_id', {
      content: {
        ...{ sender: 'Privacy team', subject: 'Re', text: `\n${MARKER}  again` },
        ...{ isCut: false, hasAttachments: false },
      },
    });
    await other.look();
    await other.paste(`${MARKER} again`);
    expect(await other.run()).toEqual({ outcome: 'failed', failure: 'same-answer' });
    expect(other.given()).toBe(0);
    expect(await other.stored()).toHaveLength(1);
  });

  it('keeps no words when the person wants none, and says all the same that an answer came', async () => {
    const it = await world();
    await it.paste(MARKER);
    await it.replies.chooseReplyTexts(zoe, 'nothing', 0);
    expect(await it.run()).toEqual({ outcome: 'done' });
    expect(await it.stored()).toMatchObject([{ origin: 'pasted', content: 'switched-off' }]);
    expect(it.answers.texts).toEqual([]);
  });

  it('keeps its words with "pasted", and none of them while the choice is damaged', async () => {
    const it = await world();
    await it.replies.chooseReplyTexts(zoe, 'pasted', 0);
    await it.paste(MARKER);
    await it.run();
    expect(await it.stored()).toMatchObject([{ content: { text: MARKER } }]);
    it.replies.damageChoice(zoe);
    await it.paste(`${MARKER} 2`);
    expect(await it.run()).toEqual({ outcome: 'done' });
    expect(JSON.stringify(await it.stored())).not.toContain(`${MARKER} 2`);
    expect(await it.inTool()).toHaveLength(2);
  });

  it('changes nothing when it names a request to another company', async () => {
    const it = await world();
    const text = `About ${String(it.refs[1])}: ${MARKER}`;
    await it.paste(text);
    expect(await it.run()).toEqual({ outcome: 'failed', failure: 'which-request' });
    expect([await it.stored(), await it.inTool(), it.answers.texts]).toEqual([[], [], []]);
    // It was not noted, so nothing keeps the person from pasting it again.
    expect(await it.paste(text)).toBeDefined();
  });

  it('goes nowhere when the request is not there, or the job lost its person', async () => {
    const it = await world();
    await it.paste(MARKER, asRequestRef('req-0badbad0'));
    expect(await it.run()).toEqual({ outcome: 'failed', failure: 'letters-changed' });
    await it.paste(MARKER);
    const hold = { ...HELD, confirm: () => Promise.resolve(false) };
    expect(await it.run({ hold })).toEqual({ outcome: 'failed' });
    expect(it.given()).toBe(0);
    expect(it.answers.texts).toEqual([]);
  });

  it('is not noted without its text', async () => {
    const it = await world();
    const jobId = await it.paste(MARKER);
    await it.answers.remove(zoe, jobId ?? asJobId('none'));
    expect(await it.run()).toEqual({ outcome: 'failed', failure: 'not-started' });
    expect(it.given()).toBe(0);
  });
});

describe('[failure-contract] an answer that somebody pasted, when something fails', () => {
  it.each(['recorded', 'not recorded'])(
    'is known from the record of the tool when that fails with the answer %s',
    async (what) => {
      const it = await world();
      const { gateway } = it;
      const addReply = async (
        ...given: Parameters<typeof gateway.addReply>
      ): Promise<AddReplyResult> => {
        if (what === 'recorded') await gateway.addReply(...given);
        throw new UpstreamError('not-finished', 'It was stopped');
      };
      const more = {
        gateway: {
          addReply,
          readRecord: (...given: Parameters<typeof gateway.readRecord>) =>
            gateway.readRecord(...given),
        },
      };
      await it.paste(MARKER);
      if (what === 'recorded') {
        expect(await it.run({ more })).toEqual({ outcome: 'done' });
        expect(await it.stored()).toMatchObject([{ content: { text: MARKER } }]);
        expect(await it.paste(MARKER)).toBeUndefined();
      } else {
        await expect(it.run({ more })).rejects.toThrow('It was stopped');
        expect(await it.stored()).toEqual([]);
        expect(await it.paste(MARKER)).toBeDefined();
      }
      expect(it.logger.contains(MARKER)).toBe(false);
    },
  );

  it('is given at most once wherever the app ends, and the next job says what became of it', async () => {
    const all = new KillSteps();
    const first = await world();
    await first.paste(MARKER);
    await first.run({ steps: all });
    expect(all.taken).toContain('before gateway.addReply');
    expect(all.taken.length).toBeGreaterThan(10);

    for (let step = 0; step < all.taken.length; step += 1) {
      const where = all.taken[step] ?? '';
      const it = await world();
      await it.paste(MARKER);
      expect(await it.run({ steps: new KillSteps(step) }), where).toBeUndefined();
      // Nothing of it is left, and nothing was done a second time.
      expect(it.answers.texts, where).toEqual([]);
      await it.settle();
      await it.settle();
      const recorded = await it.inTool();
      expect(
        (await it.stored()).map(({ kind }) => kind),
        where,
      ).toEqual(recorded);
      expect(it.given(), where).toBe(recorded.length);

      // Whoever pastes it again gets it noted once in all.
      const isTaken = (await it.paste(MARKER)) !== undefined;
      expect(isTaken, where).toBe(recorded.length === 0);
      if (isTaken) expect(await it.run(), where).toEqual({ outcome: 'done' });
      expect(await it.inTool(), where).toHaveLength(1);
      expect(await it.stored(), where).toHaveLength(1);
      expect(it.logger.contains(MARKER), where).toBe(false);
    }
  });

  it('does not take an older reply for a second answer that was cut off', async () => {
    const all = new KillSteps();
    const first = await world();
    await first.paste(MARKER);
    await first.run({ steps: all });
    const step = all.taken.indexOf('before gateway.addReply');

    const it = await world();
    await it.paste('The first answer');
    await it.run();
    await it.paste(MARKER);
    // Words that are new: the tool gets them at the same step as the first ones.
    expect(await it.run({ steps: new KillSteps(step) })).toBeUndefined();
    expect(it.given()).toBe(1);
    await it.settle();
    expect(await it.inTool()).toHaveLength(1);
    expect(await it.stored()).toHaveLength(1);
    // Nothing was noted, so the person can add it again.
    expect(await it.paste(MARKER)).toBeDefined();
    expect(await it.run()).toEqual({ outcome: 'done' });
    expect(await it.inTool()).toHaveLength(2);
    expect(await it.stored()).toHaveLength(2);
  });

  it('leaves no text of a job that never began', async () => {
    const it = await world();
    await it.paste(MARKER);
    const job = await it.jobs.claimNext({ mark: 'm', startedAt: it.clock.now(), except: [] });
    const end = { exitCode: undefined, finishedAt: it.clock.now() };
    const queue = it.service().forgetWith(it.jobs);
    await queue.finish(
      { id: job?.id ?? asJobId('none'), mark: 'm' },
      { ...end, state: 'failed', failure: 'not-allowed' },
    );
    expect(it.answers.texts).toEqual([]);
  });

  it('leaves no text of a job that ended while it waited, because its account was switched off', async () => {
    const it = await world();
    const jobId = await it.paste(MARKER);
    if (jobId === undefined) throw new Error('No job');
    // Not through the queue: whoever switches the account off ends the job in that step.
    const claimed = { mark: 'm', startedAt: it.clock.now(), except: [] };
    await it.jobs.claimNext(claimed);
    const end = { exitCode: undefined, finishedAt: it.clock.now() };
    await it.jobs.finish(
      { id: jobId, mark: 'm' },
      { ...end, state: 'failed', failure: 'not-allowed' },
    );
    expect(it.answers.texts).toHaveLength(1);
    // The runner does this for every failed job, however it ended.
    await it.service().forgetWith(it.jobs).markTold(jobId, it.clock.now());
    expect(it.answers.texts).toEqual([]);
    expect(await it.jobs.listUntold()).toEqual([]);
  });

  it('says in the log that texts could not be deleted, and fails nothing for that', async () => {
    const it = await world();
    const broken = Object.assign(Object.create(it.answers) as typeof it.answers, {
      removeLeft: () => Promise.reject(new Error('The disk is full')),
    });
    await it.service({ more: { answers: broken } }).removeLeft();
    expect(it.logger.entries.at(-1)).toMatchObject({
      level: 'error',
      message: expect.stringContaining('could not be deleted') as string,
    });
  });
});
