import { asPersonId, type RequestRef } from '@unlisted/core';
import { FakeKnownPeople, FakePersonFolders, FakeUpstreamGateway } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { MAILBOX, MARKER_PASSWORD } from './every-method.test-helper.js';
import { describeGatewayContract, twoLetters, type GatewayHarness } from './gateway-contract.js';

const person = asPersonId('11111111-1111-4111-8111-111111111111');
const newPerson = asPersonId('22222222-2222-4222-8222-222222222222');
const personWithoutFolder = asPersonId('33333333-3333-4333-8333-333333333333');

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
  const gateway = new FakeUpstreamGateway(folders);
  gateway.brokers = [
    {
      key: 'a',
      name: 'Alpha Synthetic',
      email: 'privacy@alpha.example.org',
      form: 'https://alpha.example.org',
    },
    { key: 'b', name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' },
  ];
  await gateway.setProfile(person, {
    name: 'Zoë Example',
    email: 'zoe@example.org',
    place: 'australia',
  });
  const receive = async (ref: RequestRef, kind: string): Promise<void> => {
    gateway.receive(person, { ref, kind });
    await gateway.readReplies(person, MAILBOX);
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
      await gateway.prepare(person, { brokers: 'all' });
    },
    letterWent: (ref) => gateway.markSent(person, { ref }),
    brokerAsksFor: (what, ref) => receive(ref, what === 'an ID' ? 'wants_id' : 'use_form'),
  };
}

describe('[contract-tests] the fake gateway', () => {
  describeGatewayContract(createHarness);

  it('sends what was approved, and nothing if it changed since', async () => {
    const { gateway, ...harness } = await createHarness();
    const [first, second] = await twoLetters({ gateway, ...harness });
    const options = { approved: [first, second], acceptFirstLetterWarning: true };

    await gateway.setProfile(person, { name: 'Zoë', email: 'zoe@example.org', place: 'australia' });
    expect(await gateway.sendQueued(person, MAILBOX, options)).toMatchObject({
      sent: [],
      stopped: 'letters-changed',
    });
    expect(gateway.delivered).toEqual([]);

    const { waiting } = await gateway.readRecord(person);
    const result = await gateway.sendQueued(person, MAILBOX, {
      ...options,
      approved: waiting,
      limit: 1,
    });
    expect(result).toEqual({
      sent: [{ ref: first.ref }],
      bounced: [],
      refused: [],
      heldForConsent: 0,
      oneLetterMayHaveGone: false,
    });
    expect(gateway.delivered).toEqual([{ personId: person, letter: waiting[0] }]);
    expect((await gateway.readRecord(person)).waiting).toEqual([waiting[1]]);
  });

  it('holds first letters without consent, and still sends an answer', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const [first] = await twoLetters(harness);
    await harness.letterWent(first.ref);
    await harness.brokerAsksFor('an ID', first.ref);
    const { waiting } = await gateway.readRecord(person);
    expect(
      await gateway.sendQueued(person, MAILBOX, {
        approved: waiting,
        acceptFirstLetterWarning: false,
      }),
    ).toMatchObject({
      sent: [{ ref: first.ref, followUp: 'answer-wants_id' }],
      heldForConsent: 1,
    });
  });

  it('can be told to fail, and never keeps the password', async () => {
    const harness = await createHarness();
    const { gateway } = harness;
    const approved = await twoLetters(harness);
    gateway.mailProblem = 'server-unreachable';
    expect(
      await gateway.sendQueued(person, MAILBOX, { approved, acceptFirstLetterWarning: true }),
    ).toMatchObject({ sent: [], stopped: 'server-unreachable', oneLetterMayHaveGone: true });
    expect(await gateway.readReplies(person, MAILBOX)).toMatchObject({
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
    await gateway.setAside(person, second);
    await harness.writeLetters();
    expect((await gateway.readRecord(person)).requests.map(({ ref }) => ref)).toEqual([first.ref]);

    await harness.letterWent(first.ref);
    await harness.brokerAsksFor('an ID', first.ref);
    const [answer] = (await gateway.readRecord(person)).waiting;
    if (answer === undefined) throw new Error('Expected an answer');
    await gateway.setAside(person, answer);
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
    expect(await gateway.prepare(person, { brokers: 'people-search' })).toEqual({
      letters: 0,
      forms: 1,
      reminders: 0,
    });
    const [form, ...more] = await gateway.listForms(person);
    expect(more).toEqual([]);
    expect(form).toMatchObject({
      brokerName: 'Charlie Synthetic',
      page: 'https://charlie.example.org',
      enter: { name: 'Zoë Example', email: 'zoe@example.org' },
    });
    if (form === undefined) throw new Error('Expected a form');
    await gateway.reportForm(person, form.ref, 'demands-id');
    expect(await gateway.listForms(person)).toEqual([]);
    expect(await gateway.prepare(person, { brokers: 'all', letters: 1 })).toMatchObject({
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
    expect(await gateway.addReply(person, { text: 'We deleted it.' })).toEqual({
      recorded: false,
      mayAnswer: [first.ref],
    });
    expect(await gateway.addReply(person, { text: 'We deleted it.', ref: first.ref })).toEqual({
      recorded: true,
      reply: { ref: first.ref, kind: 'done' },
    });
    expect((await gateway.readRecord(person)).requests[0]).toMatchObject({ state: 'done' });
  });

  it('keeps people apart, and needs no folders when a test has none', async () => {
    const gateway = new FakeUpstreamGateway();
    const profile = { name: 'Zoë', email: 'zoe@example.org', place: 'australia' };
    await gateway.setProfile(person, profile);
    await gateway.setProfile(newPerson, profile);
    await gateway.prepare(person, { brokers: 'all' });
    expect((await gateway.readRecord(person)).waiting.length).toBeGreaterThan(0);
    expect((await gateway.readRecord(newPerson)).waiting).toEqual([]);
  });
});
