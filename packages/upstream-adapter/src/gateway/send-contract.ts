import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { MAILBOX } from './every-method.test-helper.js';
import { twoLetters, type CreateGatewayHarness } from './gateway-contract.js';

/** Only the fake passes this for now. #166 builds the real one and adds this to the shared suite. */
export function describeSendContract(create: CreateGatewayHarness): void {
  describe('[consent-send-queue] sendQueued', () => {
    it('sends nothing without the consent while a first letter waits, also when an answer waits and an earlier letter went', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first] = await twoLetters(harness);
      await harness.letterWent(first.ref);
      await harness.brokerAsksFor('an ID', first.ref);
      const before = await gateway.readRecord(person);
      expect(before.waiting.map(({ kind }) => kind)).toEqual(['answer', 'first-letter']);

      expect(
        await gateway.sendQueued(
          person,
          MAILBOX,
          {
            approved: before.waiting,
            acceptFirstLetterWarning: false,
          },
          NEVER_STOPS,
        ),
      ).toEqual({ sent: [], bounced: [], refused: [], heldForConsent: 1, mayHaveGone: 'none' });
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it('sends an answer without the consent when no first letter waits', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      for (const { ref } of await twoLetters(harness)) await harness.letterWent(ref);
      const [request] = (await gateway.readRecord(person)).requests;
      if (request === undefined) throw new Error('Expected a request');
      await harness.brokerAsksFor('an ID', request.ref);
      const { waiting } = await gateway.readRecord(person);

      expect(
        await gateway.sendQueued(
          person,
          MAILBOX,
          {
            approved: waiting,
            acceptFirstLetterWarning: false,
          },
          NEVER_STOPS,
        ),
      ).toMatchObject({
        sent: [{ ref: request.ref, followUp: 'answer-wants_id' }],
        heldForConsent: 0,
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([]);
    });

    it.for(['before it began', 'while it runs'])(
      'sends nothing when it is told to stop %s, and says so in its result',
      async (when, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const approved = await twoLetters(harness);
        const controller = new AbortController();
        if (when === 'while it runs') {
          harness.whileNextJobRuns(() => {
            controller.abort();
          });
        } else {
          controller.abort();
        }
        expect(
          await gateway.sendQueued(
            person,
            MAILBOX,
            { approved, acceptFirstLetterWarning: true },
            controller.signal,
          ),
        ).toMatchObject({ sent: [], stopped: 'interrupted', mayHaveGone: 'none' });
        expect((await gateway.readRecord(person)).waiting).toEqual(approved);
      },
    );
  });
}
