import type { UpstreamGateway } from '@unlisted/core';
import { HELD, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { EVERY_JOB } from './every-method.test-helper.js';
import {
  twoLetters,
  UNKNOWN_PLACE,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const DETAILS = { name: 'Zoë Newname', email: 'zoe@example.net', place: 'australia' };

/** With the place that the person has in the folder, or for `setProfile` the one that is to go there. */
const JOBS = EVERY_JOB.map(([method, call]) =>
  method === 'setProfile'
    ? ([
        method,
        (gateway: UpstreamGateway, { person }: GatewayHarness) =>
          gateway.setProfile(person, { ...DETAILS, place: UNKNOWN_PLACE }, NEVER_STOPS),
      ] as const)
    : ([
        method,
        (gateway: UpstreamGateway, { person }: GatewayHarness) => call(gateway, person, HELD),
      ] as const),
);

export function describeUnknownPlaceContract(create: CreateGatewayHarness): void {
  describe('[failure-contract] a person whose place this version does not know', () => {
    it('gets nothing done by any job, which ends before it starts and says why', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      await twoLetters(harness);
      await harness.chosePlaceOfNewerVersion();
      // If a job asked the mail server all the same, this would be the reason.
      await harness.mailFails('server-unreachable');
      const before = await gateway.readRecord(person);
      let hasBegun = false;
      harness.whileNextJobRuns(() => {
        hasBegun = true;
      });

      for (const [method, call] of JOBS) {
        const error: unknown = await call(gateway, harness).then(
          () => undefined,
          (reason: unknown) => reason,
        );
        expect(error, method).toMatchObject({
          name: 'UpstreamError',
          problem: 'unknown-place',
          problemCode: 'JOB-09',
        });
        expect(String(error), method).not.toMatch(/atlantis|Zoë|example\.org/i);
        expect(error, method).not.toHaveProperty('cause');
      }

      expect(hasBegun).toBe(false);
      expect(await gateway.readRecord(person)).toEqual(before);
      expect(before.waiting).toHaveLength(2);
      expect(harness.delivered()).toEqual([]);
    });

    it('cannot get such a place, and keeps the one that is there', async (test) => {
      const { gateway, person, newPerson } = await create(test.onTestFinished);
      const before = await gateway.readRecord(person);
      for (const [who, place] of [
        [person, UNKNOWN_PLACE],
        [person, 'Marker Land'],
        [newPerson, UNKNOWN_PLACE],
      ] as const) {
        await expect(
          gateway.setProfile(who, { ...DETAILS, place }, NEVER_STOPS),
        ).rejects.toMatchObject({ problem: 'unknown-place' });
      }
      expect(await gateway.readRecord(person)).toEqual(before);
      expect((await gateway.readRecord(newPerson)).fingerprint).toBeUndefined();
      await gateway.listForms(person, NEVER_STOPS);
    });

    it('gets everything done again with a place that is on the list, and the letters wait with it', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      await twoLetters(harness);
      await harness.chosePlaceOfNewerVersion();

      await gateway.setProfile(person, DETAILS, NEVER_STOPS);

      const { waiting } = await gateway.readRecord(person);
      expect(waiting).toHaveLength(2);
      for (const { text } of waiting) expect(text).toContain('Full legal name: Zoë Newname\n');
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      expect(await harness.sendAll()).toHaveLength(2);
    });

    it('is not what stops the jobs of somebody without details', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, newPerson } = harness;
      for (const [method, call] of EVERY_JOB) {
        if (method === 'setProfile' || method === 'listNotCovered') continue;
        await expect(call(gateway, newPerson), method).rejects.toMatchObject({
          problem: 'refused',
        });
      }
      // Upstream has no request to say it of, and needs no details for that.
      expect(await gateway.listNotCovered(newPerson, NEVER_STOPS)).toEqual([]);
    });

    it('holds up nobody else', async (test) => {
      const { gateway, newPerson, ...harness } = await create(test.onTestFinished);
      await harness.chosePlaceOfNewerVersion();
      await gateway.setProfile(newPerson, DETAILS, NEVER_STOPS);
      expect(await gateway.listForms(newPerson, NEVER_STOPS)).toEqual([]);
    });

    it('is told nothing of it by a job that was told to stop before', async (test) => {
      const harness = await create(test.onTestFinished);
      await harness.chosePlaceOfNewerVersion();
      await expect(
        harness.gateway.listForms(harness.person, AbortSignal.abort()),
      ).rejects.toMatchObject({ problem: 'not-finished' });
    });
  });
}
