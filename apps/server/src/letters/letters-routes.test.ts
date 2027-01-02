import {
  asJobId,
  asReplyId,
  asRequestRef,
  type Job,
  type AnswerOf,
  type NamedLetter,
  type RecordProblem,
  type ROUTES,
  type RunAnswer,
  type SendAnswer,
  type Sending,
  type SendingEnded,
  type SendStop,
  type SentLetters,
  type LetterState,
  UnreadableSendingError,
  storeMailTest,
} from '@unlisted/core';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import {
  NOBODY,
  ZOE,
  admin,
  manager,
  owner,
  stranger,
  viewer,
  world,
  type World,
} from '../people/people-world.test-helper.js';
import type { WentSoFar } from './gone-by-folder.js';
import { ANSWERS_ABOUT_LETTERS, SENDS } from './letter-decisions.js';
import {
  BY_HAND,
  LETTERS,
  REMINDER,
  WORDS,
  approval,
  approve,
  at,
  begin,
  connect,
  cutOffWhileSending,
  finish,
  last,
  named,
  over,
  page,
  ready,
  ref,
  request,
  send,
  store,
  url,
  waits,
} from './letters-world.test-helper.js';

const sending = async (it: World, who = owner): Promise<Sending> => {
  const response = await it.ask(who, 'GET', url('/sending'));
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Sending>();
};
const ended = async (it: World, who = owner): Promise<SendingEnded> => {
  const answer = await sending(it, who);
  if (answer.state !== 'ended') throw new Error(`It is ${answer.state}`);
  return answer;
};
const digits = (letters: readonly NamedLetter[]): string =>
  letters.map((letter) => letter.ref.slice(-1)).join('');
const sends = ({ jobRepository }: World): number =>
  jobRepository.queued.filter(({ kind }) => kind === 'send_approved').length;
const refusal = (response: LightMyRequestResponse) => {
  const { reason, details } = response.json<{ reason?: string; details?: unknown }>();
  return { status: response.statusCode, reason, details };
};
const refused = (reason: string, status = 409) => ({ status, reason, details: {} });
const say = (it: World, said: string, letters: readonly object[], sendId: string, who = owner) =>
  it.ask(who, 'POST', url('/open'), { sendId, letters, said });

const EMPTY = { went: [], didNotGo: [], cannotTell: [] };
/** What somebody says about a whole list. */
const sayList = (it: World, list: Partial<typeof EMPTY> | object, sendId: string, who = owner) =>
  it.ask(who, 'POST', url('/open/list'), { ...EMPTY, ...list, sendId });

/** What counts for those of which somebody cannot tell. */
const sayUnsure = (it: World, list: object, sendId: string, who = owner) =>
  it.ask(who, 'POST', url('/open/unsure'), { sendAgain: [], countAsSent: [], ...list, sendId });

const NO_DETAILS = { profile: undefined } as unknown as object;

describe('[review-approve] the letters that wait', () => {
  it('are all there with their full text, and with what an approval has to say again', async () => {
    const it = await ready();
    const { letters, ...rest } = await page(it);
    expect(letters.map(({ text }) => text)).toEqual(LETTERS.map(({ text }) => text));
    expect(letters[0]).toMatchObject({
      ...{ ref: REMINDER.ref, followUp: 'reminder', kind: 'reminder', company: 'Company 3' },
      ...{ to: REMINDER.to, subject: REMINDER.subject, byHandOnly: false },
      law: 'UK GDPR Article 17 erasure and Article 21 objection',
      fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
    });
    expect(letters[3]?.byHandOnly).toBe(true);
    const print = expect.stringMatching(/^[0-9a-f]{64}$/) as string;
    expect(rest).toEqual({
      ...{ listVersion: (await it.requests.load(ZOE))?.lettersVersion, detailsVersion: 1 },
      ...{ consent: print, mailbox: print, hasLetters: true, damaged: 0, hasMailbox: true },
      remindersWait: false,
      today: { limit: 50, left: 50, isOneMoreUsed: false },
    });
  });

  it('say which of them went before, also to another address', async () => {
    const it = await ready();
    const [first, second, reminder] = [waits('1'), waits('2'), REMINDER].map(
      ({ byHandOnly: _, ...went }) => went,
    );
    if (!first || !second || !reminder) throw new Error('No letters');
    await store(it, LETTERS, {
      sent: [
        { ...first, sentAt: at(3) },
        { ...second, to: 'before@company-2.example.org', sentAt: at(4) },
        // The first letter to that company, and other words, are another matter.
        { ...reminder, followUp: undefined, sentAt: at(5) } as unknown as typeof reminder,
        { ...first, text: 'Other words.', sentAt: at(6) },
      ],
    });
    const { letters } = await page(it);
    expect(letters.map(({ wentAlready }) => wentAlready)).toEqual([
      undefined,
      { at: at(3).toISOString() },
      { at: at(4).toISOString() },
      undefined,
    ]);
  });

  it('say which of them goes again, because something went for its request before', async () => {
    const it = await ready();
    // A reminder is another letter than the one that went.
    await store(it, LETTERS, { changed: [request('2', { sentAt: at(4) })] });
    const { letters } = await page(it);
    expect(letters.map(({ goesAgain }) => goesAgain)).toEqual([
      undefined,
      undefined,
      { at: at(4).toISOString() },
      undefined,
    ]);
  });

  it('[status-mapping] say which of them the removal tool does not send, for want of a checked way', async () => {
    const it = await ready();
    const notCovered = async () => (await page(it)).letters.map((one) => one.notCovered);
    expect(await notCovered()).toEqual([undefined, undefined, undefined, undefined]);
    await it.requests.saveNotCovered(ZOE, [ref('1')]);
    expect(await notCovered()).toEqual([undefined, true, undefined, undefined]);
    // All that wait are approved together, because the tool can find a way until then.
    expect((await send(it, approval(await page(it)))).statusCode).toBe(200);
  });

  it('are counted and stop everything when one cannot be read', async () => {
    const it = await ready();
    const before = await page(it);
    it.requests.damage(ZOE, 'waiting', ref('1'));
    const now = await page(it);
    expect(now).toMatchObject({ damaged: 1, whyNotSend: 'unreadable' });
    expect(now.letters).toHaveLength(3);
    expect(refusal(await send(it, approval(before)))).toEqual(refused('letters-changed'));
    expect(refusal(await send(it, approval(now)))).toEqual(refused('letters-changed'));
    expect(it.logger.contains('letter.kind')).toBe(true);
  });

  it('are none for somebody without details, or where no letters can be written', async () => {
    const it = await world();
    await it.addPerson(ZOE, NO_DETAILS);
    expect(await page(it)).toMatchObject({ letters: [], hasLetters: false, listVersion: '' });
  });
});

describe('[review-approve] a reminder to a company that did answer', () => {
  const answers = (it: World, digit: string, kind: string, day: number) =>
    it.replies.add(ZOE, [
      {
        mailId: `<${digit}-${kind}-${String(day)}@example.org>`,
        reply: {
          id: asReplyId(`reply-${digit}-${kind}-${String(day)}`),
          ...{ ref: ref(digit), receivedAt: at(day), storedAt: at(28), kind },
          content: {
            ...{ sender: WORDS, subject: WORDS, text: WORDS, isCut: false, hasAttachments: false },
          },
        },
      },
    ]);
  const said = async (it: World, who = owner) =>
    (await page(it, who)).letters.map((letter) => [
      letter.ref.slice(-1),
      letter.answeredUnclearly?.at,
    ]);
  const TWO = [REMINDER, waits('5', { kind: 'reminder', followUp: 'reminder' }), waits('1')];

  it('has the day of the newest answer whose meaning is not clear, for everybody who sees it', async () => {
    const it = await ready({}, TWO);
    await answers(it, '3', 'unclear', 12);
    await answers(it, '3', 'unclear', 10);
    // That one is clear, and it is newer.
    await answers(it, '3', 'received', 14);
    for (const who of [owner, manager, viewer]) {
      expect(await said(it, who)).toEqual([
        ['3', at(12).toISOString()],
        ['5', undefined],
        ['1', undefined],
      ]);
    }
  });

  it('says so too once somebody has read it', async () => {
    const it = await ready({}, TWO);
    await answers(it, '3', 'unclear', 12);
    await it.replies.markRead(ZOE, asReplyId('reply-3-unclear-12'), at(13));
    expect((await said(it))[0]).toEqual(['3', at(12).toISOString()]);
  });

  it.each(['click_link', 'a-word-of-a-later-version'])(
    'counts %s, which waits for somebody to read it as well',
    async (kind) => {
      const it = await ready({}, TWO);
      await answers(it, '5', kind, 12);
      expect((await said(it))[1]).toEqual(['5', at(12).toISOString()]);
    },
  );

  it('has nothing after an answer that is clear, and beside any other letter', async () => {
    const it = await ready({}, TWO);
    await answers(it, '3', 'received', 12);
    await answers(it, '1', 'unclear', 12);
    expect((await said(it)).map(([, day]) => day)).toEqual([undefined, undefined, undefined]);
  });

  it('changes nothing in what can be approved', async () => {
    const it = await ready({}, TWO);
    const before = await page(it);
    await answers(it, '3', 'unclear', 12);
    const now = await page(it);
    expect(approval(now)).toEqual(approval(before));
    expect(now.whyNotSend).toBeUndefined();
    expect((await send(it, approval(before))).statusCode).toBe(200);
    expect((await last(it)).letters.map(({ part }) => part)).toEqual(['send', 'send', 'send']);
  });
});

describe('[review-approve] why "Send" is off', () => {
  const why = async (it: World, who = owner) => (await page(it, who)).whyNotSend;

  it('is nothing when all is there, and who asks for everybody but the owner', async () => {
    const it = await ready();
    expect(await why(it)).toBeUndefined();
    for (const who of [manager, viewer]) {
      const answer = await page(it, who);
      expect(answer.whyNotSend).toBe('only-the-owner');
      expect([answer.consent, answer.mailbox]).toEqual([undefined, undefined]);
    }
  });

  it('has whether a mailbox is connected beside it, for whoever may look at the mailbox', async () => {
    const it = await ready();
    const has = async (who = owner) => (await page(it, who)).hasMailbox;
    expect([await has(), await has(manager), await has(viewer)]).toEqual([true, true, undefined]);
    await it.credentialRepository.removeMailConnection(ZOE, 'mailbox-1');
    expect([await has(), await has(manager), await has(viewer)]).toEqual([false, false, undefined]);
  });

  it('is the agreement, the mailbox, or its test', async () => {
    const without = await world();
    await without.addPerson(ZOE);
    expect(await why(without)).toBe('no-consent');

    const it = await ready();
    await it.ask(owner, 'DELETE', `/api/people/${ZOE}/consent`);
    expect(await why(it)).toBe('no-consent');

    const alone = await ready();
    await alone.credentialRepository.removeMailConnection(ZOE, 'mailbox-1');
    expect(await why(alone)).toBe('no-mailbox');
    await alone.people.rememberByHand(ZOE, true);
    expect(await why(alone)).toBe('sends-by-hand');
    const failed = {
      state: 'failed',
      about: 'sending',
      problem: 'wrong-password',
      refused: 2,
    } as const;
    for (const lastTest of [undefined, storeMailTest(failed, at(2))]) {
      await alone.credentialRepository.removeMailConnection(ZOE, 'mailbox-1');
      await connect(alone, { lastTest });
      expect(await why(alone)).toBe('mailbox-not-ready');
    }
  });

  it('is a folder that is on hold, unless a job is at work there', async () => {
    const it = await ready({ holdOf: () => Promise.resolve(HOLD) });
    expect(await why(it)).toBe('on-hold');
  });

  it('is a send that is on, a question, and the tool that is still being told', async () => {
    const it = await ready();
    const { id } = await approve(it);
    expect(await why(it)).toBe('letters-on-their-way');
    await over(it, { 1: 'open', 3: 'went' }, { stopped: 'interrupted', mayHaveGone: 'one' });
    expect(await why(it)).toBe('open-question');
    expect((await say(it, 'went', [{ ref: ref('1') }], id)).statusCode).toBe(200);
    expect(await why(it)).toBe('still-telling');
  });

  it('is a company that is not chosen any more, until a job has taken its letters out', async () => {
    const it = await ready();
    await approve(it);
    await over(it, {}, { stopped: 'not-chosen', failure: 'nothing-sent' });
    expect(await why(it)).toBe('not-chosen');

    it.clock.advanceMs(at(29, 11).getTime() - it.clock.now().getTime());
    const pressed = await it.ask(manager, 'POST', url('/not-chosen'));
    expect(pressed.json()).toMatchObject({ kind: 'prepare', state: 'queued' });
    // A second press starts nothing.
    expect((await it.ask(owner, 'POST', url('/not-chosen'))).json()).toEqual(pressed.json());
    // It writes no new letter to anybody.
    expect(it.jobRepository.queued.slice(1)).toMatchObject([
      { kind: 'prepare', arguments: { atMostLetters: 0, atMostForms: 0 } },
    ]);
    const job = await begin(it);
    expect(await why(it)).toBe('not-chosen');
    await finish(it, job);
    expect(await why(it)).toBeUndefined();
  });
});

describe('[review-approve] a folder that does not have the details of now', () => {
  it('is why "Send" is off, until a job has handed them over', async () => {
    const it = await ready();
    const why = async (who = owner) => (await page(it, who)).whyNotSend;
    // As after an admin said "use what is there": nobody knows which details are in it.
    await it.folderDetails.noteVersion(ZOE, undefined);
    expect(await why()).toBe('folder-behind');
    expect(await why(viewer)).toBe('only-the-owner');
    const pressed = await it.ask(owner, 'POST', url('/not-chosen'));
    expect(pressed.json()).toMatchObject({ kind: 'prepare', state: 'queued' });
    const job = await begin(it);
    expect(await why()).toBe('folder-behind');
    await it.folderDetails.noteVersion(ZOE, 1);
    await finish(it, job);
    expect(await why()).toBeUndefined();
    await it.folderDetails.noteVersion(ZOE, 7);
    expect(await why()).toBe('folder-behind');
    // Without a letter that waits, there is nothing to repair for it.
    await store(it, []);
    expect(await why()).toBeUndefined();
  });
});

const HOLD = { why: 'replaced', since: undefined, adminsWereTold: false } as unknown as NonNullable<
  AnswerOf<typeof ROUTES.overview>['hold']
>;

describe('[isolation-rule-2] who may do what with letters', () => {
  const PATHS = [
    ['GET', ''],
    ['GET', '/sending'],
    ['GET', '/sent'],
    ['POST', '/send'],
    ['POST', '/open'],
    ['POST', '/open/list'],
    ['POST', '/set-aside'],
    ['POST', '/sent'],
    ['POST', '/not-chosen'],
  ] as const;

  /** A request that works, for each of them. */
  async function bodies(it: World): Promise<Readonly<Record<string, object>>> {
    const shown = await page(it);
    const [letter] = approval(shown).letters;
    if (letter === undefined) throw new Error('No letter');
    return {
      '/send': approval(shown),
      '/open': { sendId: 'made-up', letters: [{ ref: letter.ref }], said: 'went' },
      '/open/list': { ...EMPTY, sendId: 'made-up', went: [{ ref: letter.ref }] },
      '/set-aside': { letters: [letter] },
      '/sent': letter,
    };
  }

  it('is nothing for a stranger, who gets the same as for nobody', async () => {
    const it = await ready();
    const given = await bodies(it);
    for (const who of [stranger, admin]) {
      for (const [method, path] of PATHS) {
        const body = method === 'POST' ? given[path] : undefined;
        const answer = await it.ask(who, method, url(path), body);
        const nobody = await it.ask(who, method, url(path, NOBODY), body);
        expect(answer.statusCode, path).toBe(404);
        expect(answer.body, path).toBe(nobody.body);
      }
    }
    expect(it.jobRepository.queued).toEqual([]);
  });

  it('is to read for a viewer, and no decision', async () => {
    const it = await ready();
    const given = await bodies(it);
    for (const [method, path] of PATHS) {
      const body = method === 'POST' ? given[path] : undefined;
      const { statusCode } = await it.ask(viewer, method, url(path), body);
      expect(statusCode, path).toBe(method === 'GET' ? 200 : 403);
    }
    expect(it.jobRepository.queued).toEqual([]);
  });

  it('is to mark as sent for a manager, and nothing that decides what goes', async () => {
    const it = await ready();
    const given = await bodies(it);
    for (const path of ['/send', '/open', '/open/list', '/set-aside']) {
      const answer = await it.ask(manager, 'POST', url(path), given[path]);
      expect(refusal(answer), path).toEqual(refused('only-the-owner', 403));
    }
    expect(it.jobRepository.queued).toEqual([]);
    expect((await it.ask(manager, 'POST', url('/sent'), given['/sent'])).statusCode).toBe(200);
    expect(it.jobRepository.queued).toMatchObject([
      { kind: 'act', requestedBy: manager.accountId },
    ]);
  });

  it('tells a stranger nothing after many presses either', async () => {
    const it = await ready();
    const [letter] = (await page(it)).letters;
    for (let count = 0; count < SENDS.atOnce + 3; count += 1) {
      const body = { letters: [{ ref: letter?.ref, fingerprint: String(count) }] };
      expect((await it.ask(stranger, 'POST', url('/set-aside'), body)).statusCode).toBe(404);
    }
  });
});

describe('[review-approve] approving', () => {
  it('lets exactly the letters go that were shown, and passes on what came back', async () => {
    const it = await ready();
    const shown = await page(it);
    const response = await send(it, approval(shown, 1));
    const { id, letters, ...saved } = await last(it);
    expect(response.json()).toEqual({ state: 'waiting', id, went: [], of: 2 });
    expect(letters.map((letter) => [letter.ref.slice(-1), letter.part])).toEqual([
      ['3', 'send'],
      ['1', 'send'],
      ['2', 'set-aside'],
      ['4', 'by-hand'],
    ]);
    expect(saved).toMatchObject({
      ...{ listVersion: shown.listVersion, profileVersion: shown.detailsVersion },
      ...{ consent: shown.consent, mailbox: shown.mailbox },
      ...{ sendAllTheSame: false, approvedBy: owner.accountId },
    });
    expect(it.written()).toMatchObject([{ action: 'batch-approved', details: { letters: 2 } }]);
  });

  it('takes "send all the same" for this one time', async () => {
    const it = await ready();
    await send(it, { ...approval(await page(it)), sendAllTheSame: true });
    expect((await last(it)).sendAllTheSame).toBe(true);
    await over(it, { 1: 'went' });
    await approve(it);
    expect((await last(it)).sendAllTheSame).toBe(false);
  });

  it('starts one send for two presses, one after the other, at once, or from two windows', async () => {
    const it = await ready();
    const [first, second] = [approval(await page(it)), approval(await page(it), 1)];
    const answers = await Promise.all([send(it, first), send(it, first), send(it, second)]);
    answers.push(await send(it, first), await send(it, second));
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200, 200, 200]);
    // Whoever did not start it learns that, because the letters can be others than theirs.
    expect(answers.map((each) => each.json<SendAnswer>().startedBefore)).toEqual([
      undefined,
      ...[true, true, true, true],
    ]);
    expect(await sending(it)).not.toHaveProperty('startedBefore');
    const { id } = await last(it);
    for (const answer of answers) expect(answer.json()).toMatchObject({ state: 'waiting', id });
    expect(sends(it)).toBe(1);

    // Also while it runs, and with a page from before when it is over.
    const job = await begin(it);
    expect((await send(it, first)).json()).toMatchObject({ state: 'running', id });
    const end = { at: at(29, 10), mayHaveGone: 'none', tries: 3, isOneMore: false } as const;
    const outcomes = [{ ref: ref('1'), state: 'went' }] as const;
    await it.sendings.end(ZOE, (await last(it)).id, { ...end, outcomes }, []);
    await finish(it, job);
    expect(refusal(await send(it, first))).toEqual(refused('letters-changed'));
    expect(sends(it)).toBe(1);
  });

  it('gives the answer of the first press to one that looked before that was saved', async () => {
    const it = await ready();
    const body = approval(await page(it));
    const { id } = await approve(it);
    vi.spyOn(it.sendings, 'findLast').mockResolvedValueOnce(undefined);
    const second = await send(it, body);
    expect([second.statusCode, second.json()]).toMatchObject([200, { state: 'waiting', id }]);
    expect(sends(it)).toBe(1);
  });

  it.each([
    ['another list', { listVersion: 'other' }],
    ['other details', { basedOn: 2 }],
    ['another agreement', { consent: 'a'.repeat(64) }],
    ['another mailbox', { mailbox: 'b'.repeat(64) }],
    ['a mailbox that is no fingerprint', { mailbox: 'none' }],
    ['something odd', { listVersion: '\u0000', consent: '\u0000', mailbox: '\u0000' }],
  ])('sends nothing for %s', async (_, more) => {
    const it = await ready();
    const answer = await send(it, { ...approval(await page(it)), ...more });
    expect(refusal(answer)).toEqual(refused('letters-changed'));
    expect(it.jobRepository.queued).toEqual([]);
  });

  it('sends nothing for other letters than those that wait', async () => {
    const it = await ready();
    const good = approval(await page(it));
    const { letters } = good;
    const [first, ...others] = letters;
    if (first === undefined) throw new Error('No letters');
    const byHand = (await page(it)).letters.filter(({ byHandOnly }) => byHandOnly).map(named);
    for (const [what, wrong] of [
      ['one is missing', others],
      ['one says something else', [{ ...first, fingerprint: 'f'.repeat(64) }, ...others]],
      ['one is twice there', [first, ...letters]],
      ['one is not known', [...letters, { ...first, ref: 'req-0000000f' }]],
      ['one is to be sent by hand', [...letters, ...byHand]],
    ] as const) {
      const answer = await send(it, { ...good, letters: wrong });
      expect(refusal(answer), what).toEqual(refused('letters-changed'));
    }
    expect(it.jobRepository.queued).toEqual([]);
    const none = { ...good, letters: [], setAside: letters };
    expect(refusal(await send(it, none))).toEqual(refused('nothing-to-send'));
  });

  it('says what is missing, and an agreement that was given again is another one', async () => {
    const it = await ready();
    const before = approval(await page(it));
    const consent = `/api/people/${ZOE}/consent`;
    await it.ask(owner, 'DELETE', consent);
    expect(refusal(await send(it, before))).toEqual(refused('no-consent'));

    const other = await ready();
    const shown = approval(await page(other));
    await other.credentialRepository.removeMailConnection(ZOE, 'mailbox-1');
    expect(refusal(await send(other, shown))).toEqual(refused('letters-changed'));
    await connect(other, { lastTest: undefined });
    expect(refusal(await send(other, shown))).toEqual(refused('mailbox-not-ready'));
    expect([...it.jobRepository.queued, ...other.jobRepository.queued]).toEqual([]);
  });

  it('[replies] lets no reminder go after a look that failed, until the owner has looked', async () => {
    const it = await ready();
    const look = { jobId: asJobId('job-0'), startedAt: at(1), gotToEnd: false, whyNot: undefined };
    await it.looks.save(ZOE, { ...look, newReplies: 0, unclearMail: 0, hadMore: false });
    const seen = await page(it);
    expect(seen).toMatchObject({ remindersWait: true, failedLook: 'job-0' });
    expect(seen).not.toHaveProperty('whyNotSend');
    const shown = approval(seen);
    expect(refusal(await send(it, shown))).toEqual(refused('look-failed'));
    expect(sends(it)).toBe(0);

    // The others may go without it.
    const other = await ready();
    await other.looks.save(ZOE, { ...look, newReplies: 0, unclearMail: 0, hadMore: false });
    const [first, ...rest] = shown.letters;
    if (first === undefined) throw new Error('No letter');
    const without = { ...shown, letters: rest, setAside: [first] };
    expect((await send(other, without)).statusCode).toBe(200);

    const looked = `/api/people/${ZOE}/replies/looked-myself`;
    const body = { look: seen.failedLook };
    expect(await it.ask(manager, 'POST', looked, body)).toMatchObject({ statusCode: 403 });
    expect((await it.ask(owner, 'POST', looked)).statusCode).toBe(400);
    // Another look has failed since the page was opened.
    expect(refusal(await it.ask(owner, 'POST', looked, { look: 'job-9' }))).toEqual(
      refused('another-look'),
    );
    expect(refusal(await send(it, shown))).toEqual(refused('look-failed'));
    expect(await it.ask(owner, 'POST', looked, body)).toMatchObject({ statusCode: 204, body: '' });
    const after = await page(it);
    expect(after).toMatchObject({ remindersWait: false });
    expect(after).not.toHaveProperty('failedLook');
    expect((await send(it, shown)).statusCode).toBe(200);
  });

  it('[replies] says of no look that is still on that it failed', async () => {
    const it = await ready();
    const jobId = asJobId('job-look');
    await it.jobRepository.add({
      ...{ id: jobId, personId: ZOE, kind: 'read_replies', arguments: {} },
      ...{ requestedBy: owner.accountId, createdAt: at(1) },
    });
    await it.jobRepository.claimNext({ mark: 'mark', startedAt: at(1), except: [] });
    await it.looks.save(ZOE, {
      ...{ jobId, startedAt: at(1), gotToEnd: false, whyNot: undefined },
      ...{ newReplies: 0, unclearMail: 0, hadMore: false },
    });
    const seen = await page(it);
    expect(seen).toMatchObject({ remindersWait: true });
    expect(seen).not.toHaveProperty('failedLook');
    const answer = (await send(it, approval(seen))).json<{ readonly message: string }>();
    expect(answer).toMatchObject({ reason: 'look-failed' });
    expect(answer.message).not.toMatch(/did not work|failed/);
    const looked = `/api/people/${ZOE}/replies/looked-myself`;
    const pressed = await it.ask(owner, 'POST', looked, { look: jobId });
    expect(refusal(pressed)).toEqual(refused('another-look'));
    expect(await page(it)).toMatchObject({ remindersWait: true });
  });

  it('asks first what became of a letter', async () => {
    const it = await ready();
    await approve(it);
    await over(it, { 1: 'open' }, { stopped: 'interrupted', mayHaveGone: 'one' });
    expect(refusal(await send(it, approval(await page(it))))).toEqual(refused('open-question'));
  });

  it('takes hundreds of letters, and no more than there can be', async () => {
    const many = Array.from({ length: 900 }, (_, index) => ({
      ...waits('1'),
      ref: ref('1').replace('00000001', index.toString(16).padStart(8, '0')) as typeof REMINDER.ref,
    }));
    const it = await ready({}, many);
    const body = approval(await page(it));
    expect(JSON.stringify(body).length).toBeGreaterThan(80_000);
    expect((await send(it, body)).statusCode).toBe(200);
    const tooMany = { ...body, letters: Array(2001).fill(body.letters[0]) as object[] };
    expect((await send(it, tooMany)).statusCode).toBe(400);
  });
});

describe('[review-approve] a letter that may arrive twice', () => {
  /** Somebody said that these went, and closed the question, although the tool still has them waiting. */
  async function closed(): Promise<World> {
    const it = await ready();
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open' }, { stopped: 'interrupted', mayHaveGone: 'any' });
    const both = [{ ref: ref('1') }, { ref: ref('2') }];
    expect((await say(it, 'went', both, id)).statusCode).toBe(200);
    expect(refusal(await say(it, 'close-anyway', both, id))).toEqual(refused('still-telling'));
    expect(await ended(it)).toMatchObject({ canCloseAnyway: false, open: [] });
    await finish(it, await begin(it), 'upstream');
    const answer = await ended(it);
    expect([answer.canCloseAnyway, digits(answer.toTell)]).toEqual([true, '12']);
    expect((await say(it, 'close-anyway', both, id)).statusCode).toBe(200);
    expect(await ended(it)).toMatchObject({ canCloseAnyway: false, toTell: [] });
    return it;
  }

  it('is named, and goes only after a yes for that very letter', async () => {
    const it = await closed();
    const body = approval(await page(it));
    const asked = {
      ...{ status: 409, reason: 'may-arrive-twice' },
      details: {
        letters: [
          { ref: ref('1'), company: 'Company 1', kind: 'first-letter' },
          { ref: ref('2'), company: 'Company 2', kind: 'first-letter' },
        ],
      },
    };
    expect(refusal(await send(it, body))).toEqual(asked);
    const yesFor = (...yes: readonly string[]) => ({
      ...body,
      letters: body.letters.map((letter) => ({
        ...letter,
        mayArriveTwice: yes.includes(letter.ref),
      })),
    });
    // A yes for one of them, or for a letter that nobody was asked about, says nothing about the other.
    expect(refusal(await send(it, yesFor(ref('1'), ref('3'))))).toEqual({
      ...asked,
      details: { letters: asked.details.letters.slice(1) },
    });
    expect(sends(it)).toBe(1);
    expect((await send(it, yesFor(ref('1'), ref('2')))).statusCode).toBe(200);
    expect(sends(it)).toBe(2);
  });

  it('needs no yes to be set aside, and a yes counts for one press', async () => {
    const it = await closed();
    const body = approval(await page(it), 2);
    expect(digits(body.setAside as unknown as NamedLetter[])).toBe('12');
    const yes = approval(await page(it));
    const all = yes.letters.map((letter) => ({ ...letter, mayArriveTwice: true }));
    expect((await send(it, { ...yes, letters: all })).statusCode).toBe(200);
    await over(it, {}, { stopped: 'server-unreachable' });
    expect(refusal(await send(it, approval(await page(it)))).reason).toBe('may-arrive-twice');
    expect((await send(it, approval(await page(it), 2))).statusCode).toBe(200);
  });
});

describe('[review-approve] what became of a send', () => {
  it('is nothing before the first one', async () => {
    expect(await sending(await ready())).toEqual({ state: 'none' });
  });

  it('says how many have gone while it is on, for everybody who may see the person', async () => {
    const seen: number[] = [];
    const it = await ready({
      wentSoFar: (_, letters) => {
        seen.push(letters.length);
        return Promise.resolve([{ ref: ref('1') }]);
      },
    });
    const { id } = await approve(it, 1);
    expect(await sending(it)).toEqual({ state: 'waiting', id, went: [], of: 2 });
    // Before anything may be on its way, nobody looks into the folder.
    expect(seen).toEqual([]);
    const job = await begin(it);
    expect(await sending(it)).toEqual({ state: 'running', id, went: [], of: 2 });
    const outcomes = [
      { ref: ref('1'), state: 'open' },
      { ref: ref('3'), followUp: 'reminder', state: 'open' },
    ] as const;
    const end = { at: at(29), mayHaveGone: 'any', tries: 2, isOneMore: false } as const;
    await it.sendings.end(ZOE, (await last(it)).id, { ...end, outcomes }, []);
    const went = [{ ref: ref('1'), company: 'Company 1', kind: 'first-letter' }];
    for (const who of [owner, manager, viewer]) {
      expect(await sending(it, who)).toEqual({ state: 'running', id, went, of: 2 });
    }
    await finish(it, job, 'sending-stopped');
    expect(await sending(it)).toMatchObject({ state: 'ended', mayHaveGone: 'any' });
  });

  it('[status-mapping] has none that the removal tool left there, for want of a checked way', async () => {
    const it = await ready();
    await it.requests.saveNotCovered(ZOE, [ref('1')]);
    const { id } = await approve(it);
    expect(await sending(it)).toMatchObject({ state: 'waiting', id, of: 2 });
    await over(it, { '2': 'went', '3': 'went' });
    const its = await ended(it);
    expect([its.went.length, its.of]).toEqual([2, 2]);
    expect(its.stillWait).toEqual([]);
    expect(its).not.toHaveProperty('hadNoTurn');
  });

  describe('when more wait than may go in one day', () => {
    const LIMIT = 50;
    const many = (from: number, count: number) =>
      Array.from({ length: count }, (_, at) => ({
        ...waits('1'),
        ref: asRequestRef(`req-${String(from + at).padStart(8, '0')}`),
      }));
    /** The job of the last send begins with these first letters, right before the first one goes. */
    const starts = async (it: World, when: Date, tries: number) => {
      const job = await begin(it);
      const { fingerprint, id, letters } = await last(it);
      const its = letters.filter(({ part }) => part === 'send');
      const yes = {
        ...{ sendId: id, fingerprint, isAnyToSetAside: false },
        letters: its.map((one) => ({ ...waits('1'), ...one })),
      } as unknown as Parameters<World['sendings']['begin']>[2]['yes'];
      const begun = { jobId: job.id, at: when, yes, tries, isOneMore: false };
      expect(await it.sendings.begin(ZOE, id, begun)).toBe(true);
      return job;
    };
    const ends = async (it: World, job: Pick<Job, 'id'>, went: number, when: Date, more = {}) => {
      const { id, letters } = await last(it);
      const outcomes = letters
        .filter(({ part }) => part === 'send')
        .slice(0, went)
        .map(({ ref: its }) => ({ ref: its, state: 'went' as const }));
      const end = { at: when, mayHaveGone: 'none', tries: went, isOneMore: false } as const;
      expect(await it.sendings.end(ZOE, id, { ...end, ...more, outcomes }, [])).toBe(true);
      await store(it, many(went, letters.length - went));
      await finish(it, job);
    };

    it('says how many may go, before the first one goes and while they do', async () => {
      const it = await ready({}, many(0, LIMIT + 5));
      await approve(it);
      const its = { went: [], of: LIMIT, forAnotherDay: 5 };
      expect(await sending(it)).toMatchObject({ state: 'waiting', ...its });
      const when = it.clock.now();
      const job = await starts(it, when, LIMIT);
      expect(await sending(it)).toMatchObject({ state: 'running', ...its });
      // What came of them is stored a moment before the job is over.
      it.clock.advanceMs(1000);
      const { id, letters } = await last(it);
      const end = { at: it.clock.now(), mayHaveGone: 'none', isOneMore: false } as const;
      const outcomes = letters
        .slice(0, LIMIT)
        .map(({ ref: its }) => ({ ref: its, state: 'went' as const }));
      // Some were tried twice, so this number says nothing about the day any more.
      expect(await it.sendings.end(ZOE, id, { ...end, tries: 53, outcomes }, [])).toBe(true);
      const over = await sending(it);
      expect(over).toMatchObject({ state: 'running', of: LIMIT });
      expect(over).not.toHaveProperty('forAnotherDay');
      await finish(it, job);
    });

    it('names afterwards how many had no turn, and counts what went before on that day', async () => {
      const it = await ready({}, many(0, LIMIT + 5));
      await approve(it);
      await ends(it, await starts(it, it.clock.now(), LIMIT), LIMIT, it.clock.now());
      const first = await ended(it);
      expect([first.went.length, first.stillWait.length]).toEqual([LIMIT, 5]);
      expect(first).toMatchObject({ of: LIMIT + 5, hadNoTurn: 5 });

      // On the next day there is room again. It is still true of the send before.
      it.clock.advanceMs(3 * 24 * 60 * 60 * 1000);
      expect(await ended(it)).toMatchObject({ hadNoTurn: 5 });
      await store(it, many(100, 48));
      await approve(it);
      expect(await sending(it)).toMatchObject({ of: 48 });
      expect(await sending(it)).not.toHaveProperty('forAnotherDay');
      await ends(it, await starts(it, it.clock.now(), 48), 48, it.clock.now());
      expect(await ended(it)).not.toHaveProperty('hadNoTurn');
      it.clock.advanceMs(1000);
      await store(it, many(200, 6));
      await approve(it);
      expect(await sending(it)).toMatchObject({ of: 2, forAnotherDay: 4 });
    });

    it('does not say it of those that somebody took out since, or when something stopped it', async () => {
      const it = await ready({}, many(0, LIMIT + 5));
      await approve(it);
      await ends(it, await starts(it, it.clock.now(), LIMIT), LIMIT, it.clock.now());
      await store(it, many(LIMIT, 2));
      expect(await ended(it)).toMatchObject({ hadNoTurn: 2 });
      await store(it, []);
      expect(await ended(it)).not.toHaveProperty('hadNoTurn');

      const other = await ready({}, many(0, LIMIT + 5));
      await approve(other);
      const job = await starts(other, other.clock.now(), LIMIT);
      await ends(other, job, 3, other.clock.now(), { stopped: 'server-unreachable' });
      const answer = await ended(other);
      expect(answer.stillWait).toHaveLength(LIMIT + 2);
      expect(answer).not.toHaveProperty('hadNoTurn');
    });

    it.each([LIMIT + 2, 2 * LIMIT, 3])(
      'says the same of a send when the limit is %i since',
      async (limit) => {
        const it = await ready({}, many(0, LIMIT + 5));
        await approve(it);
        const job = await starts(it, it.clock.now(), LIMIT);
        const during = await sending(it);
        it.changeLettersADay(limit);
        expect(await sending(it)).toEqual(during);
        it.changeLettersADay(LIMIT);
        await ends(it, job, LIMIT, it.clock.now());
        const before = await ended(it);
        expect(before).toMatchObject({ of: LIMIT + 5, hadNoTurn: 5 });
        it.changeLettersADay(limit);
        expect(await ended(it)).toEqual(before);
      },
    );

    it('goes by the limit of now only until the send begins', async () => {
      const it = await ready({}, many(0, LIMIT + 5));
      await approve(it);
      it.changeLettersADay(LIMIT + 2);
      expect(await sending(it)).toMatchObject({ of: LIMIT + 2, forAnotherDay: 3 });
      const its = await starts(it, it.clock.now(), LIMIT + 2);
      await ends(it, its, 1, it.clock.now(), { stopped: 'server-unreachable' });
      expect(await ended(it)).not.toHaveProperty('hadNoTurn');
    });

    it('does not say that an answer or a reminder had no turn, because the limit holds none back', async () => {
      const it = await ready({}, [REMINDER, ...many(0, 3)]);
      await approve(it);
      const job = await begin(it);
      const { id } = await last(it);
      const end = { at: it.clock.now(), mayHaveGone: 'none', tries: 1, isOneMore: false } as const;
      const outcomes = [{ ref: many(0, 1)[0]?.ref ?? ref('0'), state: 'went' }] as const;
      expect(await it.sendings.end(ZOE, id, { ...end, outcomes }, [])).toBe(true);
      await finish(it, job);
      const answer = await ended(it);
      expect(answer.stillWait).toHaveLength(3);
      expect(answer).toMatchObject({ hadNoTurn: 2 });
    });
  });

  it('goes on when the folder cannot be read at that moment', async () => {
    const it = await ready({ wentSoFar: () => Promise.reject(new Error('made up')) });
    await approve(it);
    await begin(it);
    const outcomes = [{ ref: ref('1'), state: 'open' }] as const;
    const end = { at: at(29), mayHaveGone: 'one', tries: 2, isOneMore: false } as const;
    await it.sendings.end(ZOE, (await last(it)).id, { ...end, outcomes }, []);
    expect(await sending(it)).toMatchObject({ state: 'running', went: [], of: 3 });
  });

  describe('after it was cut off', () => {
    const HELD = { why: 'cut-off', since: undefined, adminsWereTold: true } as const;
    const wentSoFar: WentSoFar = (_, letters) =>
      Promise.resolve(letters.filter((each) => each.ref === ref('1')));
    const cutOff = async (parts: Parameters<typeof ready>[0], states = OPEN) => {
      const it = await ready({ holdOf: () => Promise.resolve(HELD), ...parts });
      await approve(it);
      await over(it, states, { stopped: 'cut-off', mayHaveGone: 'any' });
      return it;
    };
    const OPEN: Readonly<Record<string, LetterState>> = { 1: 'open', 2: 'open', 3: 'open' };

    it('says what went as the removal tool has noted it, while an admin still has to look', async () => {
      const it = await cutOff({ wentSoFar });
      for (const who of [owner, manager, viewer]) {
        const answer = await sending(it, who);
        if (answer.state !== 'ended') throw new Error('It has not ended');
        expect(answer.went).toEqual([
          { ref: ref('1'), company: 'Company 1', kind: 'first-letter' },
        ]);
        expect([digits(answer.open), answer.of]).toEqual(['32', 3]);
        expect(answer.saidToHaveGone).toEqual([]);
      }
      // It is only shown. What is stored changes when the admin has looked.
      expect((await last(it)).letters.map(({ state }) => state)).not.toContain('went');
    });

    it('does so too when what was approved cannot be read', async () => {
      const it = await cutOff({ wentSoFar });
      it.sendings.find = () => Promise.reject(new UnreadableSendingError(ZOE, 'sending.began_at'));
      const answer = await ended(it);
      expect([digits(answer.went), digits(answer.open)]).toEqual(['1', '32']);
    });

    it('takes back no answer that somebody gave', async () => {
      const said = await cutOff({ wentSoFar }, { ...OPEN, 1: 'to-mark' });
      const answer = await ended(said);
      expect([digits(answer.toTell), digits(answer.went)]).toEqual(['1', '']);
    });

    describe('and while the folder cannot be read', () => {
      const ONE = [{ ref: ref('1') }];
      const LIST = { didNotGo: [...ONE, { ref: ref('2') }] };
      const withFolder = async () => {
        const folder: { canBeRead: boolean; why: RecordProblem } = {
          canBeRead: true,
          why: 'cut-off',
        };
        const it = await cutOff({
          holdOf: () => Promise.resolve({ ...HELD, why: folder.why }),
          wentSoFar: (...given) =>
            folder.canBeRead ? wentSoFar(...given) : Promise.reject(new Error('made up')),
        });
        return { it, folder, id: (await last(it)).id };
      };

      it('calls none of them unknown, because some went for certain, and says so to everybody', async () => {
        const { it, folder } = await withFolder();
        const before = await ended(it);
        expect([digits(before.went), digits(before.open)]).toEqual(['1', '32']);
        expect(before).not.toHaveProperty('folderUnreadable');
        folder.canBeRead = false;
        for (const who of [owner, manager, viewer]) {
          const answer = await ended(it, who);
          expect(answer).toMatchObject({ folderUnreadable: true, went: [] });
          // How many can have gone is not known either.
          expect(answer).not.toHaveProperty('openAtMost');
          expect(answer).not.toHaveProperty('unsureAtMost');
        }
        folder.canBeRead = true;
        expect(await ended(it)).toEqual(before);
      });

      it('says so too when the folder is gone, or what was approved cannot be read', async () => {
        const { it, folder } = await withFolder();
        folder.why = 'lost';
        expect(await ended(it)).toMatchObject({ folderUnreadable: true, went: [] });
        folder.why = 'cut-off';
        folder.canBeRead = false;
        it.sendings.find = () =>
          Promise.reject(new UnreadableSendingError(ZOE, 'sending.began_at'));
        expect(await ended(it)).toMatchObject({ folderUnreadable: true, went: [] });
      });

      it('takes no answer until it can, whichever way somebody gives it', async () => {
        const { it, folder, id } = await withFolder();
        await say(it, 'cannot-tell', [{ ref: ref('2') }], id);
        const before = await last(it);
        folder.canBeRead = false;
        const asked = [
          say(it, 'did-not-go', ONE, id),
          say(it, 'went', ONE, id),
          say(it, 'cannot-tell', ONE, id),
          say(it, 'send-again', [{ ref: ref('2') }], id),
          say(it, 'count-as-sent', [{ ref: ref('2') }], id),
          sayList(it, { didNotGo: ONE }, id),
          sayList(it, { went: ONE }, id),
          sayUnsure(it, { sendAgain: [{ ref: ref('2') }] }, id),
          sayUnsure(it, { countAsSent: [{ ref: ref('2') }] }, id),
        ];
        for (const answer of asked) {
          expect(refusal(await answer)).toEqual(refused('folder-unreadable'));
        }
        // Who may not answer does not learn it.
        for (const [who, status] of [
          [stranger, 404],
          [admin, 404],
          [viewer, 403],
          [manager, 403],
        ] as const) {
          const answer = await sayList(it, LIST, id, who);
          expect([answer.statusCode, answer.body.includes('folder')]).toEqual([status, false]);
        }
        expect(await last(it)).toEqual(before);
        folder.canBeRead = true;
        expect(
          (await sayList(it, { didNotGo: [{ ref: ref('3'), followUp: 'reminder' }] }, id))
            .statusCode,
        ).toBe(200);
      });

      it('takes no answer about one that went for certain, from a page that is older', async () => {
        const { it, id } = await withFolder();
        const before = await last(it);
        expect(refusal(await sayList(it, LIST, id))).toEqual(refused('letters-changed'));
        expect(refusal(await say(it, 'did-not-go', ONE, id))).toEqual(refused('letters-changed'));
        expect(await last(it)).toEqual(before);
      });

      it('still lets somebody try again what the removal tool was not told, or close it', async () => {
        const { it, folder, id } = await withFolder();
        expect((await say(it, 'went', [{ ref: ref('2') }], id)).statusCode).toBe(200);
        await finish(it, await begin(it), 'upstream');
        folder.canBeRead = false;
        expect((await say(it, 'went', [{ ref: ref('2') }], id)).statusCode).toBe(200);
        await finish(it, await begin(it), 'upstream');
        expect((await say(it, 'close-anyway', [{ ref: ref('2') }], id)).statusCode).toBe(200);
      });

      it('has it in the log once until it can be read again, and nothing of a letter', async () => {
        const { it, folder } = await withFolder();
        const entries = () =>
          it.logger.entries.filter(({ message }) => message.includes('which letters went'));
        folder.canBeRead = false;
        await ended(it);
        await ended(it);
        expect(entries()).toMatchObject([{ level: 'warn', fields: { personId: ZOE } }]);
        folder.canBeRead = true;
        await ended(it);
        folder.canBeRead = false;
        await ended(it);
        expect(entries()).toHaveLength(2);
        for (const personal of ['example.org', 'Company', 'req-']) {
          expect(JSON.stringify(entries())).not.toContain(personal);
        }
      });
    });

    it('does not ask about one that went for certain while a job waits, which hides that the work is on hold', async () => {
      const parts: { it?: World } = {};
      const it = await cutOff({
        wentSoFar,
        // As the jobs say it.
        holdOf: async (personId) =>
          (await parts.it?.jobRepository.hasOpenJobs(personId)) === true ? undefined : HELD,
      });
      parts.it = it;
      const { id } = await last(it);
      const queued = it.jobRepository.queued.length;
      const answer = (await sayList(it, { went: [{ ref: ref('2') }] }, id)).json<SendingEnded>();
      // The job that tells the removal tool what somebody said.
      expect(it.jobRepository.queued).toHaveLength(queued + 1);
      expect([digits(answer.went), digits(answer.open)]).toEqual(['1', '3']);
      expect(await ended(it)).toEqual(answer);
    });

    it('leaves the question while nothing is on hold, because then the next work settles it', async () => {
      const it = await cutOff({ wentSoFar, holdOf: () => Promise.resolve(undefined) });
      const answer = await ended(it);
      expect([digits(answer.went), digits(answer.open)]).toEqual(['', '312']);
    });
  });

  it('has every letter in its place, by name', async () => {
    const letters = '123456789'.split('').map((digit) => waits(digit));
    const it = await ready({}, [...letters, waits('a', { byHandOnly: true })]);
    const { id } = await approve(it, 1);
    await over(
      it,
      {
        ...{ 1: 'went', 2: 'not-delivered', 3: 'doubtful', 4: 'refused', 5: 'refused-when-asked' },
        ...{ 6: 'open', 7: 'open', 9: 'set-aside' },
      },
      { stopped: 'server-unreachable', stoppedAt: { ref: ref('6') }, mayHaveGone: 'any' },
    );
    await say(it, 'cannot-tell', [{ ref: ref('7') }], id);
    const answer = await ended(it);
    expect({
      went: digits(answer.went),
      notDelivered: digits(answer.notDelivered),
      doubtful: digits(answer.doubtful),
      refused: digits(answer.refused),
      refusedWhenAsked: digits(answer.refusedWhenAsked),
      setAside: digits(answer.setAside),
      stillWait: digits(answer.stillWait),
      open: answer.open.map(({ ref: its, said }) => [its.slice(-1), said]),
      toTell: digits(answer.toTell),
    }).toEqual({
      ...{ went: '1', notDelivered: '23', doubtful: '3', refused: '4', refusedWhenAsked: '5' },
      ...{ setAside: '9', stillWait: '8', toTell: '' },
      open: [
        ['6', 'nothing'],
        ['7', 'cannot-tell'],
      ],
    });
    expect(answer).toMatchObject({
      ...{ id, at: at(29, 10).toISOString(), mayHaveGone: 'any', canCloseAnyway: false },
      stopped: {
        why: 'server-unreachable',
        problemCode: 'MAILBOX-03',
        letter: { ref: ref('6'), company: 'Company 6' },
      },
    });
  });

  it('names no letter as waiting that somebody has taken out since', async () => {
    const it = await ready();
    await approve(it);
    await over(it, { 1: 'refused-when-asked', 3: 'went' }, { stopped: 'addresses-refused' });
    expect((await ended(it)).refusedWhenAsked).toHaveLength(1);
    await store(it, [BY_HAND]);
    expect(await ended(it)).toMatchObject({ refusedWhenAsked: [], stillWait: [] });
  });

  it('says of how many letters it was, also of those that somebody has taken out since', async () => {
    const it = await ready();
    await approve(it, 1);
    await over(it, { 1: 'refused', 2: 'set-aside', 3: 'went' });
    expect(await ended(it)).toMatchObject({ of: 2, saidToHaveGone: [] });
    // Somebody sent it by hand.
    await store(it, [BY_HAND]);
    const answer = await ended(it);
    expect(answer).toMatchObject({ of: 2, refused: [], stillWait: [] });
    expect(digits(answer.went)).toBe('3');
  });

  it('tells apart what the mail server took and what somebody says went', async () => {
    const it = await ready();
    const { id } = await approve(it);
    const more = { stopped: 'interrupted', mayHaveGone: 'any' } as const;
    await over(it, { 1: 'open', 2: 'open', 3: 'went' }, more);
    const [one, two] = [[{ ref: ref('1') }], [{ ref: ref('2') }]];
    await say(it, 'went', one, id);
    await say(it, 'cannot-tell', two, id);
    await say(it, 'count-as-sent', two, id);
    // Until the removal tool knows it, they are no letters that went.
    expect(await ended(it)).toMatchObject({
      went: [{ ref: ref('3') }],
      saidToHaveGone: [],
      toTell: [
        { ref: ref('1'), said: 'went' },
        { ref: ref('2'), said: 'count-as-sent' },
      ],
    });
    // Each of the two answers has started a job.
    await finish(it, await begin(it), 'upstream');
    await finish(it, await begin(it), 'upstream');
    expect((await say(it, 'close-anyway', one, id)).statusCode).toBe(200);
    const answer = await ended(it);
    expect(digits(answer.went)).toBe('31');
    expect(answer.saidToHaveGone).toEqual([
      { ref: ref('1'), company: 'Company 1', kind: 'first-letter', said: 'close-anyway' },
    ]);
  });

  it.each([
    ['no-consent', undefined],
    ['consent-changed', undefined],
    ['not-chosen', undefined],
    ['answer-said', undefined],
    ['daily-limit', undefined],
    ['time-limit', undefined],
    ['mailbox-changed', undefined],
    ['not-allowed', undefined],
    ['not-set-aside', 'APP-01'],
    ['cut-off', 'APP-01'],
    ['unknown-place', 'JOB-09'],
    ['unknown-law', 'JOB-09'],
    ['wrong-password', 'MAILBOX-02'],
    ['addresses-refused', 'MAILBOX-07'],
  ] satisfies [SendStop, string | undefined][])(
    'says why it stopped: %s, with the code %s',
    async (stopped, problemCode) => {
      const it = await ready();
      await approve(it);
      await over(it, {}, { stopped });
      expect((await ended(it)).stopped).toEqual({ why: stopped, problemCode });
    },
  );

  it('says that whoever approved may not send any more when the job did not start for that', async () => {
    const it = await ready();
    await approve(it);
    await finish(it, await begin(it), 'not-allowed');
    expect(await ended(it)).toMatchObject({
      stopped: { why: 'not-allowed' },
      went: [],
      open: [],
      mayHaveGone: 'none',
    });
    // The letters wait as before, and go when somebody sends them as always.
    expect((await send(it, approval(await page(it)))).statusCode).toBe(200);
  });

  it('is the question for each letter when the app was cut off', async () => {
    const it = await ready();
    const { id } = await approve(it);
    // The job is lost before it has begun with a letter: nothing went.
    await finish(it, await begin(it), 'cut-off');
    expect(await ended(it)).toMatchObject({
      ...{ id, at: at(29, 10).toISOString(), mayHaveGone: 'none', open: [] },
      stopped: { why: 'cut-off', problemCode: 'APP-01' },
    });
    // The next approval closes it.
    expect((await send(it, approval(await page(it)))).json()).toMatchObject({ state: 'waiting' });
  });

  it('has with each open letter what helps to find it in a mailbox, for everybody who sees it', async () => {
    const it = await ready();
    await approve(it);
    const { id } = await cutOffWhileSending(it, 3);
    await say(it, 'cannot-tell', [{ ref: ref('1') }], id);
    const found = (digit: string) => ({
      to: `privacy@company-${digit}.example.org`,
      subject: `Privacy request ${digit}`,
    });
    const first = { kind: 'first-letter' } as const;
    for (const who of [owner, manager, viewer]) {
      // As the removal tool sends them.
      expect((await ended(it, who)).open).toEqual([
        {
          ...{ ref: ref('3'), followUp: 'reminder', company: 'Company 3', kind: 'reminder' },
          ...{ said: 'nothing', ...found('3') },
        },
        { ref: ref('1'), company: 'Company 1', ...first, said: 'cannot-tell', ...found('1') },
        { ref: ref('2'), company: 'Company 2', ...first, said: 'nothing', ...found('2') },
      ]);
    }
  });

  describe('how many of the open ones can have gone at most', () => {
    const LIMIT = 4;
    const many = '123456789'.split('').map((digit) => waits(digit));
    /** The day has room for four, and the app is stopped after the job has begun to send. */
    const begun = async (parts: Parameters<typeof ready>[0] = {}, waiting = many) => {
      const it = await ready(parts, waiting);
      const { id, letters } = await approve(it);
      const followUps = letters.filter(({ followUp }) => followUp !== undefined).length;
      const firstLetters = Math.min(LIMIT, letters.length - followUps);
      await cutOffWhileSending(it, followUps + firstLetters);
      return { it, id };
    };
    const HELD = { why: 'cut-off', since: undefined, adminsWereTold: true } as const;
    const noted =
      (digits: string): WentSoFar =>
      (_, letters) =>
        Promise.resolve(letters.filter((each) => digits.includes(each.ref.slice(-1))));

    it('is what the day had room for, without those that the removal tool has noted', async () => {
      const { it } = await begun();
      expect(await ended(it)).toMatchObject({ openAtMost: 4, beganAt: at(29, 9).toISOString() });
      const held = { holdOf: () => Promise.resolve(HELD) };
      const known = await begun({ ...held, wentSoFar: noted('123') });
      const answer = await ended(known.it);
      expect([digits(answer.went), answer.open.length, answer.openAtMost]).toEqual(['123', 6, 1]);
      // All that could go have gone, as far as anybody has noted.
      const all = await begun({ ...held, wentSoFar: noted('1234') });
      expect((await ended(all.it)).openAtMost).toBe(0);
      // Nobody could ask the removal tool, so nobody knows which of them are the open ones.
      const broken = await begun({
        ...held,
        wentSoFar: () => Promise.reject(new Error('made up')),
      });
      expect(await ended(broken.it)).not.toHaveProperty('openAtMost');
    });

    it('does not get smaller by what somebody says', async () => {
      const { it, id } = await begun();
      await say(it, 'went', [{ ref: ref('1') }], id);
      await say(it, 'did-not-go', [{ ref: ref('2') }], id);
      await say(it, 'cannot-tell', [{ ref: ref('3') }], id);
      expect((await ended(it)).openAtMost).toBe(4);
    });

    it('counts an answer and a reminder beside the limit, and is never more than there are', async () => {
      const { it } = await begun({}, [
        REMINDER,
        ...many.filter((each) => each.ref !== REMINDER.ref),
      ]);
      expect((await ended(it)).openAtMost).toBe(5);
      const few = await begun({}, [REMINDER, waits('1')]);
      expect((await ended(few.it)).openAtMost).toBe(2);
    });

    it('is one when the removal tool has told of all others', async () => {
      const { it, id } = await begun();
      const outcomes = many
        .slice(1, 4)
        .map(({ ref: its }) => ({ ref: its, state: 'open' as const }));
      const end = { at: at(29, 10), mayHaveGone: 'one', tries: 2, isOneMore: false } as const;
      await it.sendings.end(ZOE, id, { ...end, outcomes }, []);
      expect((await ended(it)).openAtMost).toBe(1);
    });

    it('is left out when nobody can tell, and when nothing is open', async () => {
      const { it } = await begun();
      it.sendings.find = () => Promise.reject(new UnreadableSendingError(ZOE, 'sending.tries'));
      const answer = await ended(it);
      expect(answer.open).toHaveLength(9);
      expect(answer).not.toHaveProperty('openAtMost');
      expect(answer).not.toHaveProperty('beganAt');
      // More are noted than could go, so it is not the folder that these numbers are about.
      const other = await begun({
        holdOf: () => Promise.resolve(HELD),
        wentSoFar: noted('12345'),
      });
      expect(await ended(other.it)).not.toHaveProperty('openAtMost');
      const done = await begun();
      await sayList(done.it, { didNotGo: many.map(({ ref: its }) => ({ ref: its })) }, done.id);
      expect(await ended(done.it)).not.toHaveProperty('openAtMost');
    });
  });

  describe('how many of those of which somebody cannot tell can have gone at most', () => {
    const many = '123456789'.split('').map((digit) => waits(digit));
    const names = (digits: string) => digits.split('').map((digit) => ({ ref: ref(digit) }));
    const begun = async (firstLetters: number, parts: Parameters<typeof ready>[0] = {}) => {
      const it = await ready(parts, many);
      const { id } = await approve(it);
      await cutOffWhileSending(it, firstLetters);
      return { it, id };
    };

    it('is beside the number for the open ones, and does not get smaller by what somebody says', async () => {
      const { it, id } = await begun(4);
      expect(await ended(it)).not.toHaveProperty('unsureAtMost');
      await sayList(it, { went: names('1'), cannotTell: names('23') }, id);
      expect(await ended(it)).toMatchObject({ openAtMost: 4, unsureAtMost: 2 });
      await sayList(it, { didNotGo: names('4'), cannotTell: names('56789') }, id);
      const answer = await ended(it);
      expect([digits(answer.open), answer.unsureAtMost]).toEqual(['2356789', 4]);
      expect(answer).not.toHaveProperty('openAtMost');
    });

    it('is without those that the removal tool has noted, and nothing when nobody can tell', async () => {
      const HELD = { why: 'cut-off', since: undefined, adminsWereTold: true } as const;
      const noted = { now: '' };
      const { it, id } = await begun(4, {
        holdOf: () => Promise.resolve(HELD),
        wentSoFar: (_, letters) =>
          Promise.resolve(letters.filter((each) => noted.now.includes(each.ref.slice(-1)))),
      });
      await sayList(it, { cannotTell: names('123456789') }, id);
      noted.now = '123';
      expect(await ended(it)).toMatchObject({ unsureAtMost: 1, open: { length: 6 } });
      // More than could go, so these numbers are about something else.
      noted.now = '12345';
      expect(await ended(it)).not.toHaveProperty('unsureAtMost');
      it.sendings.find = () => Promise.reject(new UnreadableSendingError(ZOE, 'sending.tries'));
      expect(await ended(it)).not.toHaveProperty('unsureAtMost');
    });
  });

  it('can still be answered when it is damaged', async () => {
    const it = await ready();
    const { id, letters } = await approve(it);
    await over(it, { 1: 'went', 2: 'went', 3: 'went' });
    it.sendings.damage(id);
    const [first] = letters;
    const answer = await ended(it);
    expect(answer).toMatchObject({ id, stopped: { why: 'damaged', problemCode: 'APP-01' } });
    expect(answer.open).toMatchObject([{ ref: first?.ref, said: 'nothing' }]);
    const name = { ref: first?.ref, followUp: first?.followUp };
    expect((await say(it, 'did-not-go', [name], id)).statusCode).toBe(200);
    expect((await ended(it)).open).toEqual([]);
  });
});

describe('[review-approve] the answer to an open question', () => {
  async function asked(): Promise<{ it: World; id: string }> {
    const it = await ready();
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open' }, { stopped: 'interrupted', mayHaveGone: 'any' });
    return { it, id };
  }
  const one = [{ ref: ref('1') }];

  it('is taken letter by letter, and the tool is told what went', async () => {
    const { it, id } = await asked();
    const answer = (await say(it, 'did-not-go', one, id)).json<SendingEnded>();
    expect([digits(answer.open), digits(answer.stillWait)]).toEqual(['2', '31']);
    const told = (await say(it, 'went', [{ ref: ref('2') }], id)).json<SendingEnded>();
    expect([digits(told.open), digits(told.toTell)]).toEqual(['', '2']);
    expect(it.jobRepository.queued.at(-1)).toMatchObject({
      kind: 'act',
      arguments: { action: 'mark-sent' },
    });
  });

  it('has more choices only after "I cannot tell"', async () => {
    const { it, id } = await asked();
    for (const said of ['send-again', 'count-as-sent', 'close-anyway']) {
      expect(refusal(await say(it, said, one, id)), said).toEqual(refused('letters-changed'));
    }
    await say(it, 'cannot-tell', one, id);
    expect((await say(it, 'send-again', one, id)).statusCode).toBe(200);
    expect(digits((await ended(it)).open)).toBe('2');
  });

  it('is taken for a whole list in one step, with what somebody cannot tell', async () => {
    const it = await ready();
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open', 3: 'open' }, { stopped: 'cut-off', mayHaveGone: 'any' });
    const queued = it.jobRepository.queued.length;
    const list = {
      went: [{ ref: ref('1') }],
      didNotGo: [{ ref: ref('2') }],
      cannotTell: [{ ref: ref('3'), followUp: 'reminder' }],
    };
    const response = await sayList(it, list, id);
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json<SendingEnded>();
    expect([digits(answer.toTell), digits(answer.stillWait)]).toEqual(['1', '2']);
    expect(answer.open).toMatchObject([{ ref: ref('3'), said: 'cannot-tell' }]);
    expect(answer).not.toHaveProperty('openAtMost');
    expect(it.jobRepository.queued.slice(queued)).toMatchObject([
      { kind: 'act', arguments: { action: 'mark-sent' } },
    ]);
    // Nothing goes before the one that is left has an answer too.
    expect(refusal(await send(it, approval(await page(it))))).toEqual(refused('open-question'));
    const { entries } = await it.audit.list(ZOE);
    const said = entries.flatMap(({ action, details }) =>
      action === 'letters-in-doubt-answered' ? [details] : [],
    );
    expect(said).toHaveLength(3);
    for (const word of ['went', 'did-not-go', 'cannot-tell']) {
      expect(said).toContainEqual({ said: word, letters: 1 });
    }
  });

  it('is refused as a whole when one letter of the list has an answer already', async () => {
    const { it, id } = await asked();
    const [two, both] = [[{ ref: ref('2') }], [...one, { ref: ref('2') }]];
    await say(it, 'went', one, id);
    const before = await last(it);
    for (const list of [{ didNotGo: both }, { went: both }, { went: one, didNotGo: two }, {}]) {
      expect(refusal(await sayList(it, list, id))).toEqual(refused('letters-changed'));
    }
    expect(await last(it)).toEqual(before);
    expect((await sayList(it, { didNotGo: two }, id)).statusCode).toBe(200);
    // The answer got lost, and somebody presses again. Or it comes from another window.
    expect(refusal(await sayList(it, { didNotGo: two }, id))).toEqual(refused('letters-changed'));
    expect(refusal(await sayList(it, { went: two }, id))).toEqual(refused('letters-changed'));
  });

  it('leaves those open that the page did not show, because they have gone as far as is noted', async () => {
    const it = await ready({
      holdOf: () => Promise.resolve({ why: 'cut-off', since: undefined, adminsWereTold: true }),
      wentSoFar: (_, letters) => Promise.resolve(letters.filter((each) => each.ref === ref('1'))),
    });
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open' }, { stopped: 'cut-off', mayHaveGone: 'any' });
    const shown = (await ended(it)).open.map(({ ref: its }) => ({ ref: its }));
    expect(shown).toEqual([{ ref: ref('2') }]);
    expect((await sayList(it, { didNotGo: shown }, id)).statusCode).toBe(200);
    const states = (await last(it)).letters.map(({ ref: its, state }) => [its.slice(-1), state]);
    expect(states).toContainEqual(['1', 'open']);
    expect(states).toContainEqual(['2', 'waits']);
  });

  it('takes one list of two that come at the same moment', async () => {
    const { it, id } = await asked();
    const both = [...one, { ref: ref('2') }];
    const answers = await Promise.all([
      sayList(it, { went: both }, id),
      sayList(it, { didNotGo: both }, id),
      it.ask(manager, 'POST', url('/open/list'), { ...EMPTY, sendId: id, didNotGo: both }),
      it.ask(admin, 'POST', url('/open/list'), { ...EMPTY, sendId: id, didNotGo: both }),
    ]);
    expect(answers.map(({ statusCode }) => statusCode).sort()).toEqual([200, 403, 404, 409]);
    const states = new Set(
      (await last(it)).letters
        .filter(({ ref: its }) => both.some((each) => each.ref === its))
        .map(({ state }) => state),
    );
    expect(states.size).toBe(1);
  });

  it('is refused for another send, a letter that is in no doubt, and while it is on', async () => {
    const { it, id } = await asked();
    for (const [letters, sendId] of [
      [one, 'made-up'],
      [one, '\u0000'],
      [[{ ref: ref('3'), followUp: 'reminder' }], id],
      [[{ ref: 'req-0000000f' }], id],
      [[], id],
    ] as const) {
      const answer = await say(it, 'did-not-go', letters, sendId);
      expect(refusal(answer)).toEqual(refused('letters-changed'));
      const list = await sayList(it, { didNotGo: letters }, sendId);
      expect(refusal(list)).toEqual(refused('letters-changed'));
    }
    const other = await ready();
    const { id: on } = await approve(other);
    expect(refusal(await say(other, 'went', one, on))).toEqual(refused('letters-on-their-way'));
    const list = await sayList(other, { went: one }, on);
    expect(refusal(list)).toEqual(refused('letters-on-their-way'));
  });
});

describe('[review-approve] the answer to what counts when somebody cannot tell', () => {
  const REMINDED = { ref: ref('3'), followUp: 'reminder' } as const;
  const ALL = [{ ref: ref('1') }, { ref: ref('2') }, REMINDED] as const;
  const [one, two] = ALL;
  /** Somebody has said of all three that they cannot tell. */
  async function unsure(
    parts: Parameters<typeof ready>[0] = {},
  ): Promise<{ it: World; id: string }> {
    const it = await ready(parts);
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open', 3: 'open' }, { stopped: 'cut-off', mayHaveGone: 'any' });
    const answer = await sayList(it, { cannotTell: ALL }, id);
    expect(answer.statusCode, answer.body).toBe(200);
    return { it, id };
  }
  const saidNow = async (it: World) =>
    (await it.audit.list(ZOE)).entries
      .flatMap(({ action, details }) => (action === 'letters-in-doubt-answered' ? [details] : []))
      .filter(({ said }) => said !== 'cannot-tell');

  it('is taken for all of them in one step, and "counts as sent" is not "went"', async () => {
    const { it, id } = await unsure();
    const queued = it.jobRepository.queued.length;
    const response = await sayUnsure(it, { sendAgain: [two], countAsSent: [one, REMINDED] }, id);
    expect(response.statusCode, response.body).toBe(200);
    const answer = response.json<SendingEnded>();
    expect([digits(answer.open), digits(answer.stillWait), digits(answer.went)]).toEqual([
      '',
      '2',
      '',
    ]);
    expect(answer.toTell.map(({ ref: its, said }) => [its.slice(-1), said])).toEqual([
      ['3', 'count-as-sent'],
      ['1', 'count-as-sent'],
    ]);
    // One job tells the removal tool of both.
    expect(it.jobRepository.queued.slice(queued)).toMatchObject([
      { kind: 'act', arguments: { action: 'mark-sent' } },
    ]);
    const said = await saidNow(it);
    expect(said).toHaveLength(2);
    expect(said).toContainEqual({ said: 'send-again', letters: 1 });
    expect(said).toContainEqual({ said: 'count-as-sent', letters: 2 });
    // It could not be told, and somebody closes the question. That is no "went" either.
    await finish(it, await begin(it), 'upstream');
    await say(it, 'close-anyway', [one], id);
    expect((await ended(it)).saidToHaveGone).toMatchObject([
      { ref: one.ref, said: 'close-anyway' },
    ]);
  });

  it('sends nothing itself: those that go again wait for another approval', async () => {
    const { it, id } = await unsure();
    expect(refusal(await send(it, approval(await page(it))))).toEqual(refused('open-question'));
    const before = sends(it);
    expect((await sayUnsure(it, { sendAgain: ALL }, id)).statusCode).toBe(200);
    expect(sends(it)).toBe(before);
    const answer = await ended(it);
    expect([digits(answer.stillWait), digits(answer.toTell)]).toEqual(['312', '']);
    expect((await send(it, approval(await page(it)))).json()).toMatchObject({ state: 'waiting' });
    expect(sends(it)).toBe(before + 1);
  });

  it('is refused as a whole when anything has changed, and a repeated press changes nothing', async () => {
    const { it, id } = await unsure();
    await say(it, 'did-not-go', [one], id);
    const before = await last(it);
    for (const list of [
      { sendAgain: ALL },
      { countAsSent: ALL },
      { sendAgain: [one], countAsSent: [two, REMINDED] },
      { sendAgain: [two], countAsSent: [two, REMINDED] },
      { sendAgain: [two, two] },
      { sendAgain: [two], countAsSent: [{ ref: ref('3') }] },
      {},
    ]) {
      expect(refusal(await sayUnsure(it, list, id))).toEqual(refused('letters-changed'));
    }
    expect(await last(it)).toEqual(before);
    expect(await saidNow(it)).toHaveLength(1);

    const list = { sendAgain: [two], countAsSent: [REMINDED] };
    expect((await sayUnsure(it, list, id)).statusCode).toBe(200);
    const after = await last(it);
    const queued = it.jobRepository.queued.length;
    // The answer got lost, and somebody presses again. Or it comes from another window.
    expect(refusal(await sayUnsure(it, list, id))).toEqual(refused('letters-changed'));
    expect(refusal(await sayUnsure(it, { sendAgain: [REMINDED] }, id))).toEqual(
      refused('letters-changed'),
    );
    expect(await last(it)).toEqual(after);
    expect(it.jobRepository.queued).toHaveLength(queued);
    expect(await saidNow(it)).toHaveLength(3);
  });

  it('is not taken for one of which nobody has said that they cannot tell', async () => {
    const it = await ready();
    const { id } = await approve(it);
    await over(it, { 1: 'open', 2: 'open' }, { stopped: 'cut-off', mayHaveGone: 'any' });
    await say(it, 'cannot-tell', [one], id);
    const before = await last(it);
    for (const list of [{ sendAgain: [one, two] }, { sendAgain: [one], countAsSent: [two] }]) {
      expect(refusal(await sayUnsure(it, list, id))).toEqual(refused('letters-changed'));
    }
    // Nor the first question for one of which somebody has said so.
    expect(refusal(await sayList(it, { didNotGo: [one, two] }, id))).toEqual(
      refused('letters-changed'),
    );
    expect(await last(it)).toEqual(before);
  });

  it('takes one of several that come at the same moment, and only from the owner', async () => {
    const { it, id } = await unsure();
    const answers = await Promise.all([
      sayUnsure(it, { countAsSent: ALL }, id, manager),
      sayUnsure(it, { countAsSent: ALL }, id, viewer),
      sayUnsure(it, { countAsSent: ALL }, id, admin),
      sayUnsure(it, { countAsSent: ALL }, id, stranger),
      sayUnsure(it, { sendAgain: ALL }, id),
      sayUnsure(it, { countAsSent: ALL }, id),
      say(it, 'count-as-sent', [one], id),
    ]);
    const statuses = answers.map(({ statusCode }) => statusCode);
    expect(statuses.slice(0, 4)).toEqual([403, 403, 404, 404]);
    expect(statuses.slice(4).sort()).toEqual([200, 409, 409]);
    const states = new Set(
      (await last(it)).letters.filter(({ part }) => part === 'send').map(({ state }) => state),
    );
    expect([...states]).toEqual([statuses[4] === 200 ? 'waits' : 'to-mark']);
    expect(await saidNow(it)).toHaveLength(1);
  });

  it('is refused for another send, and while letters are on their way', async () => {
    const { it, id } = await unsure();
    for (const sendId of ['made-up', '\u0000', `${id}0`]) {
      expect(refusal(await sayUnsure(it, { sendAgain: ALL }, sendId))).toEqual(
        refused('letters-changed'),
      );
    }
    await sayUnsure(it, { sendAgain: ALL }, id);
    const { id: on } = await approve(it);
    for (const sendId of [id, on]) {
      const reason = sendId === on ? 'letters-on-their-way' : 'letters-changed';
      expect(refusal(await sayUnsure(it, { sendAgain: ALL }, sendId))).toEqual(refused(reason));
    }
  });
});

describe('[review-approve] [manual-send] setting aside, and "I sent this myself"', () => {
  const setAside = (it: World, letters: readonly object[], who = owner) =>
    it.ask(who, 'POST', url('/set-aside'), { letters });
  const mark = (it: World, letter: object) => it.ask(owner, 'POST', url('/sent'), letter);

  it('starts one job, with the letters as they were shown', async () => {
    const it = await ready();
    const { letters } = await page(it);
    const [reminder, first, , byHand] = letters.map(named);
    if (reminder === undefined || first === undefined || byHand === undefined) throw new Error();
    const answers = await Promise.all([
      setAside(it, [first, reminder]),
      setAside(it, [first, reminder]),
      setAside(it, [reminder, first]),
    ]);
    const run = answers[0].json<RunAnswer>();
    expect(run).toMatchObject({ kind: 'act', state: 'queued' });
    for (const answer of answers) expect(answer.json()).toEqual(run);
    expect((await mark(it, byHand)).json()).not.toEqual(run);
    expect(it.jobRepository.queued.map(({ arguments: about }) => about)).toEqual([
      {
        action: 'set-aside',
        letters: ['req-00000001', 'req-00000003:reminder'],
        shown: [first.fingerprint, reminder.fingerprint],
      },
      { action: 'mark-sent', letters: ['req-00000004'], shown: [byHand.fingerprint] },
    ]);
  });

  it('is refused for anything that does not wait exactly like that', async () => {
    const it = await ready();
    const [letter] = (await page(it)).letters.map(named);
    if (letter === undefined) throw new Error('No letter');
    for (const wrong of [
      [{ ...letter, fingerprint: 'other' }],
      [{ ...letter, ref: 'Zoe Example' }],
      [{ ref: letter.ref, fingerprint: letter.fingerprint }],
      [{ ...letter, followUp: '\u0000' }],
      [letter, letter],
      [],
    ]) {
      expect(refusal(await setAside(it, wrong))).toEqual(refused('letters-changed'));
      const [one] = wrong;
      if (one !== undefined && wrong.length === 1) {
        expect(refusal(await mark(it, one))).toEqual(refused('letters-changed'));
      }
    }
    expect(it.jobRepository.queued).toEqual([]);
  });

  it('is refused for a letter that goes again, because the tool would send it all the same', async () => {
    const it = await ready();
    await store(it, LETTERS, { changed: [request('2', { sentAt: at(4) })] });
    const shown = await page(it);
    const [, first, again] = shown.letters.map(named);
    if (first === undefined || again === undefined) throw new Error('No letters');
    expect(refusal(await setAside(it, [first, again]))).toEqual(refused('letters-changed'));
    // Nor with a send, which would stop halfway.
    const { letters } = approval(shown);
    const without = letters.filter(({ fingerprint }) => fingerprint !== again.fingerprint);
    const sent = await send(it, { ...approval(shown), letters: without, setAside: [again] });
    expect(refusal(sent)).toEqual(refused('letters-changed'));
    expect(it.jobRepository.queued).toEqual([]);
    expect((await mark(it, again)).statusCode).toBe(200);
  });

  it('waits until a send is over, and until nothing is open', async () => {
    const it = await ready();
    const [letter] = (await page(it)).letters.map(named);
    if (letter === undefined) throw new Error('No letter');
    const { id } = await approve(it);
    const both = async () => [
      refusal(await setAside(it, [letter])).reason,
      refusal(await mark(it, letter)).reason,
      refusal(await it.ask(owner, 'POST', url('/not-chosen'))).reason,
    ];
    expect(await both()).toEqual(Array(3).fill('letters-on-their-way'));
    await over(it, { 1: 'open' }, { stopped: 'interrupted', mayHaveGone: 'one' });
    expect(await both()).toEqual(Array(3).fill('open-question'));
    await say(it, 'went', [{ ref: ref('1') }], id);
    expect((await both()).slice(0, 2)).toEqual(Array(2).fill('still-telling'));
  });

  /** The letter to company 1, as it is on the page now. */
  const first = async (it: World) => {
    const found = (await page(it)).letters.find((letter) => letter.ref === ref('1'));
    if (found === undefined) throw new Error('No letter');
    return named(found);
  };
  const problems = async (it: World, who = owner) =>
    (await page(it, who)).letters.map(({ didNotWork }) => didNotWork);

  it.each(['set-aside', 'sent'])('keeps "Send" off until it is done: %s', async (path) => {
    const it = await ready();
    const before = approval(await page(it));
    const letter = await first(it);
    const [who, body] =
      path === 'sent' ? [manager, letter] : [owner, { letters: [letter] as object[] }];
    expect((await it.ask(who, 'POST', url(`/${path}`), body)).statusCode).toBe(200);
    const off = async () => {
      expect((await page(it)).whyNotSend).toBe('still-telling');
      expect(refusal(await send(it, before))).toEqual(refused('still-telling'));
      expect(refusal(await send(it, approval(await page(it))))).toEqual(refused('still-telling'));
    };
    await off();
    const job = await begin(it);
    await off();
    await store(it, [waits('2')]);
    await finish(it, job);
    expect((await page(it)).whyNotSend).toBeUndefined();
    expect(await problems(it)).toEqual([undefined]);
    expect((await send(it, approval(await page(it)))).statusCode).toBe(200);
  });

  it.each(['cut-off', 'took-too-long', 'app-stopped', 'not-allowed', 'letters-changed'] as const)(
    'sends what somebody said they sent only after a yes, when the job ended with %s',
    async (failure) => {
      const it = await ready();
      const before = await page(it);
      expect((await it.ask(manager, 'POST', url('/sent'), await first(it))).statusCode).toBe(200);
      const meanwhile = await page(it);
      await finish(it, await begin(it), failure);
      const all = (shown: typeof before, mayArriveTwice: boolean) => {
        const body = approval(shown);
        return { ...body, letters: body.letters.map((each) => ({ ...each, mayArriveTwice })) };
      };
      // Whoever looked before that has not seen that it did not work, whatever their page says.
      for (const old of [before, meanwhile]) {
        for (const yes of [true, false]) {
          expect(refusal(await send(it, all(old, yes)))).toEqual(refused('letters-changed'));
        }
      }
      for (const who of [owner, manager, viewer]) {
        expect(await problems(it, who)).toEqual([undefined, 'mark-sent', undefined, undefined]);
      }
      const now = await page(it);
      expect(now.whyNotSend).toBeUndefined();
      expect(refusal(await send(it, approval(now)))).toEqual({
        ...{ status: 409, reason: 'may-arrive-twice' },
        details: { letters: [{ ref: ref('1'), company: 'Company 1', kind: 'first-letter' }] },
      });
      expect(sends(it)).toBe(0);
      expect((await send(it, all(now, true))).statusCode).toBe(200);
      expect(sends(it)).toBe(1);
      expect((await last(it)).listVersion).toBe((await it.requests.load(ZOE))?.lettersVersion);
    },
  );

  it('says that a letter still waits because setting it aside did not work', async () => {
    const it = await ready();
    const before = await page(it);
    await setAside(it, [await first(it)]);
    const meanwhile = await page(it);
    await finish(it, await begin(it), 'cut-off');
    for (const old of [before, meanwhile]) {
      expect(refusal(await send(it, approval(old)))).toEqual(refused('letters-changed'));
    }
    expect(await problems(it)).toEqual([undefined, 'set-aside', undefined, undefined]);
    // On the page of the request as well.
    const request = await it.ask(viewer, 'GET', `/api/people/${ZOE}/requests/${ref('1')}`);
    expect(request.json()).toMatchObject({ waiting: [{ didNotWork: 'set-aside' }] });
    // A second try that works leaves nothing open.
    await setAside(it, [await first(it)]);
    await finish(it, await begin(it));
    expect(await problems(it)).toEqual([undefined, undefined, undefined, undefined]);
    expect((await send(it, approval(await page(it)))).statusCode).toBe(200);
  });

  it('says "I sent this myself" first when both did not work', async () => {
    const it = await ready();
    for (const press of [
      async () => mark(it, await first(it)),
      async () => setAside(it, [await first(it)]),
    ]) {
      expect((await press()).statusCode).toBe(200);
      await finish(it, await begin(it), 'upstream');
    }
    expect((await problems(it))[1]).toBe('mark-sent');
    expect(refusal(await send(it, approval(await page(it)))).reason).toBe('may-arrive-twice');
  });

  it('starts nothing when somebody pressed "Send" at the same moment', async () => {
    const it = await ready();
    const letter = await first(it);
    await approve(it);
    for (const press of [() => mark(it, letter), () => setAside(it, [letter])]) {
      // It looked before the approval was saved.
      vi.spyOn(it.sendings, 'findLast').mockResolvedValueOnce(undefined);
      expect(refusal(await press())).toEqual(refused('letters-on-their-way'));
    }
    expect(it.jobRepository.queued.map(({ kind }) => kind)).toEqual(['send_approved']);
  });

  it('says in the list of runs which letters stayed, and that letters wait for an OK', async () => {
    const it = await ready();
    const { letters } = await page(it);
    const runs = async () =>
      (await it.ask(viewer, 'GET', `/api/people/${ZOE}/runs`)).json<{ runs: RunAnswer[] }>().runs;
    await setAside(it, letters.slice(0, 2).map(named));
    await finish(it, await begin(it), 'letters-changed');
    // One of the two is gone, the other says something else now.
    await store(it, [waits('1', { text: 'Other words.' }), waits('2')]);
    expect((await runs())[0]?.needs).toEqual({
      reason: 'letters-stayed',
      letters: [{ ref: ref('1'), company: 'Company 1', kind: 'first-letter' }],
    });
    await approve(it);
    await over(it, {}, { stopped: 'no-consent', failure: 'nothing-sent' });
    expect((await runs())[0]).toMatchObject({
      kind: 'send_approved',
      needs: { reason: 'your-ok' },
    });
    // Once it went, there is nothing left to say yes to.
    await approve(it);
    expect((await runs()).map(({ needs }) => needs?.reason)).toEqual([
      undefined,
      undefined,
      'letters-stayed',
    ]);
  });
});

describe('[review-approve] setting every letter aside', () => {
  it('is done without a send', async () => {
    const it = await ready();
    const all = (await page(it)).letters.filter(({ byHandOnly }) => !byHandOnly).map(named);
    const answer = await it.ask(owner, 'POST', url('/set-aside'), { letters: all });
    expect(answer.json()).toMatchObject({ kind: 'act', state: 'queued' });
    expect(sends(it)).toBe(0);
  });
});

describe('[abuse-limits] how often somebody can press', () => {
  it('lets no more sends begin than that, and says how long to wait', async () => {
    const it = await ready();
    for (let count = 0; count < SENDS.atOnce; count += 1) {
      await approve(it);
      await over(it, {}, { stopped: 'server-unreachable' });
    }
    const answer = await send(it, approval(await page(it)));
    expect(refusal(answer)).toEqual({ status: 429, reason: 'wait', details: { seconds: 300 } });
    expect(answer.headers['retry-after']).toBe('300');
    expect(sends(it)).toBe(SENDS.atOnce);
    // Nobody else learns that somebody has pressed a lot.
    expect((await send(it, approval(await page(it)), stranger)).statusCode).toBe(404);
    expect((await send(it, approval(await page(it)), manager)).statusCode).toBe(403);
    await it.timers.advance(300_000);
    await approve(it);
  });

  it('counts presses at the same moment as one, also when another process was faster', async () => {
    const it = await ready();
    const body = approval(await page(it));
    const answers = await Promise.all(
      Array.from({ length: SENDS.atOnce + 2 }, () => send(it, body)),
    );
    expect(answers.map(({ statusCode }) => statusCode)).toEqual(answers.map(() => 200));
    expect(sends(it)).toBe(1);
    for (let count = 0; count < SENDS.atOnce; count += 1) {
      vi.spyOn(it.sendings, 'findLast').mockResolvedValueOnce(undefined);
      expect((await send(it, body)).statusCode).toBe(200);
    }
    for (let count = 1; count < SENDS.atOnce; count += 1) {
      await over(it, {}, { stopped: 'server-unreachable' });
      await approve(it);
    }
    await over(it, {}, { stopped: 'server-unreachable' });
    expect(refusal(await send(it, approval(await page(it)))).reason).toBe('wait');
  });

  it('counts no press that was refused, and answers a second press all the same', async () => {
    const it = await ready();
    const wrong = { ...approval(await page(it)), basedOn: 7 };
    for (let count = 0; count < SENDS.atOnce + 2; count += 1) {
      expect(refusal(await send(it, wrong)).reason).toBe('letters-changed');
    }
    const body = approval(await page(it));
    for (let count = 0; count < SENDS.atOnce + 2; count += 1) {
      expect((await send(it, body)).statusCode).toBe(200);
    }
    expect(sends(it)).toBe(1);
  });

  it('lets somebody answer for each letter of a day, and not without end', async () => {
    const it = await ready();
    const { id } = await approve(it);
    await over(it, { 1: 'open' }, { stopped: 'interrupted', mayHaveGone: 'one' });
    const again = () => say(it, 'cannot-tell', [{ ref: ref('1') }], id);
    for (let count = 0; count < ANSWERS_ABOUT_LETTERS.atOnce; count += 1) {
      expect((await again()).statusCode).toBe(200);
    }
    expect(refusal(await again()).reason).toBe('wait');
    expect(ANSWERS_ABOUT_LETTERS.atOnce).toBeGreaterThan(100);
  });
});

describe('[isolation-rule-6] the text of letters', () => {
  it('is in no refusal and in no log', async () => {
    const it = await ready();
    const body = approval(await page(it));
    const answers = [
      await send(it, { ...body, listVersion: WORDS }),
      await send(it, { ...body, letters: [{ ref: WORDS, fingerprint: WORDS }] }),
      await send(it, { ...body, [WORDS]: WORDS }),
      await it.ask(owner, 'POST', url('/set-aside'), {
        letters: [{ ref: WORDS, fingerprint: 'x' }],
      }),
      await say(it, 'went', [{ ref: WORDS }], WORDS),
      await sayList(it, { went: [{ ref: WORDS }] }, WORDS),
    ];
    it.requests.damage(ZOE, 'waiting', ref('1'));
    await page(it);
    await it.ask(owner, 'GET', url('/sent'));
    for (const answer of answers) {
      expect(answer.statusCode).toBeGreaterThanOrEqual(400);
      expect(answer.body).not.toContain(WORDS);
    }
    for (const word of [WORDS, 'Company 1', 'example.org', 'Privacy request']) {
      expect(it.logger.contains(word), word).toBe(false);
    }
  });
});

describe('[sent-log] everything that went', () => {
  const sent = async (it: World, query = '', who = viewer): Promise<SentLetters> => {
    const response = await it.ask(who, 'GET', url(`/sent${query}`));
    expect(response.statusCode, response.body).toBe(200);
    return response.json<SentLetters>();
  };

  it('is the newest first, with recipient, time, subject and full text, and a form is a form', async () => {
    const it = await ready();
    const { byHandOnly: _, ...first } = waits('1');
    const { byHandOnly: __, to: ___, ...byHand } = waits('2');
    const { byHandOnly: ____, ...lost } = waits('9');
    await store(it, [], {
      changed: [
        request('1', { state: 'sent' }),
        request('2', { state: 'sent', sentAt: at(5) }),
        request('5', {
          state: 'form_sent',
          via: 'form',
          sentAt: at(4),
          formText: 'The text for the form.',
          log: ['2026-12-04  Form submitted. They have until 2027-01-03.'],
        }),
      ],
      // Of the last one, the request is not there any more.
      sent: [{ ...first, sentAt: at(6) }, byHand, { ...lost, sentAt: at(3) }],
    });
    const all = await sent(it);
    expect(all).toMatchObject({ total: 4, damaged: 0 });
    expect(all.sent).toEqual([
      {
        ...{ ref: ref('1'), company: 'Company 1', at: at(6).toISOString(), kind: 'first-letter' },
        ...{ how: 'mail', to: first.to, subject: first.subject, text: first.text },
      },
      {
        ...{ ref: ref('2'), company: 'Company 2', at: at(5).toISOString(), kind: 'first-letter' },
        ...{ how: 'not-by-the-app', subject: byHand.subject, text: byHand.text },
      },
      {
        ...{ ref: ref('5'), company: 'Company 5', at: at(4).toISOString() },
        ...{ how: 'form', text: 'The text for the form.' },
      },
      {
        ...{ ref: ref('9'), company: 'Company 9', at: at(3).toISOString(), kind: 'first-letter' },
        ...{ how: 'mail', to: lost.to, subject: lost.subject, text: lost.text },
      },
    ]);
    expect(await sent(it, '?search=COMPANY%205')).toMatchObject({
      total: 4,
      sent: [{ how: 'form' }],
    });
    expect((await sent(it, '?search=nobody')).sent).toEqual([]);
  });

  it('counts what cannot be read', async () => {
    const it = await ready();
    const { byHandOnly: _, ...went } = waits('1');
    await store(it, [], { changed: [request('1')], sent: [went] });
    it.requests.damage(ZOE, 'sent', ref('1'));
    expect(await sent(it)).toEqual({ sent: [], total: 0, damaged: 1 });
  });
});
