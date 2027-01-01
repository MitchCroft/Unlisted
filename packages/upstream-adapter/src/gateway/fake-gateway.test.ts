import { asPersonId, type RequestRef, type ShownLetter, type UpstreamRecord } from '@unlisted/core';
import {
  EVERY_BROKER,
  FakeClock,
  FakeKnownPeople,
  FakePersonFolders,
  FakeUpstreamGateway,
  HELD,
  heldUntil,
  NEVER_STOPS,
  type FakeBroker,
} from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { EVERY_JOB, isMailMethod, MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import { endingConsent } from './ending-consent.test-helper.js';
import {
  BROKER_WRITES,
  describeGatewayContract,
  requestIn,
  twoLetters,
  UNKNOWN_PLACE,
  type GatewayHarness,
} from './gateway-contract.js';

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const newPerson = asPersonId('22222222-2222-4222-8222-222222222222');
const personWithoutFolder = asPersonId('33333333-3333-4333-8333-333333333333');

const KIND = {
  'an ID': 'wants_id',
  'their form': 'use_form',
  'another address': 'moved',
} as const;

/** What upstream makes of each text. */
const READ_AS: readonly (readonly [text: string, kind: string])[] = [
  [BROKER_WRITES['asks for an ID'], 'wants_id'],
  [BROKER_WRITES['asks for its form'], 'use_form'],
  [BROKER_WRITES['says it is deleted'], 'done'],
  [BROKER_WRITES['has received it'], 'received'],
];

const listed = (name: string, more: Partial<FakeBroker>): FakeBroker => ({
  key: `list-${name}`,
  name: `Listed ${name}`,
  ...more,
});
const BROKER_LIST: readonly FakeBroker[] = [
  listed('Charlie', { email: 'privacy@charlie.example.org', peopleSearch: true }),
  listed('Delta', { email: 'privacy@delta.example.org', peopleSearch: true }),
  listed('Echo', { form: 'https://echo.example.org', peopleSearch: true }),
  listed('Foxtrot', { email: 'privacy@foxtrot.example.org' }),
  listed('Golf', { form: 'https://golf.example.org' }),
  listed('Hotel', { form: 'https://hotel.example.org' }),
  listed('India', { email: 'privacy@india.example.org', workContacts: true }),
  listed('Juliett', { email: 'privacy@juliett.example.org', workContacts: true }),
];

interface FakeHarness extends GatewayHarness {
  readonly gateway: FakeUpstreamGateway;
}

async function createHarness(): Promise<FakeHarness> {
  const folders = new FakePersonFolders(
    new FakeKnownPeople().add(person, newPerson, personWithoutFolder),
  );
  await folders.setUp();
  await folders.create(person);
  await folders.create(newPerson);
  const clock = new FakeClock();
  const { people, consentEndsAfter } = endingConsent([person, newPerson], () => {
    return gateway.delivered.length;
  });
  const gateway = new FakeUpstreamGateway(folders, clock, people);
  gateway.classify = (text) => READ_AS.find(([words]) => text.includes(words))?.[1] ?? 'unclear';
  gateway.brokers = [
    {
      key: 'a',
      name: 'Alpha Synthetic',
      email: 'privacy@alpha.example.org',
      form: 'https://alpha.example.org',
    },
    { key: 'b', name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' },
  ];
  await gateway.setProfile(
    person,
    {
      name: 'Zoë Example',
      email: 'zoe@example.org',
      place: 'australia',
    },
    NEVER_STOPS,
  );
  const receive = async (ref: RequestRef, kind: string): Promise<void> => {
    gateway.receive(person, { ref, kind });
    await gateway.readReplies(person, MAILBOX, HELD);
  };
  return {
    gateway,
    person,
    newPerson,
    personWithoutFolder,
    loseFolder: () => {
      folders.lose(person);
    },
    // There is no disk behind the fake.
    hasFolder: () => false,
    writeLetters: async () => {
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      );
    },
    letterWent: async (ref) => {
      const { waiting, requests } = await gateway.readRecord(person);
      const letter = waiting.find((each) => each.ref === ref && each.followUp === undefined);
      const { formText = '' } = requests.find((each) => each.ref === ref) ?? {};
      const shown: ShownLetter = letter ?? { ref, formText };
      await gateway.markSent(person, shown, NEVER_STOPS);
    },
    brokerAsksFor: (what, ref) => receive(ref, KIND[what]),
    whileNextJobRuns: (doThis) => {
      gateway.whileRunning = () => {
        gateway.whileRunning = undefined;
        doThis();
      };
    },
    addBroker: (name) => {
      const domain = `${name.toLowerCase().replaceAll(' ', '-')}.example.org`;
      gateway.brokers = [...gateway.brokers, { key: name, name, email: `privacy@${domain}` }];
      return Promise.resolve();
    },
    publishBrokerList: () => {
      gateway.brokers = [...gateway.brokers, ...BROKER_LIST];
    },
    isPeopleSearch: (brokerKey) =>
      gateway.brokers.some(({ key, peopleSearch }) => key === brokerKey && peopleSearch),
    sellersOfWorkContacts: () =>
      new Set(gateway.brokers.filter(({ workContacts }) => workContacts).map(({ key }) => key)),
    chosePlaceOfNewerVersion: async () => {
      const { knowsPlace } = gateway;
      gateway.knowsPlace = () => true;
      const details = { name: 'Zoë Example', email: 'zoe@example.org', place: UNKNOWN_PLACE };
      await gateway.setProfile(person, details, NEVER_STOPS);
      gateway.knowsPlace = knowsPlace;
    },
    lawOfNewerVersion: (ref) => {
      gateway.unknownLaws.add(ref);
      return () => {
        gateway.unknownLaws.delete(ref);
      };
    },
    waitingTimeIsOver: () => {
      clock.advanceMs(40 * 24 * 60 * 60 * 1000);
    },
    sendAll: async () => {
      const before = gateway.delivered.length;
      const { waiting } = await gateway.readRecord(person);
      const what = { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
      await gateway.sendQueued(person, MAILBOX, what, HELD);
      return gateway.delivered.slice(before).map(({ letter }) => letter.to);
    },
    mailbox: () => MAILBOX,
    mailFails: (how) => {
      gateway.mailProblem = how;
      return Promise.resolve();
    },
    mailServerRefuses: (containing) => {
      gateway.refusesAddress = (to) => to.includes(containing);
      return Promise.resolve();
    },
    mailServerRefusesSender: () => {
      gateway.refusesSender = true;
      return Promise.resolve();
    },
    mailServerIsWell: () => {
      gateway.refusesSender = false;
      gateway.refusesAddress = () => false;
      return Promise.resolve();
    },
    consentEndsAfter,
    delivered: () => gateway.delivered.map(({ letter }) => letter.to),
    brokerWrites: (kind, ref) => {
      gateway.receive(person, { ref, kind });
    },
    brokerSpoilsRecord: () => {
      gateway.mailProblem = 'record-put-back';
      return Promise.resolve(() => {
        gateway.mailProblem = undefined;
      });
    },
  };
}

describe('[contract-tests] the fake gateway', () => {
  describeGatewayContract(createHarness);

  it.each(EVERY_JOB)('does nothing in %s when it was told to stop before', async (method, call) => {
    const harness = await createHarness();
    const { gateway } = harness;
    await harness.writeLetters();
    const before = await gateway.readRecord(person);
    const stopped = call(gateway, person, heldUntil(AbortSignal.abort()));
    if (isMailMethod(method)) {
      expect(await stopped).toMatchObject({ stopped: 'interrupted' });
    } else {
      await expect(stopped).rejects.toMatchObject({ problem: 'not-finished' });
    }
    expect(await gateway.readRecord(person)).toEqual(before);
    expect(gateway.delivered).toEqual([]);
  });

  it('sends what was approved, and nothing if it changed since', async () => {
    const { gateway, ...harness } = await createHarness();
    const [first, second] = await twoLetters({ gateway, ...harness });
    const options = {
      approved: [first, second],
      acceptFirstLetterWarning: true,
      chosen: EVERY_BROKER,
    };

    await gateway.setProfile(
      person,
      { name: 'Zoë', email: 'zoe@example.org', place: 'australia' },
      NEVER_STOPS,
    );
    expect(await gateway.sendQueued(person, MAILBOX, options, HELD)).toMatchObject({
      sent: [],
      stopped: 'letters-changed',
    });
    expect(gateway.delivered).toEqual([]);

    const { waiting } = await gateway.readRecord(person);
    const result = await gateway.sendQueued(
      person,
      MAILBOX,
      {
        ...options,
        approved: waiting,
        limit: 1,
      },
      HELD,
    );
    expect(result).toEqual({
      sent: [{ ref: first.ref }],
      bounced: [],
      doubtfulBounces: [],
      refused: [],
      heldForConsent: 0,
      mayHaveGone: 'none',
    });
    expect(gateway.delivered).toEqual([{ personId: person, letter: waiting[0] }]);
    expect((await gateway.readRecord(person)).waiting).toEqual([waiting[1]]);
  });

  it('takes the same letters as approved, whatever the order of them and of their fields', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const letters = await twoLetters(harness);
    const approved = letters
      .map((letter) => Object.fromEntries(Object.entries(letter).reverse()) as typeof letter)
      .reverse();
    expect(JSON.stringify(approved)).not.toBe(JSON.stringify(letters.slice().reverse()));
    expect(
      await gateway.sendQueued(
        person,
        MAILBOX,
        { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
        HELD,
      ),
    ).toMatchObject({ sent: letters.map(({ ref }) => ({ ref })) });
  });

  it.each(['one', 'any'] as const)(
    'can be cut off after a letter went, and says that %s may have gone',
    async (mayHaveGone) => {
      const harness = await createHarness();
      const { gateway } = harness;
      const approved = await twoLetters(harness);
      gateway.cutOff = mayHaveGone;
      expect(
        await gateway.sendQueued(
          person,
          MAILBOX,
          { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
          HELD,
        ),
      ).toEqual({
        sent: [],
        bounced: [],
        doubtfulBounces: [],
        refused: [],
        heldForConsent: 0,
        stopped: 'interrupted',
        mayHaveGone,
        ...(mayHaveGone === 'one' ? { stoppedAt: { ref: approved[0].ref } } : {}),
      });
      expect(gateway.delivered).toHaveLength(1);
      expect((await gateway.readRecord(person)).waiting).toEqual(approved);
    },
  );

  it('counts a letter to a new address as sent when another reply comes first, as upstream does', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const [first, second] = await twoLetters(harness);
    await harness.letterWent(first.ref);
    gateway.receive(person, { ref: first.ref, kind: 'moved' });
    gateway.receive(person, { ref: first.ref, kind: 'received' });
    // Nothing went for this one, so upstream does not look for its mail.
    gateway.receive(person, { ref: second.ref, kind: 'received' });
    expect(await gateway.readReplies(person, MAILBOX, HELD)).toMatchObject({
      replies: [{ kind: 'moved' }, { kind: 'received' }],
      takenAsSent: [first.ref],
    });
    expect((await gateway.readRecord(person)).waiting).toEqual([second]);
    expect(await requestIn(harness, first.ref)).toMatchObject({
      state: 'acknowledged',
      sentLetter: { text: first.text },
    });
  });

  it('keeps the first time that a letter went, and an answer that waits when a reply says nothing new', async () => {
    const clock = new FakeClock();
    const gateway = new FakeUpstreamGateway(undefined, clock);
    const profile = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };
    await gateway.setProfile(person, profile, NEVER_STOPS);
    await gateway.prepare(
      person,
      { brokers: 'people-search', workContacts: false, mayHaveGone: [] },
      NEVER_STOPS,
    );
    const letter = (await gateway.readRecord(person)).waiting[0];
    if (letter === undefined) throw new Error('Expected a letter');
    const { ref } = letter;
    const read = async (...kinds: string[]): Promise<UpstreamRecord> => {
      for (const kind of kinds) gateway.receive(person, { ref, kind });
      await gateway.readReplies(person, MAILBOX, HELD);
      return gateway.readRecord(person);
    };
    const went = clock.now();
    await gateway.markSent(person, letter, NEVER_STOPS);
    clock.advanceMs(1_000);
    const moved = await read('moved');
    expect(moved.requests).toMatchObject([{ state: 'draft', sentAt: went }]);
    const [again] = moved.waiting;
    if (again === undefined) throw new Error('Expected it again');
    await gateway.markSent(person, again, NEVER_STOPS);
    const { requests, waiting } = await read('wants_id', 'received');
    expect(requests).toMatchObject([{ sentAt: went }]);
    expect(waiting).toMatchObject([{ ref, kind: 'answer' }]);
  });

  it('does not record a pasted reply to a letter that still waits, and does not set aside one that went before', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const [first] = await twoLetters(harness);
    expect(
      await gateway.addReply(person, { ref: first.ref, text: 'Thank you.' }, NEVER_STOPS),
    ).toEqual({
      recorded: false,
      because: 'still-waits',
      ref: first.ref,
    });
    expect((await requestIn(harness, first.ref)).state).toBe('draft');
    await harness.letterWent(first.ref);
    await harness.brokerAsksFor('another address', first.ref);
    const [again] = (await gateway.readRecord(person)).waiting;
    if (again === undefined) throw new Error('Expected it again');
    await expect(gateway.setAside(person, again, NEVER_STOPS)).rejects.toMatchObject({
      problem: 'refused',
    });
  });

  it('can be told to fail, and never keeps the password', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const approved = await twoLetters(harness);
    gateway.mailProblem = 'server-unreachable';
    expect(
      await gateway.sendQueued(
        person,
        MAILBOX,
        { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
        HELD,
      ),
    ).toMatchObject({ sent: [], stopped: 'server-unreachable', mayHaveGone: 'none' });
    expect(await gateway.readReplies(person, MAILBOX, HELD)).toMatchObject({
      replies: [],
      stopped: 'server-unreachable',
    });
    expect((await gateway.readRecord(person)).waiting).toEqual(approved);
    expect(JSON.stringify(gateway.calls)).not.toContain(MARKER_PASSWORD);
    expect(gateway.calls.at(-1)).toEqual({ method: 'readRecord', personId: person });
  });

  it('sets aside a first letter with its broker, and an answer without its request', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const [first, second] = await twoLetters(harness);
    await gateway.setAside(person, second, NEVER_STOPS);
    await harness.writeLetters();
    expect((await gateway.readRecord(person)).requests.map(({ ref }) => ref)).toEqual([first.ref]);

    await harness.letterWent(first.ref);
    await harness.brokerAsksFor('an ID', first.ref);
    const [answer] = (await gateway.readRecord(person)).waiting;
    if (answer === undefined) throw new Error('Expected an answer');
    await gateway.setAside(person, answer, NEVER_STOPS);
    const { waiting, requests } = await gateway.readRecord(person);
    expect(waiting).toEqual([]);
    expect(requests).toMatchObject([{ ref: first.ref, state: 'answered' }]);
  });

  it('writes to people-search brokers only when asked to, and lists a form that waits', async () => {
    const { gateway } = await createHarness();
    gateway.brokers = [
      ...gateway.brokers,
      {
        key: 'c',
        name: 'Charlie Synthetic',
        form: 'https://charlie.example.org',
        peopleSearch: true,
      },
    ];
    expect(
      await gateway.prepare(
        person,
        { brokers: 'people-search', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      ),
    ).toEqual({
      letters: 0,
      forms: 1,
      reminders: 0,
      takenOut: 0,
      notTakenOut: [],
    });
    const [form, ...more] = await gateway.listForms(person, NEVER_STOPS);
    expect(more).toEqual([]);
    expect(form).toMatchObject({
      brokerName: 'Charlie Synthetic',
      page: 'https://charlie.example.org',
      enter: { name: 'Zoë Example', email: 'zoe@example.org' },
    });
    if (form === undefined) throw new Error('Expected a form');
    await gateway.reportForm(person, form.ref, 'demands-id', NEVER_STOPS);
    expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
    expect(
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 1 },
        NEVER_STOPS,
      ),
    ).toMatchObject({
      letters: 1,
      forms: 0,
    });
  });

  it('reads a pasted reply as the test says, or asks which request it answers', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const [first] = await twoLetters(harness);
    await harness.letterWent(first.ref);
    gateway.classify = (text) => (text.includes('deleted') ? 'done' : 'unclear');
    // As upstream does, it goes by the name of the company, and has none to offer without it.
    for (const [text, mayAnswer] of [
      ['We deleted it.', []],
      ['We at Alpha Synthetic deleted it.', [first.ref]],
    ] as const) {
      expect(await gateway.addReply(person, { text }, NEVER_STOPS)).toEqual({
        recorded: false,
        because: 'which-request',
        mayAnswer,
      });
    }
    expect(
      await gateway.addReply(person, { text: 'We deleted it.', ref: first.ref }, NEVER_STOPS),
    ).toEqual({
      recorded: true,
      reply: { ref: first.ref, kind: 'done' },
    });
    expect((await gateway.readRecord(person)).requests[0]).toMatchObject({ state: 'done' });
  });

  it('keeps people apart, and needs no folders when a test has none', async () => {
    const gateway = new FakeUpstreamGateway();
    const profile = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };
    await gateway.setProfile(person, profile, NEVER_STOPS);
    await gateway.setProfile(newPerson, profile, NEVER_STOPS);
    await gateway.prepare(
      person,
      { brokers: 'all', workContacts: false, mayHaveGone: [] },
      NEVER_STOPS,
    );
    expect((await gateway.readRecord(person)).waiting.length).toBeGreaterThan(0);
    expect((await gateway.readRecord(newPerson)).waiting).toEqual([]);
  });
});
