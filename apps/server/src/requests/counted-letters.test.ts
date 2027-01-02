import type {
  KnownRequest,
  Overview,
  PersonLine,
  RequestAnswer,
  RequestLine,
  RequestsAnswer,
  SentLetters,
} from '@unlisted/core';
import { asReplyId, asSendId } from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import {
  approve,
  at,
  begin,
  cutOffWhileSending,
  finish,
  page,
  ready,
  ref,
  request,
  store,
  url,
  waits,
} from '../letters/letters-world.test-helper.js';
import { ZOE, owner, viewer, type World } from '../people/people-world.test-helper.js';

/** Letters that only count as sent, from the answer that somebody gave to what every page says. */

const DAY = 24 * 60 * 60 * 1000;
const SENT_AT = at(29, 10);
const DUE_AT = new Date(SENT_AT.getTime() + 30 * DAY);
const REMINDED_AT = new Date(DUE_AT.getTime() + DAY);
const daysAfter = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY + 1);

/** As upstream's record has it once the letter was mailed, or was marked as sent. */
const went = (digit: string, more: Partial<KnownRequest> = {}): KnownRequest =>
  request(digit, {
    ...{ state: 'sent', sentAt: SENT_AT, dueAt: DUE_AT, reminderAfterDays: 30 },
    ...{ reminder: 'not_written', lastLetterId: `<${digit}@example.org>` },
    ...more,
  });
const REMINDED = { reminder: 'sent', remindedAt: REMINDED_AT } as const;

const get = async <Answer>(it: World, path: string, who = owner): Promise<Answer> => {
  const answer = await it.ask(who, 'GET', path);
  expect(answer.statusCode, answer.body).toBe(200);
  return answer.json<Answer>();
};
const one = (it: World, digit: string, who = owner) =>
  get<RequestAnswer>(it, `/api/people/${ZOE}/requests/${ref(digit)}`, who);
const lettersOf = ({ timeline }: RequestAnswer) =>
  timeline.flatMap((entry) => (entry.kind === 'letter' ? [entry.letter] : []));
const sentLetters = async (it: World) => (await get<SentLetters>(it, url('/sent'))).sent;
const overview = (it: World) => get<Overview>(it, `/api/people/${ZOE}/overview`);
const lineIn = (lines: readonly RequestLine[], digit: string) =>
  lines.find((line) => line.ref === ref(digit));

const say = async (it: World, sendId: string, said: string, letter: object): Promise<void> => {
  const answer = await it.ask(owner, 'POST', url('/open'), { sendId, said, letters: [letter] });
  expect(answer.statusCode, answer.body).toBe(200);
};
const count = async (it: World, sendId: string, letter: object): Promise<void> => {
  await say(it, sendId, 'cannot-tell', letter);
  await say(it, sendId, 'count-as-sent', letter);
};

/** The send of these letters was interrupted: nobody knows of 1 and 2 whether they went, and 3 went. */
async function interrupted(it: World): Promise<string> {
  await approve(it);
  const { id, letters } = await cutOffWhileSending(it, 3);
  const outcomes = letters.map(({ followUp, ref: its }) => ({
    ref: its,
    ...(followUp === undefined ? {} : { followUp }),
    state: its === ref('3') ? ('went' as const) : ('open' as const),
  }));
  const end = { at: SENT_AT, stopped: 'interrupted', mayHaveGone: 'any', tries: 3 } as const;
  expect(await it.sendings.end(ZOE, id, { ...end, isOneMore: false, outcomes }, [])).toBe(true);
  return id;
}
/** Upstream's record says that these went, as it does once it was told. */
const settle = async (it: World, sendId: string): Promise<void> => {
  const letters = ['1', '2'].map((digit) => ({
    ...{ sendId: asSendId(sendId), ref: ref(digit), state: 'went' as const },
  }));
  expect(await it.sendings.settle(ZOE, letters)).toBe(true);
};
const moveTo = ({ clock }: World, time: Date): void => {
  clock.advanceMs(time.getTime() - clock.now().getTime());
};

/** The app was stopped while it sent the first letters 1 to 3. 1 counts as sent, 2 went, 3 went as it should. */
async function afterACrash(): Promise<World> {
  const it = await ready(
    undefined,
    ['1', '2', '3'].map((digit) => waits(digit)),
  );
  const id = await interrupted(it);
  await count(it, id, { ref: ref('1') });
  await say(it, id, 'went', { ref: ref('2') });
  // The jobs that tell upstream.
  for (let job = 0; job < 2; job += 1) await finish(it, await begin(it));
  await settle(it, id);
  await store(it, [], { changed: ['1', '2', '3'].map((digit) => went(digit)) });
  return it;
}

describe('[review-approve] a letter that only counts as sent', () => {
  it('is shown as that in "Sent letters" and on the page of its company, and no other is', async () => {
    const it = await afterACrash();
    const marks = (letters: readonly { ref: string; countedAsSent?: true }[]) =>
      letters.map((letter) => [letter.ref, letter.countedAsSent]).sort();
    expect(marks(await sentLetters(it))).toEqual([
      [ref('1'), true],
      [ref('2'), undefined],
      [ref('3'), undefined],
    ]);
    const all = await Promise.all(['1', '2', '3'].map((digit) => one(it, digit)));
    expect(all.flatMap(lettersOf).map(({ countedAsSent }) => countedAsSent)).toEqual([
      true,
      undefined,
      undefined,
    ]);
    expect(all.map(({ countedAsSent }) => countedAsSent)).toEqual([true, undefined, undefined]);
    expect(all.map(({ status }) => 'label' in status && status.label)).toEqual([
      'Counted as sent, and waiting',
      'Sent and waiting',
      'Sent and waiting',
    ]);
    // Whoever may see the person sees it as well.
    expect(await one(it, '1', viewer)).toMatchObject({ countedAsSent: true });
  });

  it('is so on the overview and in the list, with the time limit that it had', async () => {
    const it = await afterACrash();
    const { next, counts } = await overview(it);
    const { requests } = await get<RequestsAnswer>(it, `/api/people/${ZOE}/requests`);
    for (const lines of [next, requests]) {
      const [counted, other] = [lineIn(lines, '1'), lineIn(lines, '2')];
      expect(counted).toMatchObject({ countedAsSent: true, sentAt: SENT_AT.toISOString() });
      expect(other).not.toHaveProperty('countedAsSent');
      expect(counted?.next).toEqual({ what: 'reminder', at: DUE_AT.toISOString() });
      expect(counted?.next).toEqual(other?.next);
    }
    expect(counts).toMatchObject({ waiting_on_broker: 3, needs_escalation: 0 });
  });

  it('is in the number of those that wait for the company, and of no other group', async () => {
    const it = await afterACrash();
    expect(await overview(it)).toMatchObject({ waitingForCounted: 1 });
    await store(it, [], { changed: [went('1', { state: 'done' })] });
    expect(await one(it, '1')).toMatchObject({ countedAsSent: true });
    const settled = await overview(it);
    expect(settled.counts).toMatchObject({ waiting_on_broker: 2, they_say_resolved: 1 });
    expect(settled).not.toHaveProperty('waitingForCounted');
  });

  it.each([
    ['count-as-sent', 'Answer counted as sent, and waiting'],
    ['went', 'Answer sent and waiting'],
  ] as const)('is said of the state of an answer, after "%s": %s', async (said, label) => {
    const it = await afterACrash();
    const followUp = 'answer-wants_id';
    const answer = waits('2', { kind: 'answer', followUp, text: 'This is who I am.' });
    await store(it, [answer], { changed: [went('2', { state: 'answered', answer: 'queued' })] });
    const id = await interrupted(it);
    const about = { ref: ref('2'), followUp };
    await (said === 'went' ? say(it, id, said, about) : count(it, id, about));
    await store(it, [], { changed: [went('2', { state: 'answered', answer: 'sent' })] });
    const { next, toDo } = await overview(it);
    const { requests } = await get<RequestsAnswer>(it, `/api/people/${ZOE}/requests`);
    for (const line of [await one(it, '2'), lineIn([...next, ...toDo], '2'), lineIn(requests, '2')])
      expect(line?.status).toMatchObject({ label });
  });

  it('is still told apart when the same company got a letter for certain since', async () => {
    const it = await afterACrash();
    const { byHandOnly: _, ...letter } = waits('1');
    await it.requests.addSent(ZOE, [{ ...letter, sentAt: at(30) }]);
    await store(it, [], { changed: [went('1', { sentAt: at(30) })] });
    const shown = await one(it, '1');
    expect(lettersOf(shown).map(({ countedAsSent }) => countedAsSent)).toEqual([true, undefined]);
    // The day is the one of the letter that went, so the other one has none.
    const times = shown.timeline.filter(({ kind }) => kind === 'letter').map((entry) => entry.at);
    expect(times).toEqual([undefined, at(30).toISOString()]);
    expect(shown).not.toHaveProperty('countedAsSent');
    expect(shown.status).toMatchObject({ label: 'Sent and waiting' });
  });

  it('is found when the list was written anew from the record, and when the request is gone', async () => {
    const it = await afterACrash();
    const version = (await it.requests.load(ZOE))?.version ?? '';
    const about = { readAt: at(30), readFrom: undefined, waiting: [], sent: [] };
    await it.requests.save(ZOE, version, { ...about, removed: 'all', changed: [went('1')] });
    expect(lettersOf(await one(it, '1'))).toMatchObject([{ countedAsSent: true }]);
    const again = (await it.requests.load(ZOE))?.version ?? '';
    await it.requests.save(ZOE, again, { ...about, removed: 'all', changed: [] });
    const line = (await sentLetters(it)).find((each) => each.ref === ref('1'));
    expect(line).toMatchObject({ countedAsSent: true, how: 'mail' });
  });

  it('is found without the answer, as in a copy of the database from before it', async () => {
    const it = await ready(undefined, [waits('1'), waits('2')]);
    const id = await interrupted(it);
    await settle(it, id);
    const { lastLetterId: _, ...marked } = went('1');
    await store(it, [], { changed: [marked, went('2')] });
    expect(lettersOf(await one(it, '1'))).toMatchObject([{ countedAsSent: true }]);
    expect(await one(it, '2')).not.toHaveProperty('countedAsSent');
  });

  it('is said of beside the same letter that waits again', async () => {
    const it = await afterACrash();
    const again = waits('1', { to: 'other@company-1.example.org' });
    await store(it, [again, waits('2')], { changed: [went('1'), went('2')] });
    const [first, second] = (await page(it)).letters;
    expect(first).toMatchObject({
      wentAlready: { countedAsSent: true },
      goesAgain: { at: SENT_AT.toISOString(), countedAsSent: true },
    });
    expect(second?.wentAlready).toEqual({ at: undefined });
    expect(second?.goesAgain).toEqual({ at: SENT_AT.toISOString() });
    expect((await one(it, '1')).waiting).toMatchObject([{ goesAgain: { countedAsSent: true } }]);
  });
});

describe('[review-approve] a complaint because nobody answered', () => {
  const WHY = 'offers no complaint yet, because nobody knows whether anything went to this company';
  const late = daysAfter(REMINDED_AT, 15);
  const reminder = waits('1', { kind: 'reminder', followUp: 'reminder', text: 'And my answer?' });

  /** The reminder to company 1 waits, and the app is stopped while it sends it. */
  async function reminderInDoubt(it: World): Promise<string> {
    await store(it, [reminder], { changed: [went('1', { reminder: 'queued' })] });
    return interrupted(it);
  }

  it('is not offered while the only letter merely counts as sent, and it says why', async () => {
    const it = await afterACrash();
    moveTo(it, daysAfter(DUE_AT, 15));
    const all = await Promise.all(['1', '2', '3'].map((digit) => one(it, digit)));
    expect(all.map(({ toDo }) => toDo)).toEqual([undefined, 'complain', 'complain']);
    expect(all[0]?.status).toMatchObject({
      bucket: 'waiting_on_broker',
      note: expect.stringContaining(WHY) as string,
    });
    expect(all[0]?.next).toEqual({ what: 'reminder', at: DUE_AT.toISOString() });
    const { toDo, counts } = await overview(it);
    expect(toDo.map((line) => line.ref)).toEqual([ref('2'), ref('3')]);
    expect(counts).toMatchObject({ waiting_on_broker: 1, needs_escalation: 2 });
    const path = `/api/people/${ZOE}/requests/${ref('1')}/complaint`;
    expect((await it.ask(owner, 'PUT', path, { isPutAway: true })).statusCode).toBe(409);
  });

  it('is not offered either when all that went before the newest first letter came back', async () => {
    const it = await afterACrash();
    const { byHandOnly: _, ...letter } = waits('2');
    const moved = waits('2', { to: 'new@company-2.example.org' });
    await store(it, [moved], { changed: [went('2', { bouncedTo: letter.to })] });
    await count(it, await interrupted(it), { ref: ref('2') });
    await store(it, [], { changed: [went('2', { bouncedTo: letter.to })] });
    expect(lettersOf(await one(it, '2')).map(({ countedAsSent }) => countedAsSent)).toEqual([
      undefined,
      true,
    ]);
    moveTo(it, daysAfter(DUE_AT, 15));
    expect((await one(it, '2')).toDo).toBeUndefined();
  });

  it('is offered once a reminder went for certain', async () => {
    const it = await afterACrash();
    const { byHandOnly: _, ...letter } = reminder;
    await it.requests.addSent(ZOE, [{ ...letter, sentAt: REMINDED_AT }]);
    await store(it, [], { changed: [went('1', REMINDED)] });
    moveTo(it, daysAfter(REMINDED_AT, 3));
    const due = daysAfter(REMINDED_AT, 14).getTime() - 1;
    expect((await one(it, '1')).next).toEqual({
      what: 'complain',
      at: new Date(due).toISOString(),
    });
    moveTo(it, late);
    const shown = await one(it, '1');
    expect(shown).toMatchObject({
      toDo: 'complain',
      countedAsSent: true,
      status: { label: 'No result after the reminder' },
    });
    expect(shown).not.toHaveProperty('reminderCountedAsSent');
  });

  it.each([
    ['count-as-sent', undefined],
    ['went', 'complain'],
  ] as const)('after a reminder of which somebody says "%s": %s', async (said, toDo) => {
    const it = await afterACrash();
    const id = await reminderInDoubt(it);
    const about = { ref: ref('1'), followUp: 'reminder' };
    await (said === 'went' ? say(it, id, said, about) : count(it, id, about));
    await store(it, [], { changed: [went('1', REMINDED)] });
    expect((await one(it, '1')).next?.what).toBe(toDo);
    moveTo(it, late);
    const shown = await one(it, '1');
    expect(shown.toDo).toBe(toDo);
    expect(shown.reminderCountedAsSent).toBe(said === 'went' ? undefined : true);
    const says = 'writes no other reminder, but you can still complain by yourself.';
    expect(JSON.stringify(shown.status).includes(says)).toBe(said !== 'went');
    expect(JSON.stringify(shown.status)).not.toContain(WHY);
  });

  it('is offered as always once the company has answered', async () => {
    const it = await afterACrash();
    await store(it, [], { changed: [went('1', REMINDED)] });
    moveTo(it, late);
    expect((await one(it, '1')).toDo).toBeUndefined();
    const reply = {
      ...{ id: asReplyId('reply-1'), ref: ref('1'), kind: 'received', content: undefined },
      ...{ receivedAt: at(30), storedAt: at(30), line: { place: 1, text: 'They have it.' } },
    };
    expect(await it.replies.add(ZOE, [{ mailId: undefined, reply }])).toEqual(['reply-1']);
    await it.replies.markRead(ZOE, reply.id, at(31));
    expect((await one(it, '1')).toDo).toBe('complain');
  });

  it('counts for nobody as something to do', async () => {
    const it = await afterACrash();
    await store(it, [], { changed: [went('1')] });
    moveTo(it, daysAfter(DUE_AT, 15));
    const { needsYou } = await get<PersonLine>(it, `/api/people/${ZOE}`);
    expect(needsYou).toBe(0);
  });
});
