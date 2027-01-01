import { HELD, sendJobWorld, sendingWorld, testHash } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { asJobId, type RequestRef } from '../ids.js';
import type { JobArguments } from '../jobs/job-arguments.js';
import type { JobResult } from '../jobs/job-handler.js';
import {
  UpstreamError,
  type FormProblem,
  type UpstreamGateway,
  type WaitingLetter,
} from '../ports/upstream.js';
import { ActOnLetters, canReport, whatToAct, type ActOnLettersParts } from './act-on-letters.js';
import { fingerprintOf, formFingerprint } from './fingerprints.js';
import type { Said } from './sending.js';

const { helper, owner, shown, zoe } = sendingWorld;
const { sendJob } = sendJobWorld;

type SendJob = Awaited<ReturnType<typeof sendJob>>;
type Gateway = ActOnLettersParts['gateway'];

const gatewayOf = ({ gateway }: SendJob, more: Partial<Gateway> = {}): Gateway => ({
  readRecord: (...given) => gateway.readRecord(...given),
  setAside: (...given) => gateway.setAside(...given),
  markSent: (...given) => gateway.markSent(...given),
  reportForm: (...given) => gateway.reportForm(...given),
  ...more,
});

/** Most jobs here are about letters, and none of those may touch a pasted answer. */
const NO_ANSWERS: ActOnLettersParts['answers'] = {
  run: () => Promise.reject(new Error('This job is not about an answer')),
};
interface HowToRun {
  readonly answers?: ActOnLettersParts['answers'];
  readonly by?: typeof owner;
  readonly confirm?: boolean;
  readonly gateway?: Gateway;
}

let last = 0;
/** Runs the job, saves what it says and reads the record again, as the app does after each job. */
async function act(
  it: SendJob,
  about: JobArguments,
  { answers = NO_ANSWERS, by = owner, confirm = true, gateway = gatewayOf(it) }: HowToRun = {},
): Promise<JobResult> {
  const { audit, clock, jobs, logger, requests, sendings } = it;
  const handler = new ActOnLetters({
    ...{
      access: it.access,
      answers,
      audit,
      gateway,
      hash: testHash,
      ids: it.ids,
      logger,
      requests,
      sendings,
    },
  });
  last += 1;
  const id = asJobId(`act-${String(last)}`);
  await jobs.add({
    ...{ id, personId: zoe, kind: 'act', arguments: about },
    ...{ requestedBy: by.accountId, createdAt: clock.now() },
  });
  const job = await jobs.claimNext({ mark: 'mark', startedAt: clock.now(), except: [] });
  if (job === undefined) throw new Error('No job waits');
  const result = await handler.run(job, { ...HELD, confirm: () => Promise.resolve(confirm) });
  await result.saveFirst?.();
  // Its answer was lost, so it comes again.
  await result.saveFirst?.();
  await it.readModel.rebuild(zoe);
  const failed = { state: 'failed', failure: result.failure ?? 'other' } as const;
  await jobs.finish(
    { id: job.id, mark: 'mark' },
    {
      ...{ exitCode: undefined, finishedAt: clock.now() },
      ...(result.outcome === 'done' ? { state: 'done' } : failed),
    },
  );
  return result;
}

const skipped = async (it: SendJob) =>
  (await it.audit.list(zoe)).entries.filter(({ action }) => action === 'letter-skipped');
const sentOf = async (it: SendJob, ref: RequestRef | undefined) =>
  ((await it.requests.load(zoe))?.sent ?? []).filter((each) => each.ref === ref);

describe('[review-approve] setting letters aside without sending', () => {
  it('has the removal tool leave out what was shown, and says who did it', async () => {
    const it = await sendJob();
    const [first, second, third] = await it.waiting();
    const about = whatToAct('set-aside', [first, second].flatMap(known).map(shown));
    expect(await act(it, about)).toMatchObject({ outcome: 'done' });
    expect(await it.waiting()).toEqual([third]);
    expect(await skipped(it)).toHaveLength(2);
    expect((await skipped(it))[0]).toMatchObject({ accountId: owner.accountId });
    expect(it.delivered()).toEqual([]);
  });

  it('leaves everything as it is for a letter that changed, and goes on with the others', async () => {
    const it = await sendJob();
    const [first, second, third] = (await it.waiting()).flatMap(known);
    if (first === undefined || second === undefined) throw new Error('No letters');
    const changed = { ...shown(first), fingerprint: testHash.sha256('an older text') };
    const result = await act(it, whatToAct('set-aside', [changed, shown(second)]));
    expect(result).toMatchObject({ outcome: 'failed', failure: 'letters-changed' });
    expect(await it.waiting()).toEqual([first, third]);
    expect(await skipped(it)).toMatchObject([{ details: { request: second.ref } }]);
  });

  it('is only for the owner of the person, until a helper can be allowed it', async () => {
    const it = await sendJob();
    const waiting = await it.waiting();
    const about = whatToAct('set-aside', waiting.map(shown));
    expect(await act(it, about, { by: helper })).toEqual({
      outcome: 'failed',
      failure: 'not-allowed',
    });
    expect(await it.waiting()).toEqual(waiting);
  });

  it('keeps what was done when the removal tool fails in the middle', async () => {
    const it = await sendJob();
    const waiting = await it.waiting();
    const setAside: UpstreamGateway['setAside'] = (personId, letter, stop) =>
      letter.ref === waiting[1]?.ref
        ? Promise.reject(new UpstreamError('no-sandbox', 'It cannot start'))
        : it.gateway.setAside(personId, letter, stop);
    const gateway = gatewayOf(it, { setAside });
    const about = whatToAct('set-aside', waiting.map(shown));
    expect(await act(it, about, { gateway })).toMatchObject({
      outcome: 'failed',
      failure: 'system',
    });
    expect(await it.waiting()).toEqual(waiting.slice(1));
    expect(await skipped(it)).toHaveLength(1);
  });
});

describe('[manual-send] marking letters that the person sent themselves', () => {
  it('has the removal tool count them as sent, and keeps each of them once', async () => {
    const it = await sendJob({ first: 1, answers: 1 });
    const [answer, first] = await it.waiting();
    const about = whatToAct('mark-sent', [first, answer].flatMap(known).map(shown));
    expect(await act(it, about, { by: helper })).toMatchObject({ outcome: 'done' });
    expect(await it.waiting()).toEqual([]);
    expect(await sentOf(it, first?.ref)).toMatchObject([{ text: first?.text }]);
    const kept = (await sentOf(it, answer?.ref)).filter(({ followUp }) => followUp !== undefined);
    // Upstream keeps no text of an answer, so it comes from the app. Nobody knows when it went.
    expect(kept).toEqual([
      {
        ...{ ref: answer?.ref, followUp: 'answer-wants_id', kind: 'answer' },
        ...{ brokerName: answer?.brokerName, subject: answer?.subject, text: answer?.text },
      },
    ]);
    expect(it.delivered()).toEqual([]);
  });

  it('does it for a form too, when its text is the one that was shown', async () => {
    const it = await sendJob({ first: 1 });
    it.gateway.brokers = [{ key: 'form', name: 'Form', form: 'https://form.example.org' }];
    await it.gateway.prepare(
      zoe,
      { brokers: 'all', workContacts: false, mayHaveGone: [] },
      HELD.stop,
    );
    const find = async () =>
      (await it.gateway.readRecord(zoe)).requests.find(({ via }) => via === 'form');
    const { formText = '', ref } = (await find()) ?? {};
    if (ref === undefined) throw new Error('No form');
    const other = { ref, fingerprint: formFingerprint({ ref, formText: 'another' }, testHash) };
    expect(await act(it, whatToAct('mark-sent', [other]))).toMatchObject({
      failure: 'letters-changed',
    });
    expect((await find())?.state).toBe('draft');
    const right = { ref, fingerprint: formFingerprint({ ref, formText }, testHash) };
    expect(await act(it, whatToAct('mark-sent', [right]))).toMatchObject({ outcome: 'done' });
    expect((await find())?.state).toBe('sent');
  });

  it('does nothing when the job lost its person', async () => {
    const it = await sendJob();
    const waiting = await it.waiting();
    const about = whatToAct('mark-sent', waiting.map(shown));
    expect(await act(it, about, { confirm: false })).toMatchObject({ outcome: 'failed' });
    expect(await it.waiting()).toEqual(waiting);
  });

  it.each<[string, JobArguments]>([
    ['no letters', { action: 'set-aside' }],
    ['letters without what was shown', { action: 'mark-sent', letters: ['req-00000001'] }],
    [
      'more letters than fingerprints',
      {
        action: 'mark-sent',
        letters: ['req-00000001', 'req-00000002'],
        shown: [testHash.sha256('x')],
      },
    ],
    ['nothing to do', {}],
    ['a problem with a form', { action: 'report-form', letters: ['req-00000001'] }],
  ])('does nothing for a job with %s', async (_what, about) => {
    const it = await sendJob();
    const waiting = await it.waiting();
    expect(await act(it, about)).toEqual({ outcome: 'failed', failure: 'not-started' });
    expect(await it.waiting()).toEqual(waiting);
  });
});

/** Zoë, for whom a company with a form waits. */
async function withForm() {
  const it = await sendJob({ first: 1 });
  it.gateway.brokers = [{ key: 'form', name: 'Form', form: 'https://form.example.org' }];
  await it.gateway.prepare(
    zoe,
    { brokers: 'all', workContacts: false, mayHaveGone: [] },
    HELD.stop,
  );
  const form = async () => {
    const found = (await it.gateway.readRecord(zoe)).requests.find(({ via }) => via === 'form');
    if (found === undefined) throw new Error('No form');
    return found;
  };
  const { formText = '', ref } = await form();
  const seen = { ref, fingerprint: formFingerprint({ ref, formText }, testHash) };
  const report = (problem: FormProblem, its = seen) =>
    act(it, { ...whatToAct('report-form', [its]), problem });
  return { ...it, form, report, seen };
}

describe('[action-cards] what the person says about a form', () => {
  it('reaches the removal tool, and the form waits no more until they want it again', async () => {
    const { form, report } = await withForm();
    expect(await report('broken')).toEqual({ outcome: 'done' });
    expect((await form()).state).toBe('form_blocked');
    expect(await report('broken')).toMatchObject({ failure: 'letters-changed' });
    expect(await report('try-again')).toEqual({ outcome: 'done' });
    expect((await form()).state).toBe('draft');
    expect(await report('try-again')).toMatchObject({ failure: 'letters-changed' });
  });

  it('is only about the form that was on the screen', async () => {
    const { form, gateway, report, seen } = await withForm();
    const other = { ...seen, fingerprint: 'f'.repeat(64) };
    expect(await report('demands-id', other)).toMatchObject({ failure: 'letters-changed' });
    expect((await form()).state).toBe('draft');
    expect(gateway.calls.some(({ method }) => method === 'reportForm')).toBe(false);
  });

  it('asks for an ID only once: the second time can make a final notice', () => {
    const waits = { formText: 'Please delete', state: 'form' };
    expect(canReport('demands-id', waits)).toBe(true);
    expect(canReport('demands-id', { ...waits, formDemandsId: true })).toBe(false);
    expect(canReport('broken', { ...waits, formDemandsId: true })).toBe(true);
    expect(canReport('broken', { state: 'form' })).toBe(false);
  });
});

describe('[reply-classes] an answer to a letter that still waits here', () => {
  /** Notes what the removal tool had waiting when the answer was given. */
  const answersOf = (it: SendJob) => {
    const waitedThen: number[] = [];
    const run = async (): Promise<JobResult> => {
      waitedThen.push((await it.waiting()).length);
      return { outcome: 'done' };
    };
    return { answers: { run }, waitedThen };
  };

  it('marks exactly the letter that the person says they sent, and then gives the answer', async () => {
    const it = await sendJob({ first: 2 });
    const [first, second] = await it.waiting();
    const { answers, waitedThen } = answersOf(it);
    const about = whatToAct('add-reply', [first].flatMap(known).map(shown));
    expect(await act(it, about, { answers })).toMatchObject({ outcome: 'done' });
    expect(waitedThen).toEqual([1]);
    expect(await it.waiting()).toEqual([second]);
    expect(await sentOf(it, first?.ref)).toMatchObject([{ text: first?.text }]);
  });

  it('gives no answer and marks nothing when that letter changed', async () => {
    const it = await sendJob({ first: 1 });
    const [first] = await it.waiting();
    const { answers, waitedThen } = answersOf(it);
    const about = whatToAct('add-reply', [first].flatMap(known).map(shown));
    await it.rewriteLetters();
    expect(await act(it, about, { answers })).toMatchObject({ failure: 'letters-changed' });
    expect(waitedThen).toEqual([]);
    expect(await it.waiting()).toHaveLength(1);
  });

  it('marks nothing without that word of the person', async () => {
    const it = await sendJob({ first: 1 });
    const { answers, waitedThen } = answersOf(it);
    expect(await act(it, { action: 'add-reply' }, { answers })).toEqual({ outcome: 'done' });
    expect([waitedThen, (await it.waiting()).length]).toEqual([[1], 1]);
  });

  it('does nothing with two letters, or without what was shown', async () => {
    const it = await sendJob({ first: 2 });
    const { answers, waitedThen } = answersOf(it);
    const all = whatToAct('add-reply', (await it.waiting()).map(shown));
    const { shown: _, ...without } = whatToAct(
      'add-reply',
      (await it.waiting()).slice(1).map(shown),
    );
    for (const about of [all, without]) {
      expect(await act(it, about, { answers })).toEqual({
        outcome: 'failed',
        failure: 'not-started',
      });
    }
    expect([waitedThen, (await it.waiting()).length]).toEqual([[], 2]);
  });
});

describe('[failure-contract] telling the removal tool what the person said about letters in doubt', () => {
  const TELL: JobArguments = { action: 'mark-sent' };

  /** A send that was cut off, and what the person says about each of its letters. */
  async function cutOff(it: SendJob) {
    it.gateway.cutOff = 'any';
    const sendId = await it.approved();
    await it.run();
    const letters = await it.sendings.listInDoubt(zoe);
    const say = (said: Said, ...which: readonly number[]) =>
      it.service.answer(owner, zoe, {
        sendId,
        said,
        letters: which.map((index) => {
          const { followUp, ref } = letters[index] ?? { ref: 'none' as RequestRef };
          return { ref, ...(followUp === undefined ? {} : { followUp }) };
        }),
      });
    /** The one that `answer` has queued. */
    const tell = async (gateway?: Gateway) => {
      const job = await it.jobs.claimNext({ mark: 'x', startedAt: new Date(0), except: [] });
      expect(job).toMatchObject({ kind: 'act', arguments: TELL });
      if (job === undefined) throw new Error('No job waits');
      const end = { exitCode: undefined, finishedAt: new Date(0), state: 'done' } as const;
      await it.jobs.finish({ id: job.id, mark: 'x' }, end);
      return act(it, TELL, gateway === undefined ? {} : { gateway });
    };
    return { letters, say, tell };
  }

  it('marks each letter that went, so that it does not wait any more', async () => {
    const it = await sendJob({ first: 2, answers: 1 });
    const waiting = await it.waiting();
    const { say, tell } = await cutOff(it);
    expect(await say('went', 0, 1)).toEqual({ ok: true });
    expect(await say('did-not-go', 2)).toEqual({ ok: true });
    expect(await tell()).toMatchObject({ outcome: 'done' });
    expect(await it.waiting()).toEqual(waiting.slice(2));
    expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
    // Each is in the list of what went once: `answer` has put it there.
    for (const { ref, text } of waiting.slice(0, 2)) {
      expect((await sentOf(it, ref)).filter((each) => each.text === text)).toHaveLength(1);
    }
    // The rest needs a new approval, and is the only thing that goes.
    it.gateway.cutOff = undefined;
    const before = it.delivered().length;
    await it.approved();
    expect(await it.run()).toMatchObject({ outcome: 'done' });
    expect(it.delivered().slice(before)).toEqual(waiting.slice(2));
  });

  it('marks none of which the person said nothing, or that they cannot tell', async () => {
    const it = await sendJob();
    const waiting = await it.waiting();
    const { say, tell } = await cutOff(it);
    await say('went', 1);
    await say('cannot-tell', 2);
    expect(await tell()).toMatchObject({ outcome: 'done' });
    expect(await it.waiting()).toEqual([waiting[0], waiting[2]]);
    expect((await it.sendings.listInDoubt(zoe)).map(({ state }) => state)).toEqual([
      'open',
      'cannot-tell',
    ]);
  });

  it('marks an answer before the first letter of the same request', async () => {
    const it = await sendJob({ first: 0, answers: 1 });
    const [answer] = await it.waiting();
    if (answer === undefined) throw new Error('No answer');
    // The company named a new address, so its first letter goes again beside the answer.
    const again: WaitingLetter = { ...firstOf(answer), text: 'The first letter' };
    const marked: string[] = [];
    let left = [again, answer];
    const gateway = gatewayOf(it, {
      readRecord: async (personId) => ({
        ...(await it.gateway.readRecord(personId)),
        waiting: left,
      }),
      markSent: (_personId, letter) => {
        const followUp = 'kind' in letter ? letter.followUp : undefined;
        marked.push(followUp ?? 'first');
        left = left.filter((each) => each.followUp !== followUp);
        return Promise.resolve();
      },
    });
    const about = whatToAct('mark-sent', [again, answer].map(shown));
    expect(await act(it, about, { gateway })).toMatchObject({ outcome: 'done' });
    expect(marked).toEqual(['answer-wants_id', 'first']);
  });

  it('marks none that says something else by now', async () => {
    const it = await sendJob();
    const { say, tell } = await cutOff(it);
    await say('went', 0);
    await it.rewriteLetters();
    const waiting = await it.waiting();
    expect(await tell()).toMatchObject({ outcome: 'failed', failure: 'upstream' });
    expect(await it.waiting()).toEqual(waiting);
    expect(await it.sendings.listInDoubt(zoe)).toHaveLength(3);
  });

  it('marks one that only goes to another address by now: the list of companies has it', async () => {
    const it = await sendJob({ first: 1 });
    const { say, tell } = await cutOff(it);
    await say('went', 0);
    const readRecord: UpstreamGateway['readRecord'] = async (personId) => {
      const record = await it.gateway.readRecord(personId);
      return {
        ...record,
        waiting: record.waiting.map((each) => ({ ...each, to: 'new@example.org' })),
      };
    };
    const marked: unknown[] = [];
    const markSent: UpstreamGateway['markSent'] = (_personId, letter) => {
      marked.push(letter);
      return Promise.resolve();
    };
    expect(await tell(gatewayOf(it, { readRecord, markSent }))).toMatchObject({ outcome: 'done' });
    // As it waits now, because the removal tool takes no other.
    expect(marked).toMatchObject([{ to: 'new@example.org' }]);
  });

  it('can be ended by the owner when it fails each time, and nothing goes by itself', async () => {
    const it = await sendJob({ first: 2 });
    const { say, tell } = await cutOff(it);
    await say('went', 0);
    await say('did-not-go', 1);
    // The job that tells the tool may still do it.
    expect(await say('close-anyway', 0)).toEqual({ ok: false, reason: 'still-telling' });
    const markSent: UpstreamGateway['markSent'] = () =>
      Promise.reject(new UpstreamError('refused', 'It does not take this'));
    const waiting = await it.waiting();
    expect(await tell(gatewayOf(it, { markSent }))).toMatchObject({
      outcome: 'failed',
      failure: 'upstream',
    });
    const page = await it.page();
    expect(await it.service.approve(owner, zoe, page)).toMatchObject({ reason: 'open-question' });

    expect(await say('close-anyway', 0)).toEqual({ ok: true });
    expect(await it.sendings.listInDoubt(zoe)).toEqual([]);
    // No job for it, and the letter that went is still in the list once.
    expect(await it.jobs.claimNext({ mark: 'x', startedAt: new Date(0), except: [] })).toBe(
      undefined,
    );
    expect(await sentOf(it, waiting[0]?.ref)).toHaveLength(1);
    expect(await it.waiting()).toEqual(waiting);
    // It cannot be said about a letter that nobody has answered for.
    const other = await sendJob({ first: 1 });
    const { say: sayOther } = await cutOff(other);
    expect(await sayOther('close-anyway', 0)).toEqual({ ok: false, reason: 'look-again' });
    expect(await sayOther('cannot-tell', 0)).toEqual({ ok: true });
    expect(await sayOther('close-anyway', 0)).toEqual({ ok: false, reason: 'look-again' });
  });

  describe('[review-approve] a letter whose question was closed that way', () => {
    /** The first letter went, and the removal tool has it waiting all the same. */
    const closed = async () => {
      const it = await sendJob({ first: 2 });
      const { say, tell } = await cutOff(it);
      it.gateway.cutOff = undefined;
      await say('went', 0);
      await say('did-not-go', 1);
      const refuses = () => Promise.reject(new UpstreamError('refused', 'It does not take this'));
      await tell(gatewayOf(it, { markSent: refuses }));
      expect(await say('close-anyway', 0)).toEqual({ ok: true });
      const [first, second] = await it.waiting();
      if (first === undefined || second === undefined) throw new Error('No letters');
      const before = it.delivered().length;
      return { it, first, second, wentSince: () => it.delivered().slice(before) };
    };
    const refused = ({ ref }: WaitingLetter) => ({
      ...{ ok: false, reason: 'may-arrive-twice' },
      letters: [{ ref }],
    });

    it('cannot be approved again unless the person says of this very letter that it may', async () => {
      const { it, first, second, wentSince } = await closed();
      const press = async (letters: Parameters<typeof it.page>[0]) =>
        it.service.approve(owner, zoe, await it.page(letters));
      expect(await press({})).toEqual(refused(first));
      // Said of another one.
      const other = [shown(first), { ...shown(second), mayArriveTwice: true }];
      expect(await press({ letters: other })).toEqual(refused(first));
      const no = [{ ...shown(first), mayArriveTwice: false }, shown(second)];
      expect(await press({ letters: no })).toEqual(refused(first));
      expect(await it.jobs.hasOpenJobs(zoe)).toBe(false);

      const yes = [{ ...shown(first), mayArriveTwice: true }, shown(second)];
      expect(await press({ letters: yes })).toMatchObject({ ok: true });
      expect(await it.run()).toMatchObject({ outcome: 'done' });
      expect(wentSince()).toEqual([first, second]);
    });

    it('keeps no other one from going when it is set aside', async () => {
      const { it, first, second, wentSince } = await closed();
      await it.approved({ letters: [shown(second)], setAside: [shown(first)] });
      expect(await it.run()).toMatchObject({ outcome: 'done' });
      expect(wentSince()).toEqual([second]);
    });

    it('is the same one when the tool has written it anew: the company has a first letter', async () => {
      const { it, first } = await closed();
      await it.rewriteLetters();
      await it.readModel.rebuild(zoe);
      expect((await it.waiting())[0]?.text).not.toBe(first.text);
      expect(await it.service.approve(owner, zoe, await it.page())).toEqual(refused(first));
    });

    it('is no reason to refuse another answer to the same company, but the same one is', async () => {
      const it = await sendJob({ first: 0, answers: 1 });
      const [answer] = await it.waiting();
      if (answer === undefined) throw new Error('No answer');
      const { say, tell } = await cutOff(it);
      it.gateway.cutOff = undefined;
      await say('went', 0);
      const refuses = () => Promise.reject(new UpstreamError('refused', 'It does not take this'));
      await tell(gatewayOf(it, { markSent: refuses }));
      await say('close-anyway', 0);
      const { followUp, ref } = answer;
      expect(await it.service.approve(owner, zoe, await it.page())).toEqual({
        ...{ ok: false, reason: 'may-arrive-twice', letters: [{ ref, followUp }] },
      });
      const { version = '' } = (await it.requests.load(zoe)) ?? {};
      const waiting = [{ ...answer, text: 'An answer to another question' }];
      const nothing = { readAt: it.clock.now(), readFrom: undefined, changed: [], removed: [] };
      await it.requests.save(zoe, version, { ...nothing, waiting, sent: [] });
      expect(await it.service.approve(owner, zoe, await it.page())).toMatchObject({ ok: true });
    });
  });

  it('has nothing to do when the removal tool knows it by now', async () => {
    const it = await sendJob();
    expect(await act(it, TELL)).toEqual({ outcome: 'done' });
    expect(it.gateway.calls.map(({ method }) => method)).not.toContain('markSent');
  });
});

const known = (letter: WaitingLetter | undefined): readonly WaitingLetter[] =>
  letter === undefined ? [] : [letter];
const firstOf = ({ followUp: _followUp, ...letter }: WaitingLetter): WaitingLetter => ({
  ...letter,
  kind: 'first-letter',
});

describe('[review-approve] the fingerprint of a form', () => {
  it('is of the request and the text, and never that of a letter', () => {
    const ref = sendingWorld.FIRST.ref;
    const one = formFingerprint({ ref, formText: 'A text' }, testHash);
    expect(formFingerprint({ ref, formText: 'Another' }, testHash)).not.toBe(one);
    expect(
      formFingerprint({ ref: sendingWorld.SECOND.ref, formText: 'A text' }, testHash),
    ).not.toBe(one);
    expect(fingerprintOf(sendingWorld.FIRST, testHash)).not.toBe(one);
  });
});
