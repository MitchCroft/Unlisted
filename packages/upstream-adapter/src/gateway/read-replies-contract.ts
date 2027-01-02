import type { ReadRepliesResult } from '@unlisted/core';
import { EVERY_BROKER, HELD, heldUntil, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  requestIn,
  twoLetters,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const NOTHING_READ = { replies: [], unconfirmed: [], takenAsSent: [], foldersNotFound: [] };

const read = (
  { gateway, person, mailbox }: GatewayHarness,
  hold = HELD,
): Promise<ReadRepliesResult> => gateway.readReplies(person, mailbox(), hold);

export function describeReadRepliesContract(create: CreateGatewayHarness): void {
  describe('[mail-contract] readReplies', () => {
    it('gives each reply once, and writes the answers without sending them', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      for (const { ref } of [first, second]) await harness.letterWent(ref);
      harness.brokerWrites('wants_id', first.ref);
      harness.brokerWrites('done', second.ref);

      expect(await read(harness)).toEqual({
        ...NOTHING_READ,
        replies: [
          { ref: first.ref, kind: 'wants_id' },
          { ref: second.ref, kind: 'done' },
        ],
      });
      const { waiting, mailRead } = await gateway.readRecord(person);
      expect(waiting).toMatchObject([{ ref: first.ref, kind: 'answer' }]);
      expect(mailRead).toHaveLength(2);
      expect(await requestIn(harness, second.ref)).toMatchObject({ state: 'done' });
      expect(harness.delivered()).toEqual([]);

      expect(await read(harness)).toEqual(NOTHING_READ);
    });

    it('says when a letter goes again, and does not count that as sent', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      harness.brokerWrites('moved', first.ref);
      expect(await read(harness)).toEqual({
        ...NOTHING_READ,
        replies: [{ ref: first.ref, kind: 'moved' }],
      });
      expect((await gateway.readRecord(person)).waiting).toMatchObject([
        { ref: first.ref, to: 'dpo@alpha.example.org' },
        { ref: second.ref },
      ]);
      expect(await requestIn(harness, first.ref)).not.toHaveProperty('perhapsNotSent');
    });

    it('says which letter was only taken for one that went, because another mail came', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      harness.brokerWrites('moved', first.ref);
      harness.brokerWrites('received', first.ref);
      expect(await read(harness)).toEqual({
        ...NOTHING_READ,
        replies: [
          { ref: first.ref, kind: 'moved' },
          { ref: first.ref, kind: 'received' },
        ],
        takenAsSent: [first.ref],
      });
      expect((await gateway.readRecord(person)).waiting).toMatchObject([{ ref: second.ref }]);
      const taken = await requestIn(harness, first.ref);
      const { line, letter } = taken.perhapsNotSent ?? {};
      expect(letter).toEqual({
        to: 'dpo@alpha.example.org',
        subject: first.subject,
        text: first.text,
      });
      expect(taken.wentLines?.at(-1)).toEqual({ line, what: 'first-letter' });
      expect(taken.replyLines?.at(-1)).toMatchObject({ line: (line ?? 0) + 1, kind: 'received' });
      expect(taken.letterIds).toBeUndefined();
      expect(harness.delivered()).toEqual([]);
    });

    it('is refused for a person without details', async (test) => {
      const { gateway, newPerson, mailbox } = await create(test.onTestFinished);
      await expect(gateway.readReplies(newPerson, mailbox(), HELD)).rejects.toMatchObject({
        problem: 'refused',
      });
    });

    it.for(['is told to stop before it began', 'is told to stop while it runs', 'lost its person'])(
      'reads nothing when the job %s, and says so in its result',
      async (when, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [first] = await twoLetters(harness);
        await harness.letterWent(first.ref);
        harness.brokerWrites('done', first.ref);
        const before = await gateway.readRecord(person);
        const controller = new AbortController();
        let hold = heldUntil(controller.signal);
        if (when.endsWith('before it began')) controller.abort();
        else if (when.endsWith('while it runs')) {
          harness.whileNextJobRuns(() => {
            controller.abort();
          });
        } else {
          hold = { stop: NEVER_STOPS, confirm: () => Promise.resolve(false) };
        }
        expect(await read(harness, hold)).toEqual({ ...NOTHING_READ, stopped: 'interrupted' });
        expect(await gateway.readRecord(person)).toEqual(before);
        // The mail is still there for the next time.
        expect(await read(harness)).toMatchObject({ replies: [{ kind: 'done' }] });
      },
    );
  });

  describe('[failure-contract] readReplies', () => {
    it.for(['server-unreachable', 'wrong-password'] as const)(
      'stops with %s when that is so, and changes nothing',
      async (problem, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [first] = await twoLetters(harness);
        await harness.letterWent(first.ref);
        harness.brokerWrites('done', first.ref);
        const before = await gateway.readRecord(person);
        await harness.mailFails(problem);
        expect(await read(harness)).toEqual({ ...NOTHING_READ, stopped: problem });
        expect(await gateway.readRecord(person)).toEqual(before);
      },
    );

    it('gives the record from before back when a mail makes it unusable, and no letter goes twice', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person, mailbox } = harness;
      const [first, second] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      const takeMailAway = await harness.brokerSpoilsRecord(first.ref);
      const fingerprint = async (): Promise<string | undefined> =>
        (await gateway.readRecord(person)).fingerprint;
      const send = async (): Promise<unknown> => {
        const { waiting } = await gateway.readRecord(person);
        const what = { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERY_BROKER };
        return gateway.sendQueued(person, mailbox(), what, HELD);
      };
      const putBack = { ...NOTHING_READ, stopped: 'record-put-back' };

      const before = await fingerprint();
      expect(await read(harness)).toEqual(putBack);
      expect(await fingerprint()).toBe(before);
      expect(await send()).toMatchObject({ sent: [{ ref: second.ref }], mayHaveGone: 'none' });
      const sent = await fingerprint();
      expect(sent).not.toBe(before);
      expect(await read(harness)).toEqual(putBack);
      expect(await fingerprint()).toBe(sent);
      expect(await send()).toMatchObject({ sent: [], mayHaveGone: 'none' });
      expect(harness.delivered()).toEqual([second.to]);

      takeMailAway();
      harness.brokerWrites('done', first.ref);
      expect(await read(harness)).toEqual({
        ...NOTHING_READ,
        replies: [{ ref: first.ref, kind: 'done' }],
      });
    });
  });
}
