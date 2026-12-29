import type { PersonProfile, UpstreamRequest } from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  requestIn,
  twoLetters,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const PROFILE: PersonProfile = {
  name: 'Zoë Example',
  email: 'zoe@example.org',
  place: 'australia',
};
const REFUSED = { name: 'UpstreamError', problem: 'refused' };

/** A new person, with details and nothing else. Upstream's broker list is there to be fetched. */
async function newPersonIn(harness: GatewayHarness): Promise<GatewayHarness> {
  harness.publishBrokerList();
  await harness.gateway.setProfile(harness.newPerson, PROFILE, NEVER_STOPS);
  return { ...harness, person: harness.newPerson };
}

export function describePrepareContract(create: CreateGatewayHarness): void {
  describe('[job-cycle] prepare', () => {
    it('writes letters for a new person the first time', async (test) => {
      const { gateway, person } = await newPersonIn(await create(test.onTestFinished));
      expect(
        await gateway.prepare(person, { brokers: 'all', letters: 3, forms: 2 }, NEVER_STOPS),
      ).toEqual({ letters: 3, forms: 2, reminders: 0 });
      const { requests, waiting } = await gateway.readRecord(person);
      expect(requests.map(({ state }) => state)).toEqual(requests.map(() => 'draft'));
      expect(requests.filter(({ via }) => via === 'email')).toHaveLength(3);
      expect(requests.filter(({ via }) => via === 'form')).toHaveLength(2);
      expect(waiting).toHaveLength(3);
      for (const { text } of waiting) expect(text).toContain('Full legal name: Zoë Example\n');
    });

    it('writes only to people-search brokers for the small set, and to every broker for all', async (test) => {
      const harness = await newPersonIn(await create(test.onTestFinished));
      const { gateway, person } = harness;
      const isSmall = ({ brokerKey }: UpstreamRequest): boolean =>
        harness.isPeopleSearch(brokerKey);

      const small = await gateway.prepare(person, { brokers: 'people-search' }, NEVER_STOPS);
      const first = (await gateway.readRecord(person)).requests;
      expect(small.letters).toBeGreaterThan(1);
      expect(small.forms).toBeGreaterThan(0);
      expect(first).toHaveLength(small.letters + small.forms);
      expect(first.every(isSmall)).toBe(true);

      const all = await gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS);
      const { requests } = await gateway.readRecord(person);
      expect(all.letters).toBeGreaterThan(1);
      expect(all.forms).toBeGreaterThan(0);
      expect(requests).toHaveLength(first.length + all.letters + all.forms);
      expect(requests.slice(0, first.length)).toEqual(first);
      expect(requests.slice(first.length).some(isSmall)).toBe(false);
      expect(new Set(requests.map(({ brokerKey }) => brokerKey)).size).toBe(requests.length);

      expect(await gateway.prepare(person, { brokers: 'all' }, NEVER_STOPS)).toEqual({
        letters: 0,
        forms: 0,
        reminders: 0,
      });
    });

    it('writes none of what it is told to write none of', async (test) => {
      const { gateway, person } = await newPersonIn(await create(test.onTestFinished));
      const none = { letters: 0, forms: 0, reminders: 0 };
      expect(
        await gateway.prepare(person, { brokers: 'all', letters: 0, forms: 0 }, NEVER_STOPS),
      ).toEqual(none);
      expect(
        await gateway.prepare(person, { brokers: 'all', letters: 0, forms: 1 }, NEVER_STOPS),
      ).toEqual({ ...none, forms: 1 });
      expect(
        await gateway.prepare(person, { brokers: 'all', letters: 1, forms: 0 }, NEVER_STOPS),
      ).toEqual({ ...none, letters: 1 });
      expect((await gateway.readRecord(person)).requests).toHaveLength(2);
    });

    it('writes one reminder when a broker did not answer in time, and none after that', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [late, waits] = await twoLetters(harness);
      await harness.letterWent(late.ref);
      const nothingNew = { brokers: 'all', letters: 0, forms: 0 } as const;
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 0,
      });

      harness.waitingTimeIsOver();
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toEqual({
        letters: 0,
        forms: 0,
        reminders: 1,
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([
        expect.objectContaining({
          ref: late.ref,
          followUp: 'reminder',
          kind: 'reminder',
          to: late.to,
        }) as unknown,
        waits,
      ]);
      expect((await requestIn(harness, late.ref)).remindedAt).toEqual(expect.any(Date));
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 0,
      });
    });

    it('refuses a person without details, and makes no record of them', async (test) => {
      const { gateway, newPerson, publishBrokerList } = await create(test.onTestFinished);
      publishBrokerList();
      await expect(
        gateway.prepare(newPerson, { brokers: 'people-search' }, NEVER_STOPS),
      ).rejects.toMatchObject(REFUSED);
      expect((await gateway.readRecord(newPerson)).fingerprint).toBeUndefined();
    });

    it.for(['before it began', 'while it runs'])(
      'writes nothing when it is told to stop %s',
      async (when, test) => {
        const harness = await newPersonIn(await create(test.onTestFinished));
        const { gateway, person } = harness;
        const before = await gateway.readRecord(person);
        const controller = new AbortController();
        const abort = (): void => {
          controller.abort();
        };
        if (when === 'while it runs') harness.whileNextJobRuns(abort);
        else abort();
        await expect(
          gateway.prepare(person, { brokers: 'all', letters: 1 }, controller.signal),
        ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
        expect(await gateway.readRecord(person)).toEqual(before);
      },
    );
  });
}
