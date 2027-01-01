import type { WaitingLetter } from '@unlisted/core';
import { EVERY_BROKER, HELD, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { twoLetters, type CreateGatewayHarness, type GatewayHarness } from './gateway-contract.js';

const UNKNOWN_LAW = { name: 'UpstreamError', problem: 'unknown-law', problemCode: 'JOB-09' };

const sendAll = async ({ gateway, person, mailbox }: GatewayHarness) => {
  const { waiting: approved } = await gateway.readRecord(person);
  const options = { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
  return gateway.sendQueued(person, mailbox(), options, HELD);
};
const read = ({ gateway, person, mailbox }: GatewayHarness) =>
  gateway.readReplies(person, mailbox(), HELD);

/** The first of two letters went, and waits again because the company named another address. */
async function oneWaitsAgain(
  harness: GatewayHarness,
): Promise<readonly [again: WaitingLetter, other: WaitingLetter]> {
  const [first, second] = await twoLetters(harness);
  await harness.letterWent(first.ref);
  await harness.brokerAsksFor('another address', first.ref);
  return [first, second];
}

/** The person chose another place in an older version, and a request still has the law of the old one. */
export function describeUnknownLawContract(create: CreateGatewayHarness): void {
  describe('[failure-contract] a request with a law that this version does not know', () => {
    it('keeps everything from going while its letter waits, which then goes once', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person, delivered } = harness;
      const [again, other] = await oneWaitsAgain(harness);
      const lawIsKnown = harness.lawOfNewerVersion(again.ref);
      const before = await gateway.readRecord(person);
      let hasBegun = false;
      harness.whileNextJobRuns(() => {
        hasBegun = true;
      });

      for (const work of [sendAll, sendAll, read]) {
        await expect(work(harness)).rejects.toMatchObject(UNKNOWN_LAW);
      }
      expect(hasBegun).toBe(false);
      expect(delivered()).toEqual([]);
      expect(await gateway.readRecord(person)).toEqual(before);
      // What sends and reads nothing goes on.
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);

      lawIsKnown();
      expect(await sendAll(harness)).toMatchObject({ mayHaveGone: 'none' });
      expect(delivered()).toHaveLength(2);
      expect(new Set(delivered())).toEqual(new Set(['dpo@alpha.example.org', other.to]));
    });

    it('keeps the mailbox from being read once it went, so that a reply is there later', async (test) => {
      const harness = await create(test.onTestFinished);
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      const lawIsKnown = harness.lawOfNewerVersion(first.ref);
      harness.brokerWrites('done', first.ref);

      await expect(read(harness)).rejects.toMatchObject(UNKNOWN_LAW);
      // No letter waits for it.
      expect(await sendAll(harness)).toMatchObject({ sent: [{ ref: second.ref }] });

      lawIsKnown();
      expect(await read(harness)).toMatchObject({ replies: [{ ref: first.ref, kind: 'done' }] });
    });

    it('holds up nothing once the company has said that it is done', async (test) => {
      const harness = await create(test.onTestFinished);
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      harness.brokerWrites('done', first.ref);
      await read(harness);
      harness.lawOfNewerVersion(first.ref);

      expect(await sendAll(harness)).toMatchObject({ sent: [{ ref: second.ref }] });
      harness.brokerWrites('received', second.ref);
      expect(await read(harness)).toMatchObject({
        replies: [{ ref: second.ref, kind: 'received' }],
      });
    });
  });
}
