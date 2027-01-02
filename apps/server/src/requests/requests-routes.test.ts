import {
  UnreadableSendingError,
  asEventId,
  asJobId,
  asReplyId,
  asRequestRef,
  asSendId,
  fingerprintOf,
  newEvent,
  storeMailTest,
  type Actor,
  type AnswerOf,
  type EventPayload,
  type Hold,
  type JobEnd,
  type JobKind,
  type NewJob,
  type KnownRequest,
  type LetterInDoubt,
  type MailTestResult,
  type NewPerson,
  type Overview,
  type PersonId,
  type RequestAnswer,
  type RequestsAnswer,
  type ROUTES,
  type RunAnswer,
  type SendingLetter,
  type StoredSending,
  type WaitingLetter,
} from '@unlisted/core';
import { describe, expect, it } from 'vitest';
import { AesGcmSecretBox } from '../infrastructure/aes-gcm-secret-box.js';
import { NodeTextHash } from '../infrastructure/node-text-hash.js';
import {
  DETAILS,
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

const at = (day: number): Date => new Date(Date.UTC(2026, 11, day, 9));
const ref = (digit: string) => asRequestRef(`req-0000000${digit}`);
const UK_LAW = 'UK GDPR Article 17 erasure and Article 21 objection';
/** Stands for what a company wrote. */
const WORDS = 'marker-of-what-they-wrote';

const request = (digit: string, more: Partial<KnownRequest> = {}): KnownRequest => ({
  ref: ref(digit),
  brokerKey: `company-${digit}`,
  brokerName: `Company ${digit}`,
  ownPhoneCompany: false,
  state: 'sent',
  via: 'email',
  law: 'uk_gdpr',
  sentAt: at(2),
  dueAt: at(31),
  answer: 'not_sent',
  reminder: 'not_written',
  sendRefused: false,
  byHandOnly: false,
  log: ['2026-12-02  Sent. They have until 2026-12-31.'],
  ...more,
});
const waits = (digit: string, more: Partial<WaitingLetter> = {}): WaitingLetter => ({
  ref: ref(digit),
  kind: 'first-letter',
  brokerName: `Company ${digit}`,
  to: `privacy@company-${digit}.example.org`,
  subject: 'Privacy request',
  text: 'Please delete my data.',
  byHandOnly: false,
  ...more,
});

interface Stored {
  readonly changed: readonly KnownRequest[];
  readonly waiting?: readonly WaitingLetter[];
  readonly sent?: Parameters<World['requests']['addSent']>[1];
}
async function store(
  { folderDetails, requests }: World,
  { changed, waiting = [], sent = [] }: Stored,
): Promise<void> {
  // The removal tool wrote it all with the details of now.
  await folderDetails.noteVersion(ZOE, 1);
  const version = (await requests.load(ZOE))?.version ?? '';
  const changes = { readAt: at(28), readFrom: undefined, removed: [], changed, waiting, sent };
  expect(await requests.save(ZOE, version, changes)).toBe(true);
}
const addReply = ({ replies }: World, digit: string, kind: string, id = `reply-${digit}`) =>
  replies.add(ZOE, [
    {
      mailId: `<${id}@example.org>`,
      reply: {
        id: asReplyId(id),
        ref: ref(digit),
        receivedAt: at(20),
        storedAt: at(20),
        kind,
        content: {
          sender: WORDS,
          subject: WORDS,
          text: WORDS,
          isCut: false,
          hasAttachments: false,
        },
      },
    },
  ]);

/** A person who has everything that is needed, with a mailbox that has passed its test. */
async function ready(jobParts?: Parameters<typeof world>[0]): Promise<World> {
  const it = await world(jobParts);
  await it.addPerson(ZOE, {
    consent: { givenBy: owner.accountId, givenAt: at(1), givenFor: 'self', wording: 'made up' },
  });
  await connect(it);
  return it;
}
/** With the key that the app in `world` has. */
const SEALED = new AesGcmSecretBox(Buffer.alloc(32, 1)).seal('a made-up password', {
  kind: 'mail-connection',
  personId: ZOE,
  connectionId: 'mailbox-1',
});
const connect = ({ credentialRepository }: World, more: object = {}) =>
  credentialRepository.addMailConnection({
    id: 'mailbox-1',
    personId: ZOE,
    kind: 'password',
    preset: undefined,
    settings: {
      username: 'zoe@example.org',
      sending: { host: 'smtp.example.org', port: 465, security: 'ssl' },
      reading: { host: 'imap.example.org', port: 993, security: 'ssl' },
    },
    lastTest: storeMailTest({ state: 'passed', refused: 0 }, at(1)),
    sealedSecret: SEALED,
    ...more,
  });

const page = (path: string, person = ZOE) => `/api/people/${person}/${path}`;
async function get<Answer>(it: World, path: string, who = owner): Promise<Answer> {
  const response = await it.ask(who, 'GET', page(path));
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Answer>();
}
const overview = (it: World, who = owner) => get<Overview>(it, 'overview', who);
const list = (it: World, query = '') => get<RequestsAnswer>(it, `requests${query}`);
const one = (it: World, digit: string, who = owner) =>
  get<RequestAnswer>(it, `requests/req-0000000${digit}`, who);
const runs = async (it: World) =>
  (await get<AnswerOf<typeof ROUTES.runs>>(it, 'runs')).runs as RunAnswer[];

let number = 0;
/** A job that was asked for, began, or ended like this. */
async function job(
  { jobRepository }: World,
  kind: JobKind,
  day: number,
  end?: 'running' | JobEnd,
  more: Pick<NewJob, 'origin'> = {},
): Promise<string> {
  number += 1;
  const id = asJobId(`job-${String(number)}`);
  await jobRepository.add({
    id,
    personId: ZOE,
    kind,
    arguments: {},
    requestedBy: owner.accountId,
    createdAt: at(day),
    ...more,
  });
  if (end === undefined) return id;
  await jobRepository.claimNext({ mark: 'mark', startedAt: at(day), except: [] });
  if (end !== 'running') await jobRepository.finish({ id, mark: 'mark' }, end);
  return id;
}
const done = (day: number): JobEnd => ({ state: 'done', exitCode: 0, finishedAt: at(day) });
const failed = (
  day: number,
  failure: 'wrong-password' | 'upstream' | 'unknown-place' | 'unknown-law' | 'mailbox-not-read',
): JobEnd => ({
  state: 'failed',
  exitCode: 1,
  finishedAt: at(day),
  failure,
});

const PAGES = ['overview', 'requests', 'requests/req-0000000a', 'runs'];

describe('[isolation-rule-2] who may see the requests of a person', () => {
  it('is the owner and every helper, who get the same', async () => {
    const it = await ready();
    await store(it, { changed: [request('a')] });
    for (const path of PAGES) {
      const own = await get(it, path);
      expect(await get(it, path, manager), path).toEqual(own);
      expect(await get(it, path, viewer), path).toEqual(own);
    }
  });

  it('is nobody else, and nobody learns that there is such a person', async () => {
    const it = await ready();
    await store(it, { changed: [request('a')] });
    for (const path of PAGES) {
      for (const who of [stranger, admin]) {
        const refused = await it.ask(who, 'GET', page(path));
        const missing = await it.ask(who, 'GET', page(path, NOBODY));
        expect(refused.statusCode, path).toBe(404);
        expect(refused.body).toBe(missing.body);
      }
    }
  });

  // The routes have a check of their own before this one, so a request would not show that it is gone.
  it('is asked again behind the routes, for each answer', async () => {
    const it = await ready();
    const { requestAnswers } = it;
    await store(it, { changed: [request('a')] });
    const answersFor = (who: Actor, person: PersonId) =>
      Promise.all([
        requestAnswers.overview(who, person, () => Promise.resolve(undefined)),
        requestAnswers.requests(who, person),
        requestAnswers.request(who, person, ref('a')),
        requestAnswers.runs(who, person),
      ]);
    expect((await answersFor(viewer, ZOE)).map(({ ok }) => ok)).toEqual([true, true, true, true]);
    for (const who of [stranger, admin]) {
      for (const answer of await answersFor(who, ZOE)) {
        expect(answer).toEqual({ ok: false, reason: expect.any(String) as string });
      }
    }
  });

  it.each([
    'req-0000000b',
    'req-',
    'REQ-0000000A',
    '%00',
    'req-0000000a%00',
    '..%2Fruns',
    '%27%20or%201',
  ])('finds no request under another reference: %s', async (other) => {
    const it = await ready();
    await store(it, { changed: [request('a')] });
    expect((await it.ask(owner, 'GET', page(`requests/${other}`))).statusCode).toBe(404);
  });
});

describe('[replies] the text of a reply', () => {
  it('is in no answer here, for the owner and for helpers, but everybody sees that it came', async () => {
    const it = await ready();
    await store(it, { changed: [request('a')] });
    await addReply(it, 'a', 'unclear');
    for (const who of [owner, manager, viewer]) {
      for (const path of PAGES) {
        const { body } = await it.ask(who, 'GET', page(path));
        expect(body, path).not.toContain(WORDS);
      }
      const { timeline, status, toDo, answeredAt } = await one(it, 'a', who);
      expect(status).toMatchObject({ bucket: 'needs_you', label: 'Reply to read' });
      expect([toDo, answeredAt]).toEqual(['read-reply', at(20).toISOString()]);
      expect(timeline.filter(({ kind }) => kind === 'reply')).toEqual([
        {
          kind: 'reply',
          at: at(20).toISOString(),
          reply: {
            id: 'reply-a',
            ref: 'req-0000000a',
            company: 'Company a',
            receivedAt: at(20).toISOString(),
            kind: 'unclear',
            isRead: false,
            waitsToBeRead: true,
            text: 'kept',
          },
        },
      ]);
    }
  });
});

describe('[review-approve] a reminder in its request, to a company that did answer', () => {
  const reminder = (digit: string) =>
    waits(digit, { kind: 'reminder', followUp: 'reminder', byHandOnly: true });
  const answered = ({ replies }: World, digit: string, kind: string, day: number) =>
    replies.add(ZOE, [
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
  const days = async (it: World, digit: string, who = owner) =>
    (await one(it, digit, who)).waiting.map(({ answeredUnclearly }) => answeredUnclearly?.at);

  it('has the day that the page for checking letters has, for everybody who sees it', async () => {
    const it = await ready();
    const changed = [request('a'), request('b')];
    await store(it, { changed, waiting: [reminder('a'), reminder('b')] });
    await answered(it, 'a', 'unclear', 12);
    await answered(it, 'a', 'unclear', 10);
    // That one is clear, and it is newer.
    await answered(it, 'a', 'received', 14);
    for (const who of [owner, manager, viewer]) {
      expect(await days(it, 'a', who)).toEqual([at(12).toISOString()]);
      expect(await days(it, 'b', who)).toEqual([undefined]);
      const { letters } = await get<AnswerOf<typeof ROUTES.letters>>(it, 'letters', who);
      const [inRequest] = (await one(it, 'a', who)).waiting;
      expect(inRequest).toEqual(letters.find((letter) => letter.ref === ref('a')));
      expect((await it.ask(who, 'GET', page('requests/req-0000000a'))).body).not.toContain(WORDS);
    }
  });

  it('has it too once somebody has read the answer, which is when the letter is the thing to do', async () => {
    const it = await ready();
    await store(it, {
      changed: [request('a', { reminder: 'queued', byHandOnly: true })],
      waiting: [reminder('a')],
    });
    await answered(it, 'a', 'unclear', 12);
    await it.replies.markRead(ZOE, asReplyId('reply-a-unclear-12'), at(13));
    expect(await one(it, 'a')).toMatchObject({
      toDo: 'send-by-hand',
      waiting: [{ answeredUnclearly: { at: at(12).toISOString() } }],
    });
  });

  it('has nothing after an answer that is clear, and beside any other letter', async () => {
    const it = await ready();
    const waiting = [reminder('a'), waits('b', { byHandOnly: true })];
    await store(it, { changed: [request('a'), request('b')], waiting });
    await answered(it, 'a', 'received', 12);
    await answered(it, 'b', 'unclear', 12);
    expect(await days(it, 'a')).toEqual([undefined]);
    expect(await days(it, 'b')).toEqual([undefined]);
  });
});

describe('[dashboard] the overview of a person', () => {
  it('has the numbers, what is to do and what comes next', async () => {
    const it = await ready();
    await store(it, {
      changed: [
        request('a'),
        request('b', { state: 'draft', sentAt: undefined } as object),
        request('c', { state: 'refused' }),
        request('d', { state: 'done' }),
        request('e', { state: 'made_up' }),
        request('f'),
      ],
      waiting: [waits('b')],
    });
    await addReply(it, 'f', 'click_link');
    const answer = await overview(it);
    expect(answer).toMatchObject({
      readAt: at(28).toISOString(),
      counts: {
        needs_you: 2,
        waiting_on_broker: 1,
        they_say_resolved: 1,
        needs_escalation: 1,
        closed: 0,
      },
      unknown: 1,
      damaged: 0,
      damagedReplies: 0,
    });
    expect(answer.toDo.map(({ company, toDo }) => [company, toDo])).toEqual([
      ['Company b', 'check-letter'],
      ['Company f', 'read-reply'],
      ['Company e', 'look'],
      ['Company c', 'complain'],
    ]);
    expect(answer.next.map(({ company, next }) => [company, next])).toEqual([
      ['Company a', { what: 'reminder', at: at(31).toISOString() }],
    ]);
    // The list of people says the same number.
    const { needsYou } = (await it.ask(owner, 'GET', `/api/people/${ZOE}`)).json<{
      needsYou: number;
    }>();
    expect(needsYou).toBe(answer.counts.needs_you);
  });

  it('is empty before the app has read anything', async () => {
    const answer = await overview(await ready());
    expect(answer).toEqual({
      counts: {
        needs_you: 0,
        waiting_on_broker: 0,
        they_say_resolved: 0,
        needs_escalation: 0,
        closed: 0,
      },
      saidHere: { they_say_resolved: 0, needs_escalation: 0 },
      unknown: 0,
      toDo: [],
      next: [],
      damaged: 0,
      damagedReplies: 0,
      canFindReplies: false,
      isHistoryLarge: false,
      sendsByHand: false,
    });
  });

  it('[overview] says whether a look can find a reply: something went, and a mailbox is connected', async () => {
    const draft = request('a', { state: 'draft', sentAt: undefined } as object);
    const canFind = async (it: World, changed: readonly KnownRequest[]) => {
      await store(it, { changed });
      return (await overview(it)).canFindReplies;
    };
    expect(await canFind(await ready(), [draft])).toBe(false);
    expect(await canFind(await ready(), [draft, request('b')])).toBe(true);
    // It went, and waits to go again.
    expect(await canFind(await ready(), [request('a', { state: 'draft' })])).toBe(true);

    const noMailbox = await world();
    await noMailbox.addPerson(ZOE);
    expect(await canFind(noMailbox, [request('b')])).toBe(false);
  });

  it('[record-size-warning] says that the history gets very large, to everybody who can see the person', async () => {
    const it = await ready();
    it.recordSizes.set(ZOE, 16 * 1024 * 1024);
    await it.largeRecords.look();
    for (const who of [owner, manager, viewer]) {
      expect(await overview(it, who)).toMatchObject({ isHistoryLarge: true });
    }
    for (const who of [stranger, admin]) {
      const { statusCode, body } = await it.ask(who, 'GET', page('overview'));
      expect(statusCode).toBe(404);
      expect(body).not.toContain('istoryLarge');
    }
  });

  it('shows what is at work, or what comes next', async () => {
    const it = await ready();
    await job(it, 'prepare', 3, done(3));
    expect((await overview(it)).running).toBeUndefined();
    const first = await job(it, 'read_replies', 4);
    await job(it, 'chase', 5);
    expect((await overview(it)).running).toMatchObject({ id: first, state: 'queued' });
    await it.jobRepository.claimNext({ mark: 'mark', startedAt: at(6), except: [] });
    expect((await overview(it)).running).toEqual({
      id: first,
      kind: 'read_replies',
      state: 'running',
      at: at(6).toISOString(),
    });
  });
});

describe('[dashboard] how many letters are written so far', () => {
  const numbers = async (it: World) => [
    (await overview(it)).running?.lettersWritten,
    ...(await runs(it)).map(({ lettersWritten }) => lettersWritten),
  ];

  it('goes up while the first letters are written, and stays behind nowhere', async () => {
    const it = await ready();
    const id = asJobId(await job(it, 'prepare', 3, 'running'));
    expect(await numbers(it)).toEqual([undefined, undefined]);
    it.lettersSoFar.countFor(id)(7);
    expect(await numbers(it)).toEqual([7, 7]);
    it.lettersSoFar.countFor(id)(20);
    expect(await numbers(it)).toEqual([20, 20]);
    await it.jobRepository.finish({ id, mark: 'mark' }, done(3));
    expect(await numbers(it)).toEqual([undefined, undefined]);
  });

  it('is about the job that writes, and not about one that waits', async () => {
    const it = await ready();
    const writes = asJobId(await job(it, 'prepare', 3, 'running'));
    await job(it, 'prepare', 4);
    it.lettersSoFar.countFor(writes)(7);
    expect(await numbers(it)).toEqual([7, undefined, 7]);
  });
});

describe('[dashboard] why nothing goes on', () => {
  const stuckOf = async (it: World) => (await overview(it)).stuck;
  const consent = {
    givenBy: owner.accountId,
    givenAt: at(1),
    givenFor: 'self',
    wording: 'made up',
  } as const;

  it('names the first thing that is missing', async () => {
    for (const [given, stuck] of [
      [{ profile: undefined }, 'no-details'],
      [{}, 'no-consent'],
      [{ consent, profile: { ...DETAILS, place: 'made-up' } }, 'no-letters-here'],
      [{ consent }, 'no-mailbox'],
    ] as const) {
      const it = await world();
      await it.addPerson(ZOE, given as Partial<NewPerson>);
      expect(await stuckOf(it)).toBe(stuck);
    }
    expect(await stuckOf(await ready())).toBeUndefined();
  });

  it('[mailbox] is no missing mailbox for somebody who sends every letter by hand', async () => {
    const it = await world();
    await it.addPerson(ZOE, { consent });
    expect(await overview(it)).toMatchObject({ stuck: 'no-mailbox', sendsByHand: false });
    await it.people.rememberByHand(ZOE, true);
    for (const who of [owner, manager, viewer]) {
      const answer = await overview(it, who);
      expect(answer.stuck).toBeUndefined();
      expect(answer.sendsByHand).toBe(true);
    }
    // A mailbox that has to be looked at is not hidden by what somebody chose before.
    await connect(it, { settings: {} });
    expect(await overview(it)).toMatchObject({ stuck: 'reconnect-mailbox', sendsByHand: false });
  });

  it('[mailbox] hides nothing else from somebody who sends every letter by hand', async () => {
    for (const [given, stuck] of [
      [{ consent, profile: undefined }, 'no-details'],
      [{}, 'no-consent'],
      [{ consent, profile: { ...DETAILS, place: 'made-up' } }, 'no-letters-here'],
    ] as const) {
      const it = await world();
      await it.addPerson(ZOE, given as Partial<NewPerson>);
      await it.people.rememberByHand(ZOE, true);
      expect(await stuckOf(it)).toBe(stuck);
    }
  });

  it('is the details when what is stored of the person cannot be read, and the numbers are still there', async () => {
    const it = await ready();
    await store(it, { changed: [request('a', { state: 'done' })] });
    it.people.makeUnreadable(ZOE);
    expect(await overview(it)).toMatchObject({
      stuck: 'no-details',
      counts: { they_say_resolved: 1 },
    });
  });

  it('is a mailbox that has to be connected again', async () => {
    const broken = await world();
    await broken.addPerson(ZOE, { consent });
    await connect(broken, { settings: {} });
    expect(await stuckOf(broken)).toBe('reconnect-mailbox');
    const otherKey = await world();
    await otherKey.addPerson(ZOE, { consent });
    await connect(otherKey, { sealedSecret: 'sealed with another key' });
    expect(await stuckOf(otherKey)).toBe('reconnect-mailbox');
  });

  it('is a password that the mailbox refused, a test that failed otherwise, or none at all', async () => {
    const stuckAfter = async (result: MailTestResult | undefined) => {
      const it = await world();
      await it.addPerson(ZOE, { consent });
      await connect(it, { lastTest: result && storeMailTest(result, at(4)) });
      return stuckOf(it);
    };
    const failedWith = (problem: 'wrong-password' | 'server-unreachable') =>
      ({ state: 'failed', about: 'reading', refused: 1, problem }) as const;
    expect(await stuckAfter(failedWith('wrong-password'))).toBe('mailbox-refused');
    expect(await stuckAfter(failedWith('server-unreachable'))).toBe('mailbox-not-ready');
    expect(await stuckAfter({ state: 'never', refused: 0 })).toBe('mailbox-not-ready');
    expect(await stuckAfter(undefined)).toBe('mailbox-not-ready');
    expect(await stuckAfter({ state: 'passed', refused: 0 })).toBeUndefined();
  });

  it('[replies] is mail that stops the look for replies, until a look gets to its end', async () => {
    const it = await ready();
    const look = {
      ...{ jobId: asJobId('look-1'), startedAt: at(3), newReplies: 0, unclearMail: 0 },
      ...{ hadMore: false, gotToEnd: false },
    };
    await it.looks.save(ZOE, { ...look, whyNot: 'mailbox-not-read' });
    expect(await stuckOf(it)).toBeUndefined();
    await it.looks.save(ZOE, { ...look, whyNot: 'mailbox-stops-reading' });
    expect(await stuckOf(it)).toBe('mailbox-stops-reading');
    await it.looks.save(ZOE, { ...look, gotToEnd: true, whyNot: undefined });
    expect(await stuckOf(it)).toBeUndefined();
  });

  it('is a letter of which nobody knows whether it went, once its send has ended', async () => {
    const it = await ready();
    const sending = await job(it, 'send_approved', 3, 'running');
    const inDoubt = (state: LetterInDoubt['state']): LetterInDoubt => ({
      sendId: asSendId('send-1'),
      jobId: asJobId(sending),
      ref: ref('a'),
      kind: 'first-letter',
      brokerName: 'Company a',
      fingerprint: 'made-up',
      state,
      isWithFirst: false,
      letter: undefined,
    });
    let letters = [inDoubt('open')];
    it.sendings.listInDoubt = () => Promise.resolve(letters);
    expect(await stuckOf(it)).toBeUndefined();
    await it.jobRepository.finish({ id: asJobId(sending), mark: 'mark' }, failed(4, 'upstream'));
    expect(await stuckOf(it)).toBe('open-question');
    letters = [inDoubt('cannot-tell')];
    expect(await stuckOf(it)).toBe('open-question');
    // The person has said it, and only the tool does not know yet.
    letters = [inDoubt('to-mark')];
    expect(await stuckOf(it)).toBeUndefined();
  });

  it('is on hold before anything else, and nobody asks while a job is open', async () => {
    const hold: Hold = { why: 'older', since: undefined, adminsWereTold: false };
    const asked: string[] = [];
    const it = await world({
      holdOf: (personId) => {
        asked.push(personId);
        return Promise.resolve(hold);
      },
    });
    await it.addPerson(ZOE, { profile: undefined } as object);
    expect(await overview(it)).toMatchObject({
      stuck: 'on-hold',
      hold: { why: 'older', adminsWereTold: false },
    });
    expect(await overview(it, viewer)).toMatchObject({ stuck: 'on-hold' });
    expect(asked).toEqual([ZOE, ZOE]);
    await it.ask(stranger, 'GET', page('overview'));
    await job(it, 'prepare', 3);
    const working = await overview(it);
    expect([working.stuck, working.hold]).toEqual(['no-details', undefined]);
    expect(asked).toHaveLength(2);
  });
});

describe('[dashboard] the list of requests', () => {
  async function some(): Promise<World> {
    const it = await ready();
    await store(it, {
      changed: [
        request('a', { brokerName: 'Zeta Data', sentAt: at(1) }),
        request('b', { brokerName: 'Alpha Data', state: 'done', sentAt: at(3) }),
        request('c', { brokerName: 'Beta People', state: 'refused', sentAt: at(2) }),
      ],
    });
    return it;
  }

  it('is sorted, searched and filtered as the page asks', async () => {
    const it = await some();
    const names = async (query: string) =>
      (await list(it, query)).requests.map(({ company }) => company);
    expect(await names('')).toEqual(['Beta People', 'Alpha Data', 'Zeta Data']);
    expect(await names('?sort=company')).toEqual(['Alpha Data', 'Beta People', 'Zeta Data']);
    expect(await names('?sort=newest')).toEqual(['Alpha Data', 'Beta People', 'Zeta Data']);
    expect(await names('?sort=oldest&search=data')).toEqual(['Zeta Data', 'Alpha Data']);
    expect(await names('?bucket=needs_escalation')).toEqual(['Beta People']);
    expect(await list(it, '?search=nothing')).toEqual({
      requests: [],
      total: 3,
      damaged: 0,
      damagedReplies: 0,
      readAt: at(28).toISOString(),
    });
  });

  it('has the right rows out of 700', async () => {
    const it = await ready();
    const changed = Array.from({ length: 700 }, (_, index) => {
      // Neither in the order of their names nor of their letters.
      const number = (index * 37) % 700;
      return request('a', {
        ref: asRequestRef(`req-${String(number).padStart(8, '0')}`),
        brokerName: `${number % 7 === 0 ? 'Records' : 'Lookup'} ${String(number).padStart(3, '0')}`,
        sentAt: new Date(at(1).getTime() + number * 1000),
        state: number % 10 === 0 ? 'done' : 'sent',
      });
    });
    await store(it, { changed });
    const numbers = async (query: string) => {
      const { requests, total } = await list(it, query);
      expect(total).toBe(700);
      return requests.map(({ ref: one }) => Number(one.slice(4)));
    };
    const every = (step: number) => Array.from({ length: 700 / step }, (_, index) => index * step);
    expect(await numbers('?sort=oldest')).toEqual(every(1));
    expect(await numbers('?sort=newest')).toEqual(every(1).reverse());
    expect(await numbers('?sort=company&search=RECORDS')).toEqual(every(7));
    expect(await numbers('?sort=oldest&bucket=they_say_resolved')).toEqual(every(10));
    expect(await numbers('?sort=oldest&bucket=they_say_resolved&search=records')).toEqual(
      every(70),
    );
    expect((await overview(it)).counts).toMatchObject({
      they_say_resolved: 70,
      waiting_on_broker: 630,
    });
  });

  it.each(['?sort=made-up', '?bucket=made-up', '?other=1', `?search=${'a'.repeat(201)}`])(
    'refuses what no page asks for: %s',
    async (query) => {
      const it = await some();
      expect((await it.ask(owner, 'GET', page(`requests${query}`))).statusCode).toBe(400);
    },
  );
});

const PRINTS = {
  letter: 'same',
  name: 'new',
  addresses: 'same',
  where: 'same',
  place: 'same',
  law: 'same',
};

describe('[review-approve] letters with the old details of the person', () => {
  const answer = waits('a', { followUp: 'answer-wants_id', kind: 'answer', text: 'An answer.' });
  const reminder = waits('a', { followUp: 'reminder', kind: 'reminder', text: 'Again.' });
  const again = waits('b', { to: 'new@company-b.example.org' });
  const first = waits('c');

  it('are marked where the letters are checked, in the lists and beside the request', async () => {
    const it = await ready();
    const unsent = request('c', { state: 'draft' });
    const { sentAt: _, ...neverSent } = unsent;
    await store(it, {
      changed: [
        request('a', {
          state: 'answered',
          answer: 'queued',
          details: {
            now: PRINTS,
            texts: [
              ...['answer-wants_id', 'reminder'].map((followUp, at) => ({
                ...{ what: 'follow-up' as const, followUp, text: followUp },
                with: { name: at === 0 ? 'old' : 'new' },
              })),
            ],
          },
        }),
        request('b', {
          state: 'draft',
          details: { now: PRINTS, texts: [{ what: 'letter', text: 'print' }] },
        }),
        neverSent,
      ],
      waiting: [answer, reminder, again, first],
    });
    const marks = [{ isCertain: true, changed: ['name'] }, undefined];
    const nobodyKnows = { isCertain: false, changed: [] };
    const letters = await get<AnswerOf<typeof ROUTES.letters>>(it, 'letters');
    expect(letters.letters.map(({ oldDetails }) => oldDetails)).toEqual([
      ...marks,
      nobodyKnows,
      undefined,
    ]);
    expect((await one(it, 'a')).waiting.map(({ oldDetails }) => oldDetails)).toEqual(marks);
    const lines = new Map(
      (await list(it)).requests.map(({ ref: its, oldDetails }) => [its, oldDetails]),
    );
    expect(lines.get(ref('a'))).toEqual({ isCertain: true });
    expect(lines.get(ref('b'))).toEqual({ isCertain: false });
    expect(lines.get(ref('c'))).toBeUndefined();
  });

  it('have the old name only in the subject when they were written after the change', async () => {
    const it = await ready();
    const text = (followUp: string, name: string, continues?: string) => ({
      ...{ what: 'follow-up' as const, followUp, text: followUp, with: { name } },
      ...(continues === undefined ? {} : { continues }),
    });
    await store(it, {
      changed: [
        request('a', {
          state: 'answered',
          details: {
            now: PRINTS,
            texts: [text('answer-wants_id', 'new'), text('reminder', 'new', 'subject')],
            subject: { text: 'subject', with: { name: 'old' } },
          },
        }),
      ],
      waiting: [answer, reminder],
    });
    const letters = await get<AnswerOf<typeof ROUTES.letters>>(it, 'letters');
    for (const shown of [letters.letters, (await one(it, 'a')).waiting]) {
      expect(shown.map(({ subjectHasOldName }) => subjectHasOldName)).toEqual([undefined, true]);
      expect(shown.map(({ oldDetails }) => oldDetails)).toEqual([undefined, undefined]);
    }
    expect((await list(it)).requests[0]).not.toHaveProperty('oldDetails');
  });

  it('are old for sure on the list as soon as one of two is', async () => {
    const it = await ready();
    const texts = [
      { what: 'follow-up' as const, followUp: 'answer-wants_id', text: 'print 1' },
      ...[{ what: 'follow-up' as const, followUp: 'reminder', text: 'print 2' }].map((text) => ({
        ...text,
        with: { name: 'old' },
      })),
    ];
    await store(it, {
      changed: [request('a', { state: 'answered', details: { now: PRINTS, texts } })],
      waiting: [answer, reminder],
    });
    const [line] = (await list(it)).requests;
    expect(line?.oldDetails).toEqual({ isCertain: true });
  });

  it('may have them as long as the newest details are not with the removal tool', async () => {
    const it = await ready();
    const { sentAt: _, ...neverSent } = request('c', { state: 'draft' });
    const details = { now: PRINTS, texts: [{ what: 'letter' as const, text: 'p', with: PRINTS }] };
    const form = request('d', { state: 'form', via: 'form', formText: 'Delete.', details });
    await store(it, {
      changed: [request('b', { state: 'draft', details }), neverSent, form, request('e')],
      waiting: [again, { ...first, byHandOnly: true }],
    });
    const behind = { isCertain: false, changed: [], isBehind: true };
    const shown = async () => {
      const { letters } = await get<AnswerOf<typeof ROUTES.letters>>(it, 'letters');
      const beside = await Promise.all(['b', 'c'].map((digit) => one(it, digit)));
      return [
        letters.map(({ oldDetails }) => oldDetails),
        beside.flatMap(({ waiting }) => waiting.map(({ oldDetails }) => oldDetails)),
      ];
    };
    const lines = async () =>
      new Map((await list(it)).requests.map(({ ref: its, oldDetails }) => [its, oldDetails]));
    expect(await shown()).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    // Somebody saved others since, or a job was cut off while it handed them over.
    for (const version of [7, undefined]) {
      await it.folderDetails.noteVersion(ZOE, version);
      expect(await shown()).toEqual([
        [behind, behind],
        [behind, behind],
      ]);
      const now = await lines();
      for (const digit of ['b', 'c', 'd']) {
        expect(now.get(ref(digit))).toEqual({ isCertain: false, isBehind: true });
      }
      // Nothing waits for it.
      expect(now.get(ref('e'))).toBeUndefined();
    }
    await it.folderDetails.noteVersion(ZOE, 1);
    expect((await lines()).get(ref('b'))).toBeUndefined();
  });

  it('are named when the tool set them aside after a move, until the company says that it is settled', async () => {
    const it = await ready();
    const details = {
      ...{ now: PRINTS, texts: [] },
      setAside: { line: 0, what: 'answer' as const, at: at(20) },
    };
    await store(it, {
      changed: [
        request('a', { state: 'answered', answer: 'set_aside', details }),
        request('b', { state: 'done', details }),
      ],
    });
    const lines = (await list(it)).requests.map(({ setAsideByMove }) => setAsideByMove);
    const aside = { kind: 'answer', at: at(20).toISOString() };
    expect(lines).toHaveLength(2);
    expect(lines).toEqual(expect.arrayContaining([aside, undefined]));
    expect(await one(it, 'a')).toMatchObject({ setAsideByMove: aside });
  });
});

describe('[timeline] one request', () => {
  it('has its line, what waits, and what experts want to see', async () => {
    const it = await ready();
    const [first, second] = [
      waits('a', { followUp: 'reminder', kind: 'reminder', text: 'Again.' }),
      waits('a', { text: 'Please delete my data.' }),
    ];
    const { to, byHandOnly: _, ...went } = second;
    await store(it, {
      changed: [
        request('a', {
          reminder: 'queued',
          theirRef: 'TICKET-7',
          bouncedTo: 'old@company-a.example.org',
          details: {
            now: PRINTS,
            texts: [
              { what: 'letter', text: 'print 1', with: PRINTS },
              { what: 'follow-up', followUp: 'reminder', text: 'print 2', with: { name: 'new' } },
            ],
          },
        }),
      ],
      waiting: [first, second],
      sent: [{ ...went, to, sentAt: at(2) }],
    });
    const answer = await one(it, 'a');
    const [line] = (await list(it)).requests;
    expect(answer).toMatchObject({ ...line });
    expect(answer.toDo).toBe('check-letter');
    expect(answer.timeline.map(({ kind }) => kind)).toEqual(['letter', 'note']);
    expect(answer.damagedLetters).toBe(0);
    expect(answer.expert).toEqual({
      state: 'sent',
      law: 'uk_gdpr',
      theirRef: 'TICKET-7',
      bouncedTo: 'old@company-a.example.org',
    });
    const hash = new NodeTextHash();
    const both = { ref: 'req-0000000a', company: 'Company a', law: UK_LAW };
    expect(answer.waiting).toEqual([
      {
        ...both,
        followUp: 'reminder',
        kind: 'reminder',
        to: first.to,
        subject: first.subject,
        text: 'Again.',
        byHandOnly: false,
        fingerprint: fingerprintOf(first, hash),
      },
      {
        ...both,
        kind: 'first-letter',
        to: second.to,
        subject: second.subject,
        text: second.text,
        byHandOnly: false,
        fingerprint: fingerprintOf(second, hash),
        wentAlready: { at: at(2).toISOString() },
        goesAgain: { at: at(2).toISOString() },
      },
    ]);
  });

  it('[isolation-rule-6] keeps the number of the company from helpers when it can be from a mail only for the owner', async () => {
    const it = await ready();
    const number = 'TICKET-7';
    const log = ['2026-12-20  Reply: received.', `2026-12-20  Their reference: ${number}.`];
    const notes = (answer: RequestAnswer) =>
      answer.timeline.flatMap((entry) => (entry.kind === 'note' ? [entry.text] : []));
    await store(it, {
      changed: ['a', 'b', 'c'].map((digit) => request(digit, { theirRef: number, log })),
    });
    for (const digit of ['a', 'b', 'c']) await addReply(it, digit, 'received');
    it.replies.makeForOwnerOnly(asReplyId('reply-a'));
    // Nobody can tell any more whether this one is only for the owner.
    it.replies.damage(asReplyId('reply-c'));
    for (const digit of ['a', 'b', 'c']) {
      const answer = await one(it, digit);
      expect(answer.expert.theirRef).toBe(number);
      expect(notes(answer)).toContain(`Their reference: ${number}.`);
    }
    for (const who of [viewer, manager]) {
      for (const digit of ['a', 'c']) {
        const answer = await it.ask(who, 'GET', page(`requests/req-0000000${digit}`));
        expect(answer.statusCode).toBe(200);
        expect(answer.body).not.toContain(number);
      }
      const other = await it.ask(who, 'GET', page('requests/req-0000000b'));
      expect(other.json<RequestAnswer>().expert.theirRef).toBe(number);
      expect(notes(other.json<RequestAnswer>())).toContain(`Their reference: ${number}.`);
    }
  });

  it('[sent-log] says that a letter did not go which the tool only counts as sent, and no list has it', async () => {
    const it = await ready();
    const { byHandOnly: _, ...first } = waits('a');
    const letter = { to: 'new@company-a.example.org', subject: first.subject, text: 'Once more.' };
    await store(it, {
      changed: [
        request('a', {
          state: 'acknowledged',
          log: [
            '2026-12-02  Sent. They have until 2026-12-31.',
            '2026-12-03  Reply: moved.',
            '2026-12-20  Sent. They have until 2026-12-31.',
            '2026-12-20  Reply: received.',
          ],
          notSent: { line: 2, at: at(20), letter },
        }),
      ],
      sent: [{ ...first, sentAt: at(2) }],
    });
    const answer = await one(it, 'a');
    expect(answer.notSent).toEqual({ at: at(20).toISOString(), letter });
    expect(answer.timeline.filter(({ kind }) => kind === 'letter')).toHaveLength(1);
    expect(answer.timeline).toContainEqual({
      ...{ kind: 'letter-not-sent', at: at(20).toISOString(), to: letter.to },
    });
    const notes = answer.timeline.flatMap((entry) => (entry.kind === 'note' ? [entry.text] : []));
    expect(notes.filter((text) => text.startsWith('Sent.'))).toHaveLength(1);
    const went = await get<AnswerOf<typeof ROUTES.sentLetters>>(it, 'letters/sent');
    expect(went).toMatchObject({ total: 1, sent: [{ ref: ref('a') }] });
    expect(JSON.stringify(went)).not.toContain(letter.to);
    expect(await one(it, 'a', viewer)).toMatchObject({ notSent: { letter } });
  });

  it('says that a letter went already, also when it went to another address', async () => {
    const it = await ready();
    const { to: _, byHandOnly: __, ...went } = waits('a');
    await store(it, {
      changed: [request('a', { lastLetterId: '<1@example.org>' })],
      waiting: [waits('a')],
      sent: [{ ...went, to: 'other@company-a.example.org' }],
    });
    const [letter] = (await one(it, 'a')).waiting;
    expect(letter?.kind).toBe('first-letter');
    // They get the same text twice, wherever it went.
    expect(letter?.wentAlready).toEqual({ at: undefined });
  });
});

describe('[failure-contract] stored requests that are damaged', () => {
  it('are counted and left out, and the others are there', async () => {
    const it = await ready();
    await store(it, { changed: [request('a'), request('b')] });
    it.requests.damage(ZOE, 'request', ref('a'));
    expect(await overview(it)).toMatchObject({ damaged: 1, counts: { waiting_on_broker: 1 } });
    expect(await list(it)).toMatchObject({ damaged: 1, total: 1, requests: [{ ref: ref('b') }] });

    const refused = await it.ask(owner, 'GET', page('requests/req-0000000a'));
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ reason: 'unreadable' });
    expect((await one(it, 'b')).ref).toBe(ref('b'));
  });

  it('are in the log once, with no word of what is stored, and again after a repair', async () => {
    const it = await ready();
    await store(it, { changed: [request('a')], waiting: [waits('a')] });
    const errors = () => it.logger.entries.filter(({ level }) => level === 'error');
    it.requests.damage(ZOE, 'request', ref('a'));
    for (let time = 0; time < 3; time += 1) await list(it);
    expect(errors()).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('cannot be read') as string,
        fields: { personId: ZOE, damaged: 1, column: 'request_view.reminder' },
      }),
    ]);
    await store(it, { changed: [request('a')], waiting: [waits('a')] });
    await list(it);
    it.requests.damage(ZOE, 'request', ref('a'));
    await list(it);
    expect(errors()).toHaveLength(2);
    for (const personal of ['Company a', 'example.org', 'delete my data']) {
      expect(it.logger.contains(personal), personal).toBe(false);
    }
  });

  it('are counted for the letters of a request', async () => {
    const it = await ready();
    const { byHandOnly: _, ...went } = waits('a');
    await store(it, { changed: [request('a')], waiting: [waits('a')], sent: [went] });
    it.requests.damage(ZOE, 'waiting', ref('a')).damage(ZOE, 'sent', ref('a'));
    const answer = await one(it, 'a');
    expect([answer.damagedLetters, answer.waiting]).toEqual([2, []]);
    expect(answer.timeline.map(({ kind }) => kind)).toEqual(['note']);
    expect(it.logger.contains('letter.kind')).toBe(true);
  });
});

describe('[dashboard] replies that are damaged', () => {
  it('are counted wherever there are numbers, and their request waits for somebody', async () => {
    const it = await ready();
    await store(it, { changed: [request('a'), request('b')] });
    await addReply(it, 'a', 'unclear');
    await addReply(it, 'b', 'unclear');
    it.replies.damage(asReplyId('reply-a'));
    const whole = await overview(it);
    expect(whole).toMatchObject({ damagedReplies: 1, damaged: 0, counts: { needs_you: 2 } });
    expect(whole.toDo.map(({ ref, toDo }) => [ref, toDo])).toEqual([
      [ref('b'), 'read-reply'],
      [ref('a'), 'reply-damaged'],
    ]);
    expect(await list(it)).toMatchObject({ damagedReplies: 1, damaged: 0, total: 2 });
    expect(await one(it, 'a')).toMatchObject({
      toDo: 'reply-damaged',
      damagedReplies: 1,
      damagedToRead: ['reply-a'],
    });
    expect(await one(it, 'b')).toMatchObject({
      toDo: 'read-reply',
      damagedReplies: 0,
      damagedToRead: [],
    });
  });

  it('are still counted once somebody has looked in the mailbox, and wait for nobody', async () => {
    const it = await ready();
    await store(it, { changed: [request('a')] });
    await addReply(it, 'a', 'unclear');
    it.replies.damage(asReplyId('reply-a'));
    // It cannot be given back, and is marked all the same. The page counts on that.
    const marked = await it.ask(owner, 'POST', page('replies/reply-a/read'));
    expect(marked.json()).toMatchObject({ statusCode: 409, reason: 'unreadable' });
    const now = await one(it, 'a');
    expect([now.toDo, now.damagedReplies, now.damagedToRead]).toEqual([undefined, 1, []]);
  });

  it('hide nothing else that waits, and are still counted, with one number everywhere', async () => {
    const it = await ready();
    const names = ['a', 'b', 'c', 'd'] as const;
    await store(it, {
      changed: [
        request('a', { state: 'refused' }),
        request('b', { state: 'refused' }),
        request('c', { state: 'made_up' }),
        request('d'),
      ],
      waiting: [waits('a', { kind: 'final-notice' })],
    });
    // The last one belongs to a request that is not there.
    for (const name of [...names, 'e']) {
      await addReply(it, name, 'unclear');
      it.replies.damage(asReplyId(`reply-${name}`));
    }
    const whole = await overview(it);
    expect(whole.toDo.map(({ ref, toDo }) => [ref, toDo])).toEqual([
      [ref('a'), 'check-letter'],
      [ref('d'), 'reply-damaged'],
      [ref('c'), 'look'],
      [ref('b'), 'complain'],
    ]);
    expect(whole).toMatchObject({
      damagedReplies: 5,
      counts: { needs_you: 1, needs_escalation: 2 },
      unknown: 1,
    });
    for (const name of names) expect((await one(it, name)).damagedReplies, name).toBe(1);
    const person = await it.ask(owner, 'GET', `/api/people/${ZOE}`);
    expect(person.json()).toMatchObject({ needsYou: 1 });
  });
});

describe('[job-cycle] what the app did for a person', () => {
  const lettersReady = (it: World, jobId: string, payload: EventPayload<'letters_ready'>) =>
    it.events.add(
      {
        ...newEvent('letters_ready', ZOE, at(6), payload),
        id: asEventId(jobId),
        jobId: asJobId(jobId),
      },
      [],
    );

  it('names the letters that a job wrote, and claims nothing when none is known', async () => {
    const it = await ready();
    it.events.addPerson(ZOE);
    await job(it, 'prepare', 1, done(1));
    await lettersReady(it, await job(it, 'prepare', 2, done(2)), { firstLetters: [ref('a')] });
    const several = { firstLetters: [ref('a'), ref('b')], answers: [ref('c')] };
    await lettersReady(it, await job(it, 'prepare', 3, done(3)), several);
    expect((await runs(it)).map(({ outcome }) => outcome)).toEqual([
      '3 new letters were written.',
      '1 new letter was written.',
      'Unlisted has looked which letters to write.',
    ]);
  });

  type Letter = Partial<SendingLetter> & Pick<SendingLetter, 'state'>;
  const storedSending = (letters: readonly Letter[]): StoredSending => ({
    id: asSendId('send-1'),
    personId: ZOE,
    letters: letters.map((one) => ({
      ref: ref('a'),
      kind: 'first-letter',
      brokerName: 'Company a',
      part: 'send',
      fingerprint: 'made-up',
      ...one,
    })),
    listVersion: '1',
    profileVersion: 1,
    consent: 'made-up',
    mailbox: 'made-up',
    sendAllTheSame: false,
    approvedBy: owner.accountId,
    approvedAt: at(3),
    fingerprint: 'made-up',
    jobId: asJobId('job-1'),
    beganAt: at(3),
    tries: letters.length,
    isOneMore: false,
    ended: { at: at(4), mayHaveGone: 'none' },
  });
  const outcomeOf = async (letters: readonly Letter[] | 'unreadable' | undefined) => {
    const it = await ready();
    const id = asJobId(await job(it, 'send_approved', 3, done(4)));
    it.sendings.findByJob = (personId, jobId) => {
      expect([personId, jobId]).toEqual([ZOE, id]);
      if (letters === 'unreadable') {
        return Promise.reject(new UnreadableSendingError(ZOE, 'sending.began_at'));
      }
      return Promise.resolve(letters && storedSending(letters));
    };
    return (await runs(it))[0]?.outcome;
  };

  it('says what came of the letters of a send', async () => {
    const went = { state: 'went' } as const;
    expect(await outcomeOf([went])).toBe('1 letter went.');
    expect(await outcomeOf([went, went, { state: 'set-aside', part: 'set-aside' }])).toBe(
      '2 letters went.',
    );
    expect(await outcomeOf([{ state: 'refused' }, { state: 'refused-when-asked' }])).toBe(
      'No letter went. 2 letters did not go.',
    );
    expect(
      await outcomeOf([
        went,
        went,
        { state: 'not-delivered' },
        { state: 'doubtful' },
        { state: 'waits' },
        { state: 'open' },
      ]),
    ).toBe(
      '2 letters went. 2 letters could not be delivered. 1 letter had no turn. ' +
        'Unlisted cannot tell whether 1 letter went.',
    );
    // Somebody said that these went, or did not. Unlisted itself does not know.
    expect(
      await outcomeOf([
        { state: 'went', said: 'count-as-sent' },
        { state: 'waits', said: 'did-not-go' },
        { state: 'to-mark', said: 'went' },
      ]),
    ).toBe('Unlisted cannot tell whether 3 letters went.');
  });

  it('claims nothing of a send about which nothing is known', async () => {
    const nothing = 'Sending has ended. The letters say what became of each.';
    expect(await outcomeOf(undefined)).toBe(nothing);
    expect(await outcomeOf('unreadable')).toBe(nothing);
    expect(await outcomeOf([])).toBe(nothing);
  });

  it('is the newest first, with a sentence for what has ended', async () => {
    const it = await ready();
    await job(it, 'read_replies', 3, failed(4, 'wrong-password'));
    await job(it, 'prepare', 5, done(6));
    await job(it, 'chase', 7);
    const [waiting, prepared, refused] = await runs(it);
    expect(waiting).toMatchObject({ kind: 'chase', state: 'queued', at: at(7).toISOString() });
    expect(waiting?.outcome).toBeUndefined();
    expect(prepared).toMatchObject({ state: 'done', at: at(6).toISOString() });
    expect(prepared?.outcome).toBe('Unlisted has looked which letters to write.');
    expect(refused).toMatchObject({
      state: 'failed',
      at: at(4).toISOString(),
      outcome: expect.stringContaining('The mailbox did not accept the password.') as string,
      problemCode: 'MAILBOX-02',
    });
  });

  it('[schedule] asks nobody to start again what the app began by itself', async () => {
    const it = await ready();
    await job(it, 'read_replies', 3, failed(4, 'mailbox-not-read'), { origin: 'schedule' });
    const [round] = await runs(it);
    expect(round?.outcome).toContain('Unlisted tries again with its next daily round.');
  });

  it.each([
    ['place', 'unknown-place', 'run the newer version again, or choose another'],
    ['law in a request', 'unknown-law', 'Choosing another place in the details does not help'],
  ] as const)('says what helps when this version does not know the %s', async (_, why, words) => {
    const it = await ready();
    await job(it, 'read_replies', 3, failed(4, why));
    const [refused] = await runs(it);
    expect(refused).toMatchObject({
      outcome: expect.stringContaining(words) as string,
      problemCode: 'JOB-09',
    });
  });

  it('is no more than 100', async () => {
    const it = await ready();
    for (let count = 0; count < 103; count += 1) await job(it, 'act', 1 + (count % 28));
    expect(await runs(it)).toHaveLength(100);
  });
});
