import {
  asJobId,
  asReplyId,
  asRequestRef,
  formFingerprint,
  type KnownRequest,
  type ListedForm,
  type ReplyAnswer,
  type RepliesAnswer,
  type RequestAnswer,
  type RunAnswer,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { NodeTextHash } from '../infrastructure/node-text-hash.js';
import {
  approve,
  at,
  begin,
  finish,
  page,
  ready,
  ref,
  request,
  store,
  url as lettersUrl,
  waits,
} from '../letters/letters-world.test-helper.js';
import {
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  type World,
} from '../people/people-world.test-helper.js';

/** Stands for what a company wrote. It may be in no log, no refusal and no job. */
const MARKER = 'marker-of-what-came-by-post';
const FORM_TEXT = 'Please delete my data.';
const DEMAND = '2026-12-03  Their form demands an identity document.';
const url = (digit: string, path: string): string =>
  `/api/people/${ZOE}/requests/${ref(digit)}${path}`;

const sent = (digit: string, more = {}) =>
  request(digit, { state: 'sent', sentAt: at(2), ...more });
const form = (digit: string, more = {}) =>
  request(digit, { via: 'form', formText: FORM_TEXT, ...more });
const printOf = (digit: string, formText = FORM_TEXT): string =>
  formFingerprint({ ref: ref(digit), formText }, new NodeTextHash());

/** The letter to company 1 waits, those to 2 and 3 went, and the forms of 4 and 5 wait or are on hold. */
async function world(): Promise<World> {
  const it = await ready(undefined, []);
  const changed = [
    ...[request('1'), sent('2'), sent('3'), form('4')],
    form('5', { state: 'form_blocked' }),
  ];
  await store(it, [waits('1')], { changed });
  return it;
}
const add = (it: World, digit: string, body: object, who = owner) =>
  it.ask(who, 'POST', url(digit, '/reply'), body);
const jobsOf = ({ jobRepository }: World) => jobRepository.listNewest(ZOE, 50);

describe('[reply-classes] "Add an answer" over HTTP', () => {
  it('starts one job that holds no word of the text', async () => {
    const it = await world();
    const text = `Dear Zoë,\r\n\twe need your ID. ${MARKER} 護照`;
    const response = await add(it, '2', { text });
    expect(response.statusCode, response.body).toBe(202);
    expect(response.json()).toMatchObject({ kind: 'act', state: 'queued' });
    const [job, ...others] = await jobsOf(it);
    expect(others).toEqual([]);
    expect(job).toMatchObject({
      arguments: { action: 'add-reply' },
      id: response.json<RunAnswer>().id,
    });
    expect(it.pastedAnswers.texts).toEqual([text]);
    expect(await it.pastedAnswers.refFor(ZOE, job?.id ?? asJobId('none'))).toBe(ref('2'));
    const everywhere = JSON.stringify([job, it.written(), response.json()]);
    expect(everywhere).not.toContain(MARKER);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('gives the run of the first press to a second one, also at the same moment', async () => {
    const it = await world();
    const all = await Promise.all([1, 2, 3].map(() => add(it, '2', { text: MARKER })));
    expect(all.map(({ statusCode }) => statusCode)).toEqual([202, 202, 202]);
    expect(new Set(all.map((each) => each.json<RunAnswer>().id)).size).toBe(1);
    expect(await jobsOf(it)).toHaveLength(1);
    expect(it.pastedAnswers.texts).toHaveLength(1);
  });

  it('refuses what the removal tool was given before, and what is there from the mailbox', async () => {
    const it = await world();
    await add(it, '2', { text: MARKER });
    const job = await begin(it);
    const taken = await it.pastedAnswers.take(ZOE, job.id, 0);
    if (typeof taken !== 'object') throw new Error('No text');
    await it.pastedAnswers.note(ZOE, taken.mark, true);
    await finish(it, job);
    const content = { sender: '', subject: '', text: 'From the mailbox', isCut: false };
    const reply = { id: asReplyId('r1'), ref: ref('3'), receivedAt: at(3), storedAt: at(3) };
    await it.replies.add(ZOE, [
      {
        mailId: '<1@example.org>',
        reply: { ...reply, kind: 'unclear', content: { ...content, hasAttachments: false } },
      },
    ]);
    for (const [digit, text] of [
      ['2', ` ${MARKER} `],
      ['3', 'FROM the\nmailbox'],
    ] as const) {
      const response = await add(it, digit, { text });
      expect([response.statusCode, response.json()]).toMatchObject([
        409,
        { reason: 'same-answer' },
      ]);
      expect(response.body).not.toContain(MARKER);
    }
    expect(it.pastedAnswers.texts).toEqual([]);
    expect(await jobsOf(it)).toHaveLength(1);
    // Another request can get the same words.
    expect((await add(it, '3', { text: MARKER })).statusCode).toBe(202);
  });

  it('asks which request it is for when the text names only those of other companies', async () => {
    const it = await world();
    const response = await add(it, '2', { text: `${MARKER} ${ref('3').toUpperCase()}` });
    expect([response.statusCode, response.json()]).toMatchObject([
      409,
      { reason: 'which-request', details: { refs: [ref('3')] } },
    ]);
    expect(response.body).not.toContain(MARKER);
    expect(await jobsOf(it)).toEqual([]);
    const both = await add(it, '2', { text: `${ref('3')} and ${ref('2')} and req-0badbad0` });
    expect(both.statusCode).toBe(202);
  });

  it('asks whether the person sent the letter while that still waits, and marks it only for a yes', async () => {
    const it = await world();
    for (const digit of ['1', '4']) {
      const response = await add(it, digit, { text: MARKER });
      expect([response.statusCode, response.json()]).toMatchObject([
        409,
        { reason: 'still-waits' },
      ]);
    }
    const [letter] = (await page(it)).letters;
    const wrong = await add(it, '1', { text: MARKER, sentMyself: 'f'.repeat(64) });
    expect([wrong.statusCode, wrong.json()]).toMatchObject([409, { reason: 'letters-changed' }]);
    // A letter that went needs no yes, and this one is about another letter.
    const other = await add(it, '2', { text: MARKER, sentMyself: letter?.fingerprint });
    expect(other.json()).toMatchObject({ reason: 'letters-changed' });
    expect([await jobsOf(it), it.pastedAnswers.texts]).toEqual([[], []]);

    const yes = await add(it, '1', { text: MARKER, sentMyself: letter?.fingerprint });
    expect(yes.statusCode, yes.body).toBe(202);
    expect((await jobsOf(it))[0]?.arguments).toEqual({
      ...{ action: 'add-reply', letters: [ref('1')], shown: [letter?.fingerprint] },
    });
  });

  it('takes the form of a request for its letter', async () => {
    const it = await world();
    const response = await add(it, '4', { text: MARKER, sentMyself: printOf('4') });
    expect(response.statusCode, response.body).toBe(202);
    expect((await jobsOf(it))[0]?.arguments).toMatchObject({ shown: [printOf('4')] });
  });

  it('keeps no text when letters are on their way', async () => {
    const it = await world();
    await approve(it);
    const response = await add(it, '2', { text: MARKER });
    expect([response.statusCode, response.json()]).toMatchObject([
      409,
      { reason: 'letters-on-their-way' },
    ]);
    expect(it.pastedAnswers.texts).toEqual([]);
  });

  it('keeps no text when somebody approves letters at that very moment', async () => {
    const it = await world();
    Object.assign(it.sendings, { act: () => Promise.resolve('on-their-way') });
    const response = await add(it, '2', { text: MARKER });
    expect(response.json()).toMatchObject({ reason: 'letters-on-their-way' });
    expect([await jobsOf(it), it.pastedAnswers.texts]).toEqual([[], []]);
  });

  it('[failure-contract] keeps no text when its job cannot be saved, and takes it again', async () => {
    const it = await world();
    const add_ = it.jobRepository.add.bind(it.jobRepository);
    Object.assign(it.jobRepository, { add: () => Promise.reject(new Error('The disk is full')) });
    const failed = await add(it, '2', { text: MARKER });
    expect(failed.statusCode).toBe(500);
    expect(it.pastedAnswers.texts).toEqual([]);
    Object.assign(it.jobRepository, { add: add_ });
    const again = await add(it, '2', { text: MARKER });
    expect([again.statusCode, again.json()]).toMatchObject([202, { state: 'queued' }]);
    expect(it.pastedAnswers.texts).toEqual([MARKER]);
    expect(await jobsOf(it)).toHaveLength(1);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('asks about a letter that waits and cannot be shown, and takes no yes for it', async () => {
    const it = await world();
    await store(it, [], { changed: [request('1')] });
    const response = await add(it, '1', { text: MARKER });
    expect([response.statusCode, response.json()]).toMatchObject([409, { reason: 'still-waits' }]);
    for (const sentMyself of ['not-known', 'undefined', 'f'.repeat(64)]) {
      const yes = await add(it, '1', { text: MARKER, sentMyself });
      expect([yes.statusCode, yes.json()]).toMatchObject([409, { reason: 'letters-changed' }]);
    }
    expect([await jobsOf(it), it.pastedAnswers.texts]).toEqual([[], []]);
  });

  it('takes the page breaks of a scan for line breaks, before it stores and compares', async () => {
    const it = await world();
    const first = await add(it, '2', { text: `Page 1\fPage 2\r\n\f${MARKER}` });
    expect(first.statusCode, first.body).toBe(202);
    expect(it.pastedAnswers.texts).toEqual([`Page 1\nPage 2\r\n\n${MARKER}`]);
    const again = await add(it, '2', { text: `Page 1\nPage 2\n${MARKER}` });
    expect(again.json()).toMatchObject({ id: first.json<RunAnswer>().id });
  });

  it.each([
    ['nothing', ''],
    ['only spaces', ' \n\t '],
    ['a character that controls a machine', `a\u0000b`],
    ['another one', `a\u001b[2Jb`],
    ['a line tab', 'a\u000bb'],
    ['only page breaks', '\f\f'],
    ['one of the second set', `a\u009bb`],
    ['half a character', 'a\ud800b'],
    ['more than a mail', 'x'.repeat(100_001)],
  ])('refuses %s, and does not repeat it', async (_what, text) => {
    const it = await world();
    for (const response of [
      await add(it, '2', { text }),
      await it.ask(owner, 'PUT', `/api/people/${ZOE}/replies/r1/text`, { text }),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(response.body).not.toContain('xxxx');
    }
    expect(it.pastedAnswers.texts).toEqual([]);
  });

  it('takes the longest text, also with characters that need four bytes', async () => {
    const it = await world();
    expect((await add(it, '2', { text: '😀'.repeat(100_000) })).statusCode).toBe(202);
  });

  it('knows no request that is not there', async () => {
    const it = await world();
    expect((await add(it, '9', { text: MARKER })).statusCode).toBe(404);
    expect(it.pastedAnswers.texts).toEqual([]);
  });

  it('[failure-contract] says of a job that failed what became of the answer', async () => {
    for (const [failure, words, needs] of [
      ['which-request', 'names another request', { reason: 'which-request', refs: [] }],
      ['still-waits', 'still waits here', { reason: 'still-waits' }],
      ['same-answer', 'not noted a second time', undefined],
      ['cut-off', 'Nothing is noted twice', undefined],
      [undefined, 'The answer is noted', undefined],
    ] as const) {
      const it = await world();
      await add(it, '2', { text: MARKER });
      await finish(it, await begin(it), failure);
      const response = await it.ask(viewer, 'GET', `/api/people/${ZOE}/runs`);
      const [run] = response.json<{ readonly runs: readonly RunAnswer[] }>().runs;
      expect(run?.outcome).toContain(words);
      expect(run?.needs).toEqual(needs);
    }
  });
});

describe('[action-cards] the form of a company, over HTTP', () => {
  const listed = (digit: string, fingerprint = printOf(digit)): ListedForm => ({
    fingerprint,
    form: {
      ...{ ref: ref(digit), brokerName: `Company ${digit}`, page: 'https://c.example.org/form' },
      enter: { request_text: FORM_TEXT, country: 'UK', phone_kind: 'x', email: 'z@example.org' },
      asksFor: 'Your name',
    },
  });
  const shown = async (it: World, digit: string): Promise<RequestAnswer> => {
    const response = await it.ask(viewer, 'GET', url(digit, ''));
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RequestAnswer>();
  };

  it('is shown with what to enter, and only as it waits now', async () => {
    const it = await world();
    expect((await shown(it, '4')).form).toBeUndefined();
    await it.waitingForms.save(ZOE, [listed('4'), listed('5')]);
    expect((await shown(it, '4')).form).toEqual({
      ...{ page: 'https://c.example.org/form', asksFor: 'Your name', text: FORM_TEXT },
      enter: [
        { label: 'Email address', value: 'z@example.org' },
        { label: 'Country', value: 'UK' },
        { label: 'phone kind', value: 'x' },
      ],
      ...{ fingerprint: printOf('4'), canDemandId: true, toldThem: [] },
    });
    expect(await shown(it, '4')).not.toHaveProperty('formOnHold');
    const onHold = await shown(it, '5');
    expect([onHold.form, onHold.formOnHold]).toEqual([undefined, printOf('5')]);
    await it.waitingForms.save(ZOE, [listed('4', printOf('4', 'Another text'))]);
    expect((await shown(it, '4')).form).toBeUndefined();
  });

  it('[status-mapping] is not there for a company to which nothing goes any more', async () => {
    const it = await world();
    await it.waitingForms.save(ZOE, [listed('4'), listed('5')]);
    const isThere = async () => {
      const [waits, onHold] = [await shown(it, '4'), await shown(it, '5')];
      return [waits.form !== undefined, onHold.formOnHold !== undefined];
    };
    expect(await isThere()).toEqual([true, true]);
    await it.requests.saveNotCovered(ZOE, [ref('4'), ref('5')]);
    expect(await isThere()).toEqual([false, false]);
    await it.requests.saveNotCovered(ZOE, []);
    expect(await isThere()).toEqual([true, true]);

    const stored = await it.requests.load(ZOE);
    if (stored === undefined) throw new Error('No requests');
    const changes = { readAt: at(28), readFrom: undefined, removed: [], sent: [] };
    const changed = stored.requests.map((each) => ({
      ...each,
      noLongerHandled: 'left-out' as const,
    }));
    await it.requests.save(ZOE, stored.version, { ...changes, changed, waiting: undefined });
    expect(await isThere()).toEqual([false, false]);
  });

  it('[review-approve] says that its text has the old name, and nothing when nothing went before', async () => {
    const it = await world();
    await it.waitingForms.save(ZOE, [listed('4')]);
    const PRINTS = { name: 'new', addresses: 'a', where: 'w', place: 'p', law: 'l' };
    const change = async (more: Partial<KnownRequest>) => {
      const stored = await it.requests.load(ZOE);
      const request = stored?.requests.find((each) => each.ref === ref('4'));
      if (stored === undefined || request === undefined) throw new Error('No request');
      const changes = { readAt: at(28), readFrom: undefined, removed: [], sent: [] };
      const changed = [{ ...request, ...more }];
      expect(
        await it.requests.save(ZOE, stored.version, { ...changes, changed, waiting: undefined }),
      ).toBe(true);
      return (await shown(it, '4')).form?.oldDetails;
    };
    const texts = [{ what: 'form' as const, text: 'print', with: { name: 'old' } }];
    const details = { now: PRINTS, texts };
    expect(await change({ details })).toBeUndefined();
    expect(await change({ details, sentAt: at(2) })).toEqual({
      isCertain: true,
      changed: ['name'],
    });
    expect(await change({ details: { now: PRINTS, texts: [] } })).toEqual({
      isCertain: false,
      changed: [],
    });
    // As long as the removal tool has other details, those to fill in are the old ones too.
    await it.folderDetails.noteVersion(ZOE, 7);
    const behind = { isCertain: false, changed: [], isBehind: true };
    expect((await shown(it, '4')).form?.oldDetails).toEqual(behind);
    expect(await change({ details, formText: '' })).toBeUndefined();
  });

  it('can be submitted, and reported, each with one job for two presses', async () => {
    for (const [digit, path, more, about] of [
      ['4', '/form-submitted', {}, { action: 'mark-sent' }],
      ['4', '/form-problem', { problem: 'broken' }, { action: 'report-form', problem: 'broken' }],
      ['4', '/form-problem', { problem: 'demands-id' }, { problem: 'demands-id' }],
      ['5', '/form-problem', { problem: 'try-again' }, { problem: 'try-again' }],
    ] as const) {
      const it = await world();
      const body = { fingerprint: printOf(digit), ...more };
      for (const who of [owner, manager]) {
        const response = await it.ask(who, 'POST', url(digit, path), body);
        expect(response.statusCode, response.body).toBe(202);
      }
      const jobs = await jobsOf(it);
      expect(jobs).toHaveLength(1);
      expect(jobs[0]?.arguments).toMatchObject({
        ...about,
        ...{ letters: [ref(digit)], shown: [printOf(digit)] },
      });
    }
  });

  it('is left alone when another one waits now, or none', async () => {
    const it = await world();
    for (const [digit, path, body] of [
      ['4', '/form-submitted', { fingerprint: printOf('4', 'Another text') }],
      ['5', '/form-submitted', { fingerprint: printOf('5') }],
      ['2', '/form-submitted', { fingerprint: printOf('2') }],
      ['4', '/form-problem', { fingerprint: printOf('4'), problem: 'try-again' }],
      ['5', '/form-problem', { fingerprint: printOf('5'), problem: 'broken' }],
    ] as const) {
      const response = await it.ask(owner, 'POST', url(digit, path), body);
      expect([response.statusCode, response.json()]).toMatchObject([
        409,
        { reason: 'letters-changed' },
      ]);
    }
    expect(await jobsOf(it)).toEqual([]);
  });

  it('can demand an ID only once', async () => {
    const it = await world();
    await store(it, [], { changed: [form('4', { log: [DEMAND] })] });
    await it.waitingForms.save(ZOE, [listed('4')]);
    expect((await shown(it, '4')).form?.canDemandId).toBe(false);
    const body = { fingerprint: printOf('4'), problem: 'demands-id' };
    const response = await it.ask(owner, 'POST', url('4', '/form-problem'), body);
    expect(response.json()).toMatchObject({ reason: 'letters-changed' });
    expect(await jobsOf(it)).toEqual([]);
  });

  it('says what the company was told already, and does not tell it a second time', async () => {
    const it = await world();
    const log = ['2026-12-20  Answer form broken sent.'];
    await store(it, [], { changed: [form('4', { log })] });
    await it.waitingForms.save(ZOE, [listed('4')]);
    expect((await shown(it, '4')).form?.toldThem).toEqual(['broken']);
    const report = (problem: string) =>
      it.ask(owner, 'POST', url('4', '/form-problem'), { fingerprint: printOf('4'), problem });
    expect((await report('broken')).json()).toMatchObject({ reason: 'letters-changed' });
    expect(await jobsOf(it)).toEqual([]);
    expect((await report('asks-for-more')).statusCode).toBe(202);
  });
});

describe('[reply-text] words pasted beside a reply, over HTTP', () => {
  const REPLY = `/api/people/${ZOE}/replies/r1`;
  const withReply = async (): Promise<World> => {
    const it = await world();
    const reply = { id: asReplyId('r1'), ref: asRequestRef(ref('2')), kind: 'wants_id' };
    await it.replies.add(ZOE, [
      {
        mailId: '<1@example.org>',
        reply: { ...reply, receivedAt: at(3), storedAt: at(3), content: undefined },
      },
    ]);
    return it;
  };

  it('are shown with the reply, and change nothing else: no job, no mark, no other kind', async () => {
    const it = await withReply();
    const response = await it.ask(manager, 'PUT', `${REPLY}/text`, { text: MARKER });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json<ReplyAnswer>()).toMatchObject({
      ...{ id: 'r1', kind: 'wants_id', text: 'pasted', content: { text: MARKER } },
    });
    const list = await it.ask(viewer, 'GET', `/api/people/${ZOE}/replies`);
    expect(list.json<RepliesAnswer>().replies).toMatchObject([{ id: 'r1', text: 'pasted' }]);
    expect(list.body).not.toContain(MARKER);
    expect([await jobsOf(it), it.pastedAnswers.texts]).toEqual([[], []]);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  const NEWER = 'marker-of-the-better-words';
  /** With words that somebody pasted, and what the page knows of them. */
  const withWords = async () => {
    const it = await withReply();
    await it.ask(owner, 'PUT', `${REPLY}/text`, { text: MARKER });
    it.written();
    const shown = await it.ask(manager, 'GET', REPLY);
    return { it, insteadOf: shown.json<ReplyAnswer>().textMark };
  };
  const wordsIn = async (it: World) =>
    (await it.ask(owner, 'GET', REPLY)).json<ReplyAnswer>().content?.text;

  it('can be changed, which changes nothing else and is nowhere in the log', async () => {
    const { it, insteadOf } = await withWords();
    const body = { text: `${NEWER}\n護照`, insteadOf };
    const response = await it.ask(manager, 'PUT', `${REPLY}/text`, body);
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json<ReplyAnswer>();
    expect(answer).toMatchObject({
      ...{ kind: 'wants_id', text: 'pasted', isRead: false, content: { text: body.text } },
    });
    expect(answer.textMark).not.toBe(insteadOf);
    expect(await wordsIn(it)).toBe(body.text);
    expect([await jobsOf(it), it.pastedAnswers.texts, it.written()]).toEqual([[], [], []]);
    for (const words of [MARKER, NEWER]) expect(it.logger.contains(words)).toBe(false);
  });

  it('are changed by one of two at the same time, and the other one is told', async () => {
    const { it, insteadOf } = await withWords();
    const both = ['One', 'Two'].map((text) =>
      it.ask(owner, 'PUT', `${REPLY}/text`, { text: `${NEWER} ${text}`, insteadOf }),
    );
    const answers = await Promise.all(both);
    expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    const no = answers.find(({ statusCode }) => statusCode === 409);
    expect(no?.json()).toMatchObject({ reason: 'text-changed', details: {} });
    expect(no?.body).not.toContain(NEWER);
    const kept = answers.find(({ statusCode }) => statusCode === 200);
    expect(await wordsIn(it)).toBe(kept?.json<ReplyAnswer>().content?.text);
    expect(it.logger.contains(NEWER)).toBe(false);
  });

  it('are not written over by somebody whose page showed older ones', async () => {
    const { it, insteadOf } = await withWords();
    await it.ask(owner, 'PUT', `${REPLY}/text`, { text: NEWER, insteadOf });
    const late = await it.ask(owner, 'PUT', `${REPLY}/text`, { text: 'Late', insteadOf });
    expect(late.json()).toMatchObject({ statusCode: 409, reason: 'text-changed' });
    expect(await wordsIn(it)).toBe(NEWER);
  });

  it('are not written over by somebody whose page showed none', async () => {
    const { it } = await withWords();
    const response = await it.ask(owner, 'PUT', `${REPLY}/text`, { text: NEWER });
    expect(response.json()).toMatchObject({ statusCode: 409, reason: 'text-changed' });
    expect(await wordsIn(it)).toBe(MARKER);
  });

  it('[isolation-rule-2] are changed only by whoever may paste them', async () => {
    const { it, insteadOf } = await withWords();
    for (const [who, status] of [
      [viewer, 403],
      [stranger, 404],
      [admin, 404],
    ] as const) {
      const response = await it.ask(who, 'PUT', `${REPLY}/text`, { text: NEWER, insteadOf });
      expect(response.statusCode).toBe(status);
      expect(response.body).not.toContain(MARKER);
    }
    expect(await wordsIn(it)).toBe(MARKER);
  });

  it('stay when the new ones are empty or too long', async () => {
    const { it, insteadOf } = await withWords();
    for (const text of ['', ' \n', 'x'.repeat(100_001)]) {
      const response = await it.ask(owner, 'PUT', `${REPLY}/text`, { text, insteadOf });
      expect(response.statusCode).toBe(400);
    }
    expect(await wordsIn(it)).toBe(MARKER);
    expect(it.logger.contains(MARKER)).toBe(false);
  });

  it('are refused over a text from the mailbox, which has nothing to send back', async () => {
    const it = await withReply();
    const content = { sender: 'Made Up', subject: 'Re', text: MARKER };
    const its = { ...content, isCut: false, hasAttachments: false };
    const reply = { id: asReplyId('r2'), ref: asRequestRef(ref('3')), kind: 'done', content: its };
    await it.replies.add(ZOE, [
      { mailId: '<2@example.org>', reply: { ...reply, receivedAt: at(3), storedAt: at(3) } },
    ]);
    const mail = `/api/people/${ZOE}/replies/r2`;
    expect((await it.ask(owner, 'GET', mail)).json()).not.toHaveProperty('textMark');
    const insteadOf = new NodeTextHash().sha256(MARKER);
    const response = await it.ask(owner, 'PUT', `${mail}/text`, { text: NEWER, insteadOf });
    expect(response.json()).toMatchObject({ statusCode: 409, reason: 'has-text' });
    expect((await it.ask(owner, 'GET', mail)).json()).toMatchObject({ content: its });
  });

  it('have line breaks where a scan had page breaks', async () => {
    const it = await withReply();
    const response = await it.ask(owner, 'PUT', `${REPLY}/text`, { text: 'Page 1\f\fPage 2' });
    expect(response.json<ReplyAnswer>().content?.text).toBe('Page 1\n\nPage 2');
  });

  it('are refused over a text from the mailbox, and with "nothing"', async () => {
    const it = await withReply();
    await it.replies.chooseReplyTexts(ZOE, 'nothing', 0);
    const off = await it.ask(owner, 'PUT', `${REPLY}/text`, { text: MARKER });
    expect([off.statusCode, off.json()]).toMatchObject([409, { reason: 'texts-off' }]);
    const gone = await it.ask(owner, 'PUT', `/api/people/${ZOE}/replies/r9/text`, { text: 'x' });
    expect(gone.statusCode).toBe(404);
    expect(it.logger.contains(MARKER)).toBe(false);
  });
});

describe('[isolation-rule-2] answers and forms', () => {
  it('are for the owner and for a helper who may change things, and nobody else', async () => {
    const calls = [
      ['POST', url('2', '/reply'), { text: MARKER }],
      ['POST', url('4', '/form-submitted'), { fingerprint: printOf('4') }],
      ['POST', url('4', '/form-problem'), { fingerprint: printOf('4'), problem: 'broken' }],
      ['PUT', `/api/people/${ZOE}/replies/r1/text`, { text: MARKER }],
    ] as const;
    for (const [method, its, body] of calls) {
      const it = await world();
      for (const [who, status] of [
        [viewer, 403],
        [stranger, 404],
        [admin, 404],
      ] as const) {
        const response = await it.ask(who, method, its, body);
        expect([its, response.statusCode]).toEqual([its, status]);
        expect(response.body).not.toContain(MARKER);
      }
      expect([await jobsOf(it), it.pastedAnswers.texts]).toEqual([[], []]);
    }
  });
});

it('[review-approve] the page of letters still takes no form', async () => {
  const it = await world();
  const body = { ref: ref('4'), fingerprint: printOf('4') };
  const response = await it.ask(owner, 'POST', lettersUrl('/sent'), body);
  expect(response.json()).toMatchObject({ reason: 'letters-changed' });
});
