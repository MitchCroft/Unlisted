import { randomUUID } from 'node:crypto';
import {
  AccessService,
  ActOnLetters,
  asAuditEntryId,
  asJobId,
  asReplyId,
  fingerprintOf,
  whatToAct,
  type Actor,
  type KnownRequest,
  type LettersToCheck,
  type MeaningAnswer,
  type MeaningWord,
  type NewReply,
  type Overview,
  type PersonLine,
  type RequestAnswer,
  type ReplyAnswer,
  type Sending,
  type UpstreamRequest,
  type WaitingLetter,
} from '@unlisted/core';
import { HELD } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { NodeTextHash } from '../infrastructure/node-text-hash.js';
import { at, ready, ref, request, store, waits } from '../letters/letters-world.test-helper.js';
import {
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  type World,
} from '../people/people-world.test-helper.js';

/** All data is synthetic. */
const MARKER = 'marker-of-what-a-company-wrote';
const [R1, R2, R3, R9] = [1, 2, 3, 9].map(
  (number) => `00000006-0000-4000-8000-00000000000${String(number)}`,
) as [string, string, string, string];
const COMPANY = ref('1');
const OTHER = ref('2');
const answered = (more: Partial<KnownRequest> = {}, digit = '1'): KnownRequest =>
  request(digit, {
    ...{ state: 'answered', sentAt: at(1), dueAt: at(20), reminder: 'not_written' },
    ...more,
  });
const reply = (id: string, more: Partial<NewReply> = {}): NewReply => ({
  ...{ id: asReplyId(id), ref: COMPANY, kind: 'unclear', receivedAt: at(5), storedAt: at(5) },
  content: { sender: '', subject: '', text: MARKER, isCut: false, hasAttachments: false },
  ...more,
});
const add = (it: World, ...its: readonly NewReply[]) =>
  it.replies.add(
    ZOE,
    its.map((each) => ({ mailId: `<${each.id}@example.org>`, reply: each })),
  );
const REMINDER = waits('1', { kind: 'reminder', followUp: 'reminder' });
const DECLINE = waits('1', { kind: 'answer', followUp: 'answer-form_details' });

/** Two companies have answered with the same words. */
async function unclear({
  more = {},
  waiting = [],
}: {
  readonly more?: Partial<KnownRequest>;
  readonly waiting?: readonly WaitingLetter[];
} = {}): Promise<World> {
  const it = await ready({}, []);
  await store(it, waiting, { changed: [answered(more), answered({}, '2')] });
  await add(it, reply(R1), reply(R2, { ref: OTHER }));
  it.written();
  return it;
}

const url = (path: string) => `/api/people/${ZOE}/${path}`;
const get = async <Answer>(it: World, path: string, who = owner): Promise<Answer> => {
  const answer = await it.ask(who, 'GET', url(path));
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json<Answer>();
};
const one = (it: World, who = owner, its = COMPANY) =>
  get<RequestAnswer>(it, `requests/${its}`, who);
const shown = (it: World, id = R1, who = owner) => get<ReplyAnswer>(it, `replies/${id}`, who);
const press = (it: World, meaning: string, seen: string, id = R1, who: Actor = owner) =>
  it.ask(who, 'POST', url(`replies/${id}/meaning`), { meaning, seen });
const markOf = async (it: World, id = R1, who = owner): Promise<string> =>
  (await shown(it, id, who)).canSayMeaning?.mark ?? 'none';
const say = async (it: World, meaning: MeaningWord, who = owner, id = R1) => {
  const response = await press(it, meaning, await markOf(it, id, who), id, who);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<MeaningAnswer>();
};
const acts = ({ jobRepository }: World) =>
  jobRepository.queued
    .filter(({ kind }) => kind === 'act')
    .map(({ arguments: { action, letters, reply: about } }) => [action, letters, about]);
const nothingSaid = async (it: World) => {
  const { replies } = await it.replies.list(ZOE);
  expect(replies.filter(({ said }) => said !== undefined)).toEqual([]);
  expect(acts(it)).toEqual([]);
  expect(it.written()).toEqual([]);
};

describe('[reply-classes] somebody says what an answer means', () => {
  it('has the group of it for the request, in their name, and the company said nothing', async () => {
    for (const [meaning, bucket, label] of [
      ['deleted', 'they_say_resolved', 'You said: they say it is deleted'],
      ['nothing', 'they_say_resolved', 'You said: they say they have nothing'],
      ['refused', 'needs_escalation', 'You said: they refuse'],
    ] as const) {
      const it = await unclear();
      const answer = await say(it, meaning);
      const said = { meaning, by: { is: 'you' }, at: it.clock.now().toISOString() };
      expect(answer).toEqual({ said });
      const request = await one(it);
      expect(request).toMatchObject({
        status: { bucket, label },
        said: { ...said, replyId: R1 },
      });
      expect(request.toDo).toBe(meaning === 'refused' ? 'complain' : undefined);
      expect(request.next).toBeUndefined();
      // The answer itself stays what it is.
      const line = request.timeline.find(({ kind }) => kind === 'reply');
      expect(line).toMatchObject({ reply: { kind: 'unclear', said, waitsToBeRead: false } });
      expect((await shown(it)).content?.text).toBe(MARKER);

      const overview = await get<Overview>(it, 'overview');
      expect(overview.saidHere).toEqual({
        they_say_resolved: bucket === 'they_say_resolved' ? 1 : 0,
        needs_escalation: bucket === 'needs_escalation' ? 1 : 0,
      });
      expect(overview.counts[bucket]).toBe(1);
      // The other company wrote the same words, and nothing counts for it.
      expect(await one(it, owner, OTHER)).toMatchObject({ toDo: 'read-reply' });
      expect(await one(it, owner, OTHER)).not.toHaveProperty('said');
    }
  });

  it('says why no reminder goes, and has nobody undo that as if it had been set aside', async () => {
    const it = await unclear({ waiting: [REMINDER], more: { reminder: 'queued' } });
    await say(it, 'refused');
    expect(await one(it)).toMatchObject({ reminderKeptBack: 'said', waiting: [] });
    const undo = await it.ask(owner, 'DELETE', url(`requests/${COMPANY}/reminder-left-out`));
    expect([undo.statusCode, undo.json()]).toEqual([200, { stillKeptBack: 'said' }]);
    expect(await one(it)).toMatchObject({ reminderKeptBack: 'said' });
    expect(it.requests.audited).toEqual([]);
  });

  it('keeps both reasons apart when the reminder was set aside as well', async () => {
    const it = await unclear();
    it.requests.keepBack(ZOE, [COMPANY], at(6));
    await say(it, 'refused');
    expect(await one(it)).toMatchObject({ reminderKeptBack: 'left-out' });
    const undo = await it.ask(owner, 'DELETE', url(`requests/${COMPANY}/reminder-left-out`));
    expect(undo.json()).toEqual({ stillKeptBack: 'said' });
    await say(it, 'not-sure');
    const { reminderKeptBack } = await one(it);
    expect(reminderKeptBack).toBeUndefined();
    it.requests.keepBack(ZOE, [COMPANY], at(6));
    await say(it, 'deleted');
    await say(it, 'not-sure');
    expect(await one(it)).toMatchObject({ reminderKeptBack: 'left-out' });
  });

  it('[audit-trail] writes down each choice and each change with fixed words, and never a text', async () => {
    const it = await unclear();
    for (const meaning of ['deleted', 'details', 'not-sure'] as const) await say(it, meaning);
    expect(
      it.written().map(({ action, accountId, details }) => [action, accountId, details]),
    ).toEqual(
      (
        [
          ['nobody-said', 'deleted'],
          ['deleted', 'details'],
          ['details', 'not-sure'],
        ] as const
      ).map(([before, now]) => [
        'answer-meaning-said',
        owner.accountId,
        { request: COMPANY, before, now },
      ]),
    );
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('takes the letters out that the page has named, and does not remember them as set aside', async () => {
    const it = await unclear({ waiting: [REMINDER], more: { reminder: 'queued' } });
    expect((await shown(it)).canSayMeaning?.takesOut).toEqual([
      { ref: COMPANY, followUp: 'reminder', company: 'Company 1', kind: 'reminder' },
    ]);
    const { run } = await say(it, 'deleted');
    expect(run).toMatchObject({ kind: 'act', state: 'queued' });
    expect(acts(it)).toEqual([['set-aside', [`${COMPANY}:reminder`], undefined]]);
    await say(it, 'not-sure');
    expect((await it.requests.listKeptBack(ZOE)).requests.size).toBe(0);
  });

  it('has the answer that declines written once, and takes it out when it was something else', async () => {
    const it = await unclear();
    const { noAnswerBecause, run } = await say(it, 'details');
    expect([noAnswerBecause, run?.state]).toEqual([undefined, 'queued']);
    expect(acts(it)).toEqual([['decline-details', [COMPANY], R1]]);
    // The same press again, from a page that was loaded since.
    expect((await say(it, 'details')).run).toEqual(run);
    expect(acts(it)).toHaveLength(1);

    for (const job of it.jobRepository.queued.splice(0)) {
      await it.jobRepository.claimNext({ mark: 'mark', startedAt: at(7), except: [] });
      const end = { state: 'done', exitCode: 0, finishedAt: at(7) } as const;
      await it.jobRepository.finish({ id: job.id, mark: 'mark' }, end);
    }
    await store(it, [DECLINE], {
      changed: [answered({ state: 'form_followup', answer: 'queued' })],
    });
    expect(await one(it)).toMatchObject({
      status: { bucket: 'needs_you' },
      toDo: 'check-letter',
      said: { meaning: 'details' },
    });
    expect(await say(it, 'details')).not.toHaveProperty('run');
    await say(it, 'nothing');
    expect(acts(it)).toEqual([['set-aside', [`${COMPANY}:answer-form_details`], undefined]]);
  });

  it('leaves a reminder where it is when nobody is sure any more, and takes only the answer out', async () => {
    const it = await unclear();
    await say(it, 'details');
    it.jobRepository.queued.length = 0;
    await store(it, [REMINDER], { changed: [answered({ reminder: 'queued' })] });
    expect(await say(it, 'not-sure')).not.toHaveProperty('run');
    expect(acts(it)).toEqual([]);
    expect((await one(it)).waiting).toHaveLength(1);
  });

  it.each([
    ['went-before', { log: ['2026-12-06  Answer form details sent.'] }, []],
    ['another-waits', {}, [waits('1', { kind: 'answer', followUp: 'answer-wants_id' })]],
    ['not-by-mail', { via: 'form' }, []],
    ['no-address', { bouncedTo: 'privacy@company-1.example.org' }, []],
  ] as const)(
    'notes that they ask for details without asking the tool for a letter: %s',
    async (why, more, waiting) => {
      const it = await unclear({ more, waiting });
      expect((await shown(it)).canSayMeaning?.noAnswerBecause).toBe(why);
      const answer = await say(it, 'details');
      expect(answer).toMatchObject({ said: { meaning: 'details' }, noAnswerBecause: why });
      expect(answer).not.toHaveProperty('run');
      expect(acts(it)).toEqual([]);
      expect(await one(it)).toMatchObject({ said: { meaning: 'details' } });
    },
  );
});

describe('[reply-classes] [status-mapping] an unclear answer of a company for which nothing more goes', () => {
  it('can still be given a meaning, and the tool is asked for no answer', async () => {
    const it = await unclear();
    expect((await shown(it)).canSayMeaning).not.toHaveProperty('noLongerHandled');
    await it.requests.saveNotCovered(ZOE, [COMPANY]);
    expect((await shown(it)).canSayMeaning).toMatchObject({
      ...{ noAnswerBecause: 'nothing-goes', noLongerHandled: 'not-covered' },
    });
    const answer = await say(it, 'details');
    expect(answer).toMatchObject({ noAnswerBecause: 'nothing-goes' });
    expect(answer).not.toHaveProperty('run');
    expect(acts(it)).toEqual([]);
    expect(await one(it)).toMatchObject({
      status: {
        bucket: 'closed',
        note: expect.stringContaining('details. No answer went') as string,
      },
      said: { meaning: 'details' },
    });
    await say(it, 'refused');
    expect(await one(it)).toMatchObject({
      ...{ status: { label: 'You said: they refuse' }, toDo: 'complain' },
    });
  });

  it('says it also while an answer that declines is there, unless that one still goes', async () => {
    const more = { state: 'form_followup', answer: 'queued' } as const;
    const it = await unclear({ more, waiting: [DECLINE] });
    await it.requests.saveNotCovered(ZOE, [COMPANY]);
    expect((await shown(it)).canSayMeaning).toMatchObject({ noAnswerBecause: 'nothing-goes' });
    const leftOut = await unclear({
      more: { ...more, noLongerHandled: 'left-out' },
      waiting: [DECLINE],
    });
    expect((await shown(leftOut)).canSayMeaning).toMatchObject({ noLongerHandled: 'left-out' });
    expect((await shown(leftOut)).canSayMeaning).not.toHaveProperty('noAnswerBecause');
  });
});

/** What the removal tool has, and the real job that tells it something. */
function jobsOf(it: World, waiting: readonly WaitingLetter[] = []) {
  let written = 0;
  const no = () => Promise.reject(new Error('Nothing else is asked'));
  const its: UpstreamRequest = {
    ...{ ref: COMPANY, brokerKey: 'company-1', brokerName: 'Company 1', ownPhoneCompany: false },
    ...{ state: 'answered', via: 'email', sentAt: at(1), answer: 'not_sent', log: [] },
    ...{ reminder: 'not_written', sendRefused: false },
    answersFrom: { address: 'privacy@company-1.example.org', ownDomains: [], domains: [] },
  };
  const handler = new ActOnLetters({
    ...{ sendings: it.sendings, requests: it.requests, audit: it.audit, logger: it.logger },
    access: new AccessService(it.people),
    gateway: {
      markSent: no,
      readRecord: () =>
        Promise.resolve({
          ...{ fingerprint: 'record-1', mailRead: [], waiting },
          requests: [its],
        }),
      setAside: (_personId, letter) => {
        const followUp = 'kind' in letter ? letter.followUp : undefined;
        waiting = waiting.filter((each) => each.followUp !== followUp);
        return Promise.resolve();
      },
      reportForm: () => {
        written += 1;
        waiting = [...waiting, DECLINE];
        return Promise.resolve();
      },
    },
    ...{ answers: { run: no }, hash: new NodeTextHash(), ids: { newId: () => randomUUID() } },
  });
  return {
    /** The one whose turn it is. False when none waits. */
    runNext: async (): Promise<boolean> => {
      const { jobRepository } = it;
      const claim = { mark: 'mark', startedAt: at(7), except: [] };
      const job = await jobRepository.claimNext(claim);
      if (job === undefined) return false;
      const before = waiting;
      const { failure = 'other', outcome, saveFirst } = await handler.run(job, HELD);
      await saveFirst?.();
      // As the app does, which saves nothing when the record is the same.
      if (waiting !== before) await store(it, waiting, { changed: [answered()] });
      const end = { exitCode: 0, finishedAt: at(7) };
      await jobRepository.finish(
        { id: job.id, mark: 'mark' },
        outcome === 'done' ? { ...end, state: 'done' } : { ...end, state: 'failed', failure },
      );
      expect(outcome).toBe('done');
      return true;
    },
    inTool: () => waiting.map(({ followUp }) => followUp),
    written: () => written,
  };
}

describe('[reply-classes] what was said last is what the removal tool ends up with', () => {
  /** `.` is a job that runs. At the end, all that are left do. */
  it.each([
    ['details . not-sure details', 1],
    ['details . deleted details', 1],
    ['details . not-sure . details', 1],
    ['details . not-sure details .', 1],
    ['details . not-sure details not-sure', 0],
    ['details . not-sure details not-sure details', 1],
    ['details . not-sure details . not-sure details', 1],
    ['details . deleted details refused details . details', 1],
    ['details not-sure details not-sure details', 1],
    ['details deleted . details', 1],
    ['details . details nothing . . details', 1],
    ['details . not-sure details . . deleted details . deleted', 0],
  ] as const)('%s', async (steps, letters) => {
    const it = await unclear();
    const jobs = jobsOf(it);
    for (const step of steps.split(' ')) {
      if (step === '.') await jobs.runNext();
      else await say(it, step as MeaningWord);
    }
    while (await jobs.runNext());
    const waiting = letters === 1 ? [DECLINE.followUp] : [];
    expect(jobs.inTool()).toEqual(waiting);
    // The page has it as well.
    expect((await one(it)).waiting.map(({ followUp }) => followUp)).toEqual(waiting);
  });

  it('counts also when the job from before is over at the moment of the press', async () => {
    const it = await unclear();
    const jobs = jobsOf(it);
    await say(it, 'details');
    await say(it, 'not-sure');
    const { jobRepository } = it;
    const list = jobRepository.listNewest.bind(jobRepository);
    jobRepository.listNewest = async (...given) => {
      const newest = await list(...given);
      await jobs.runNext();
      return newest;
    };
    await say(it, 'details');
    jobRepository.listNewest = list;
    while (await jobs.runNext());
    expect(jobs.inTool()).toEqual([DECLINE.followUp]);
  });

  it('names the job that writes the answer again, so that the page can say what becomes of it', async () => {
    const it = await unclear();
    const jobs = jobsOf(it);
    await say(it, 'details');
    await jobs.runNext();
    await say(it, 'not-sure');
    const { noAnswerBecause, run } = await say(it, 'details');
    expect([noAnswerBecause, run?.state]).toEqual([undefined, 'queued']);
    expect(acts(it).map(([action]) => action)).toEqual([
      'decline-details',
      'set-aside',
      'decline-details',
    ]);
    // The same again asks for nothing more.
    expect((await say(it, 'details')).run).toEqual(run);
    expect(acts(it)).toHaveLength(3);
    while (await jobs.runNext());
    expect(jobs.written()).toBe(2);
    expect(await say(it, 'details')).not.toHaveProperty('run');
  });
});

describe('[reply-classes] the answer that declines, while the owner leaves it out on the page of letters', () => {
  it.each([
    ['after it was said again', ['set-aside'], 0],
    ['before that', ['set-aside', 'details'], 1],
    ['between two', ['details', 'set-aside', 'details', 'details'], 1],
    ['twice, and wanted again each time', ['set-aside', 'details', 'set-aside', 'details'], 1],
  ] as const)('%s', async (_name, steps, letters) => {
    const it = await unclear();
    const jobs = jobsOf(it);
    await say(it, 'details');
    await jobs.runNext();
    let number = 0;
    for (const step of steps) {
      if (step === 'details') {
        await say(it, step);
        continue;
      }
      const shown = [{ ...DECLINE, fingerprint: fingerprintOf(DECLINE, new NodeTextHash()) }];
      const id = asJobId(`00000001-0000-4000-8000-0000000000b${String((number += 1))}`);
      const job = { id, requestedBy: owner.accountId, createdAt: it.clock.now() };
      expect(await it.sendings.act(ZOE, whatToAct('set-aside', shown), job)).toBe('queued');
    }
    while (await jobs.runNext());
    expect(jobs.inTool()).toHaveLength(letters);
  });
});

describe('[reply-classes] what was said last, while another answer is about to be taken out', () => {
  it('has the answer that declines written after it, and the page is not told that the other one waits', async () => {
    const other = waits('1', { kind: 'answer', followUp: 'answer-wants_id' });
    const it = await unclear({ waiting: [other] });
    const jobs = jobsOf(it, [other]);
    expect((await shown(it)).canSayMeaning?.noAnswerBecause).toBe('another-waits');
    await say(it, 'deleted');
    expect((await shown(it)).canSayMeaning).not.toHaveProperty('noAnswerBecause');
    expect(await say(it, 'details')).not.toHaveProperty('noAnswerBecause');
    while (await jobs.runNext());
    expect(jobs.inTool()).toEqual([DECLINE.followUp]);
  });
});

describe('[reply-classes] a press that is about something else by now', () => {
  const refused = async (it: World, seen: string, meaning = 'deleted', id = R1) => {
    const response = await press(it, meaning, seen, id);
    expect([response.statusCode, response.json<{ reason?: string }>().reason]).toEqual([
      409,
      'changed-since',
    ]);
  };

  it('does nothing after a newer answer, and nobody can say anything about the old one', async () => {
    for (const kind of ['done', 'refused', 'unclear']) {
      const it = await unclear();
      const mark = await markOf(it);
      await add(it, reply(R3, { kind }));
      await refused(it, mark);
      await nothingSaid(it);
      expect(await shown(it)).not.toHaveProperty('canSayMeaning');
      expect('canSayMeaning' in (await shown(it, R3))).toBe(kind === 'unclear');
    }
  });

  it('still counts after a receipt', async () => {
    const it = await unclear();
    const mark = await markOf(it);
    await add(it, reply(R3, { kind: 'received' }));
    expect((await press(it, 'deleted', mark)).statusCode).toBe(200);
    expect(await shown(it, R3)).not.toHaveProperty('canSayMeaning');
  });

  it('does nothing when somebody else was faster, a letter waits since, or the text is another', async () => {
    const faster = await unclear();
    const old = await markOf(faster);
    await say(faster, 'refused', manager);
    await refused(faster, old);
    expect(await one(faster)).toMatchObject({ said: { meaning: 'refused' } });

    const waiting = await unclear();
    const mark = await markOf(waiting);
    await store(waiting, [REMINDER], { changed: [answered({ reminder: 'queued' })] });
    await refused(waiting, mark);
    await nothingSaid(waiting);

    for (const seen of ['', 'x', await markOf(faster, R2)]) {
      const response = await press(waiting, 'deleted', seen);
      expect([400, 409]).toContain(response.statusCode);
    }
    await nothingSaid(waiting);
  });

  it('is done once for a double press', async () => {
    const it = await unclear();
    const mark = await markOf(it);
    const both = await Promise.all([press(it, 'details', mark), press(it, 'details', mark)]);
    expect(both.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    const [first, second] = both.map((each) => each.json<MeaningAnswer>());
    expect(second).toEqual(first);
    expect(acts(it)).toHaveLength(1);
    expect(it.written()).toHaveLength(1);
  });

  it('opens nothing again that the company has settled', async () => {
    for (const state of ['done', 'no_record', 'refused', 'id_wall'] as const) {
      const it = await unclear({ more: { state } });
      expect(await shown(it)).not.toHaveProperty('canSayMeaning');
      await refused(it, 'f'.repeat(64));
      await nothingSaid(it);
    }
    // One that was said before counts no more once the company has settled it.
    const it = await unclear();
    await say(it, 'refused');
    await store(it, [], { changed: [answered({ state: 'done' })] });
    const now = await one(it);
    expect(now).not.toHaveProperty('said');
    expect(JSON.stringify(now.status)).not.toContain('You said');
  });

  it('takes back nothing where nobody has said anything, and takes no other word', async () => {
    const it = await unclear();
    await refused(it, await markOf(it), 'not-sure');
    for (const meaning of ['done', 'identity', 'form', '']) {
      expect((await press(it, meaning, await markOf(it))).statusCode).toBe(400);
    }
    await nothingSaid(it);
  });

  it('waits while letters are on their way, and while nobody knows what became of one', async () => {
    const it = await unclear({ waiting: [REMINDER], more: { reminder: 'queued' } });
    const mark = await markOf(it);
    const id = asJobId('00000001-0000-4000-8000-0000000000aa');
    await it.jobRepository.add({
      ...{ id, personId: ZOE, kind: 'act', requestedBy: owner.accountId, createdAt: at(6) },
      arguments: { action: 'set-aside', letters: [`${COMPANY}:reminder`], shown: ['a'.repeat(64)] },
    });
    await it.jobRepository.claimNext({ mark: 'mark', startedAt: at(6), except: [] });
    const response = await press(it, 'deleted', mark);
    expect([response.statusCode, response.json<{ reason?: string }>().reason]).toEqual([
      409,
      'still-telling',
    ]);
    expect((await it.replies.list(ZOE)).replies.some(({ said }) => said !== undefined)).toBe(false);
  });
});

describe('[isolation-rule-2] who can say what an answer means', () => {
  it('is whoever may manage the person, and the page says who it was', async () => {
    const it = await unclear();
    await say(it, 'deleted', manager);
    expect((await one(it)).status).toMatchObject({
      label: 'Max Example said: they say it is deleted',
    });
    expect(await one(it)).toMatchObject({ said: { by: { is: 'somebody', name: 'Max Example' } } });
    expect((await one(it, manager)).status).toMatchObject({
      label: 'You said: they say it is deleted',
    });
    // Helpers do not get to know who else helps.
    const seen = await one(it, viewer);
    expect(seen.status).toMatchObject({ label: 'Somebody said: they say it is deleted' });
    expect(JSON.stringify(seen)).not.toContain('Max');
    const [line] = (await it.ask(owner, 'GET', '/api/people')).json<{
      people: readonly PersonLine[];
    }>().people;
    // Only the other company still needs somebody.
    expect(line?.needsYou).toBe(1);
  });

  it('is nobody else, and they learn nothing', async () => {
    const it = await unclear();
    const mark = await markOf(it);
    expect(await shown(it, R1, viewer)).not.toHaveProperty('canSayMeaning');
    for (const [who, status] of [
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      for (const [id, seen] of [
        [R1, mark],
        [R9, mark],
        [R1, 'x'],
      ] as const) {
        expect((await press(it, 'deleted', seen, id, who)).statusCode).toBe(status);
      }
    }
    await nothingSaid(it);
  });

  it('is only the owner when the text is only for them, or the app has none', async () => {
    const it = await unclear();
    await add(it, reply(R3, { ref: OTHER, content: undefined }));
    it.replies.makeForOwnerOnly(asReplyId(R1));
    for (const id of [R1, R3]) {
      const mark = await markOf(it, id);
      expect(mark).not.toBe('none');
      expect(await shown(it, id, manager)).not.toHaveProperty('canSayMeaning');
      // The same answer with the right mark and with a wrong one.
      for (const seen of [mark, 'x']) {
        const response = await press(it, 'deleted', seen, id, manager);
        expect([response.statusCode, response.json<{ reason?: string }>().reason]).toEqual([
          403,
          'only-the-owner',
        ]);
      }
    }
    await nothingSaid(it);
    await say(it, 'deleted');
    await say(it, 'deleted', owner, R3);
  });

  it('is only the owner while a letter waits, because they decide what goes', async () => {
    const it = await unclear({ waiting: [REMINDER], more: { reminder: 'queued' } });
    const response = await press(it, 'deleted', await markOf(it, R1, manager), R1, manager);
    expect([response.statusCode, response.json<{ reason?: string }>().reason]).toEqual([
      403,
      'only-the-owner',
    ]);
    await nothingSaid(it);
  });
});

describe('[review-approve] letters that were approved before somebody said it', () => {
  it('do not go when one of them is to this company', async () => {
    const it = await unclear({ waiting: [REMINDER, waits('3')], more: { reminder: 'queued' } });
    const listVersion = (await it.requests.load(ZOE))?.lettersVersion ?? '';
    const letters = [REMINDER, waits('3')].map(({ text: _, to: __, subject: ___, ...each }) => ({
      ...each,
      part: 'send' as const,
      fingerprint: 'a'.repeat(64),
    }));
    const id = '00000001-0000-4000-8000-0000000000ab';
    const approved = await it.sendings.approve(
      {
        ...{ id, personId: ZOE, letters, listVersion, profileVersion: 1, sendAllTheSame: false },
        ...{ consent: 'c', mailbox: 'm', fingerprint: 'f'.repeat(64) },
        ...{ approvedBy: owner.accountId, approvedAt: at(6) },
      } as unknown as Parameters<World['sendings']['approve']>[0],
      {
        id: asJobId('00000001-0000-4000-8000-0000000000ac'),
        requestedBy: owner.accountId,
        createdAt: at(6),
      },
      {
        ...{ id: asAuditEntryId(id), personId: ZOE, accountId: owner.accountId },
        ...{ action: 'batch-approved', details: { letters: 2 } },
      },
    );
    expect(approved).toMatchObject({ result: 'approved' });
    await say(it, 'deleted');
    expect((await it.sendings.findLast(ZOE))?.ended).toMatchObject({
      stopped: 'answer-said',
      mayHaveGone: 'none',
    });
    // Its job has not had its turn yet, and finds nothing to do then. The page does not wait for that.
    expect(it.jobRepository.queued).toMatchObject([{ kind: 'send_approved' }, { kind: 'act' }]);
    expect(await get<Sending>(it, 'letters/sending')).toMatchObject({
      state: 'ended',
      stopped: { why: 'answer-said' },
      went: [],
    });
    expect((await get<LettersToCheck>(it, 'letters')).whyNotSend).not.toBe('letters-on-their-way');
  });
});
