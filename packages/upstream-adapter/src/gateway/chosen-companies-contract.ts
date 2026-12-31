import type {
  ChosenCompanies,
  PersonId,
  PersonProfile,
  UpstreamRequest,
  WaitingLetter,
} from '@unlisted/core';
import { EVERY_BROKER, HELD, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  requestIn,
  twoLetters,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const UK: PersonProfile = { name: 'Zoë Example', email: 'zoe@example.org', place: 'uk' };
const AUSTRALIA: PersonProfile = { ...UK, place: 'australia' };

const FEWEST: ChosenCompanies = { brokers: 'people-search', workContacts: false };
const WITH_SELLERS: ChosenCompanies = { brokers: 'all', workContacts: true };
const NOTHING = { letters: 0, forms: 0, reminders: 0, takenOut: 0 };
/** Enough to see letters and forms go again. Each one that is taken out takes some tenths of a second. */
const A_FEW = { letters: 12, forms: 4 };

const isWaiting = ({ state, sentAt }: UpstreamRequest): boolean =>
  state === 'draft' && sentAt === undefined;
const companiesOf = (requests: readonly UpstreamRequest[]): string[] =>
  requests.map(({ brokerKey }) => brokerKey).sort();

/** Upstream works on one person at a time, and so does this. */
const requestsOf = async (
  { gateway }: GatewayHarness,
  personId: PersonId,
): Promise<readonly UpstreamRequest[]> => (await gateway.readRecord(personId)).requests;

/** Chooses all brokers, and gives the requests to those that the test made and not the list. */
async function requestsOfTheirOwn(harness: GatewayHarness): Promise<readonly UpstreamRequest[]> {
  const { gateway, person } = harness;
  await gateway.prepare(person, { ...EVERY_BROKER, forms: 0 }, NEVER_STOPS);
  const requests = await requestsOf(harness, person);
  return requests.filter(({ brokerName }) => brokerName.includes('Synthetic'));
}

/** What somebody chose decides who is written to, each time that letters are prepared or sent. */
export function describeChosenCompaniesContract(create: CreateGatewayHarness): void {
  describe('[contract-tests] which companies get a letter', () => {
    it.for([
      ['stays in the same place', UK],
      ['moves', AUSTRALIA],
    ] as const)(
      'are sellers of work contact details only as long as they are chosen, when somebody %s',
      async ([, place], test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, newPerson, mailbox } = harness;
        harness.publishBrokerList();
        await gateway.setProfile(newPerson, UK, NEVER_STOPS);

        // All others are there first, so that only sellers are new after the switch.
        await gateway.prepare(newPerson, EVERY_BROKER, NEVER_STOPS);
        const without = await requestsOf(harness, newPerson);
        const sellerKeys = harness.sellersOfWorkContacts();
        const isSeller = ({ brokerKey }: UpstreamRequest): boolean => sellerKeys.has(brokerKey);
        expect(without.filter(isSeller)).toEqual([]);
        const added = await gateway.prepare(newPerson, WITH_SELLERS, NEVER_STOPS);
        const all = await requestsOf(harness, newPerson);
        expect(all.slice(0, without.length)).toEqual(without);
        const sellers = all.slice(without.length);
        expect(sellers).toHaveLength(added.letters + added.forms);
        expect(sellers.length).toBeGreaterThan(0);
        expect(sellers.every(isSeller)).toBe(true);

        // Their letters wait until the next prepare, and nothing is sent before it.
        const { waiting } = await gateway.readRecord(newPerson);
        const options = {
          approved: waiting,
          acceptFirstLetterWarning: true,
          chosen: EVERY_BROKER,
        };
        expect(await gateway.sendQueued(newPerson, mailbox(), options, HELD)).toMatchObject({
          sent: [],
          stopped: 'not-chosen',
          mayHaveGone: 'none',
        });
        expect(await requestsOf(harness, newPerson)).toEqual(all);

        // Upstream itself keeps the choice over the move.
        if (place !== UK) await gateway.setProfile(newPerson, place, NEVER_STOPS);
        const moved = await requestsOf(harness, newPerson);
        const result = await gateway.prepare(newPerson, EVERY_BROKER, NEVER_STOPS);
        expect(result.takenOut).toBe(moved.filter(isSeller).length);
        expect(result.takenOut).toBeGreaterThan(0);
        const left = await requestsOf(harness, newPerson);
        expect(left.filter(isSeller)).toEqual([]);
        const others = moved.filter((request) => !isSeller(request));
        expect(left.slice(0, others.length)).toEqual(others);
        if (place === UK) expect(left).toEqual(without);
      },
    );

    it.for([
      ['stays in the same place', AUSTRALIA],
      ['moves', UK],
    ] as const)(
      'are the fewest again after somebody goes back to them and %s, and all of them once all are chosen',
      async ([, before], test) => {
        const harness = await create(test.onTestFinished);
        // One has gone back to the fewest, and the other never chose anything else.
        const { gateway, newPerson: back, person: fewest } = harness;
        harness.publishBrokerList();
        const isSmall = ({ brokerKey }: UpstreamRequest): boolean =>
          harness.isPeopleSearch(brokerKey);
        await gateway.prepare(fewest, FEWEST, NEVER_STOPS);
        const asIfAlways = await requestsOf(harness, fewest);
        expect(asIfAlways.length).toBeGreaterThan(1);
        expect(asIfAlways.every(isSmall)).toBe(true);

        await gateway.setProfile(back, before, NEVER_STOPS);
        await gateway.prepare(back, FEWEST, NEVER_STOPS);
        const written = await gateway.prepare(back, { ...EVERY_BROKER, ...A_FEW }, NEVER_STOPS);
        expect(written.letters).toBeGreaterThan(0);
        expect(written.forms).toBeGreaterThan(0);
        await gateway.setProfile(back, AUSTRALIA, NEVER_STOPS);
        const moved = await requestsOf(harness, back);
        const others = moved.filter((request) => !isSmall(request));
        expect(others.length).toBeGreaterThan(0);

        const again = await gateway.prepare(back, FEWEST, NEVER_STOPS);
        expect(again.takenOut).toBe(others.length);
        const left = await requestsOf(harness, back);
        expect(left.every(isWaiting)).toBe(true);
        expect(companiesOf(left)).toEqual(companiesOf(asIfAlways));
        // Those that stay are the same ones as before.
        for (const request of left) {
          if (moved.some(({ ref }) => ref === request.ref)) expect(moved).toContainEqual(request);
        }
        expect(await gateway.prepare(back, FEWEST, NEVER_STOPS)).toEqual(NOTHING);

        await gateway.prepare(back, EVERY_BROKER, NEVER_STOPS);
        const everybody = await requestsOf(harness, back);
        expect(companiesOf(everybody)).toEqual(expect.arrayContaining(companiesOf(others)));
        // Each has a new letter, so nobody can have agreed to it before.
        for (const { ref } of others) {
          expect(everybody.map((request) => request.ref)).not.toContain(ref);
        }
      },
    );

    it('lose no request that went, with its answer and its reminder, when somebody goes back to fewer', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const none = { ...FEWEST, letters: 0, forms: 0 };
      const [went, waits] = await twoLetters(harness);
      await harness.letterWent(went.ref);
      await harness.brokerAsksFor('an ID', went.ref);
      const before = await requestIn(harness, went.ref);

      expect(await gateway.prepare(person, none, NEVER_STOPS)).toEqual({ ...NOTHING, takenOut: 1 });
      expect(await requestsOf(harness, person)).toEqual([before]);
      const { waiting } = await gateway.readRecord(person);
      expect(waiting).toMatchObject([{ ref: went.ref, kind: 'answer' }]);

      harness.waitingTimeIsOver();
      expect(await gateway.prepare(person, none, NEVER_STOPS)).toEqual({
        ...NOTHING,
        reminders: 1,
      });
      expect((await gateway.readRecord(person)).waiting).toMatchObject([
        { ref: went.ref, kind: 'answer' },
        { ref: went.ref, kind: 'reminder' },
      ]);

      const requests = await requestsOfTheirOwn(harness);
      expect(requests.map(({ brokerName }) => brokerName)).toEqual([
        went.brokerName,
        waits.brokerName,
      ]);
      expect(requests[1]?.ref).not.toBe(waits.ref);
    });

    it('lose no letter that goes again to a new address, when somebody goes back to fewer', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [went] = await twoLetters(harness);
      await harness.letterWent(went.ref);
      await harness.brokerAsksFor('another address', went.ref);
      const { waiting } = await gateway.readRecord(person);
      const again = waiting.filter(({ ref }) => ref === went.ref);
      expect(again).toMatchObject([{ kind: 'first-letter' }]);
      await gateway.prepare(person, { ...FEWEST, letters: 0, forms: 0 }, NEVER_STOPS);
      expect((await gateway.readRecord(person)).waiting).toEqual(again);
      // The company has had it, so it goes.
      expect(await send(harness, again, FEWEST)).toMatchObject({ sent: [{ ref: went.ref }] });
    });

    it('never include one that the person left out, also when its name has that of one that is taken out', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      await harness.addBroker('Bravo Synthetic Data');
      await harness.writeLetters();
      const { waiting } = await gateway.readRecord(person);
      expect(waiting.map(({ brokerName }) => brokerName)).toEqual([
        'Alpha Synthetic',
        'Bravo Synthetic',
        'Bravo Synthetic Data',
      ]);
      const leftOut = waiting[2];
      if (leftOut === undefined) throw new Error('Expected three letters');
      await gateway.setAside(person, leftOut, NEVER_STOPS);
      const none = { ...FEWEST, letters: 0, forms: 0 };
      expect(await gateway.prepare(person, none, NEVER_STOPS)).toEqual({ ...NOTHING, takenOut: 2 });
      expect(await requestsOf(harness, person)).toEqual([]);

      const requests = await requestsOfTheirOwn(harness);
      // Upstream goes by a part of the name, so Bravo Synthetic cannot come back alone.
      expect(requests.map(({ brokerName }) => brokerName)).toEqual(['Alpha Synthetic']);
    });
  });

  describe('[review-approve] a letter that was approved before somebody went back to fewer companies', () => {
    it('does not go, and neither does anything else, until the letters were prepared and looked at again', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      await harness.brokerAsksFor('an ID', first.ref);
      const approved = (await gateway.readRecord(person)).waiting;
      expect(approved).toMatchObject([{ kind: 'answer' }, second]);
      const before = await gateway.readRecord(person);

      const nothing = { sent: [], mayHaveGone: 'none' };
      expect(await send(harness, approved, FEWEST)).toMatchObject({
        ...nothing,
        stopped: 'not-chosen',
      });
      expect(await gateway.readRecord(person)).toEqual(before);
      expect(harness.delivered()).toEqual([]);

      await gateway.prepare(person, { ...FEWEST, letters: 0, forms: 0 }, NEVER_STOPS);
      expect(await send(harness, approved, FEWEST)).toMatchObject({
        ...nothing,
        stopped: 'letters-changed',
      });
      expect(harness.delivered()).toEqual([]);

      const { waiting } = await gateway.readRecord(person);
      expect(await send(harness, waiting, FEWEST)).toMatchObject({ sent: [{ ref: first.ref }] });
      expect(harness.delivered()).toEqual([first.to]);
    });
  });
}

const send = (
  { gateway, person, mailbox }: GatewayHarness,
  approved: readonly WaitingLetter[],
  chosen: ChosenCompanies,
): ReturnType<GatewayHarness['gateway']['sendQueued']> =>
  gateway.sendQueued(person, mailbox(), { approved, chosen, acceptFirstLetterWarning: true }, HELD);
