import type {
  LetterId,
  SendOptions,
  SendResult,
  UpstreamRecord,
  WaitingLetter,
} from '@unlisted/core';
import { EVERY_BROKER, HELD, heldUntil, NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  requestIn,
  twoLetters,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const NOTHING_WENT = {
  sent: [],
  bounced: [],
  doubtfulBounces: [],
  refused: [],
  heldForConsent: 0,
} as const;

const send = (
  { gateway, person, mailbox }: GatewayHarness,
  approved: readonly WaitingLetter[],
  more: Partial<SendOptions> = {},
  hold = HELD,
): Promise<SendResult> =>
  gateway.sendQueued(
    person,
    mailbox(),
    { approved, acceptFirstLetterWarning: true, chosen: EVERY_BROKER, ...more },
    hold,
  );

/** A reminder to each of these brokers waits, in this order, and nothing else. */
async function reminders(
  harness: GatewayHarness,
  ...names: readonly string[]
): Promise<readonly WaitingLetter[]> {
  const { gateway, person, addBroker, writeLetters } = harness;
  // The two that are there have a result by now.
  for (const { ref } of await twoLetters(harness)) {
    await harness.letterWent(ref);
    const text = 'We have deleted your personal information.';
    await gateway.addReply(person, { ref, text }, NEVER_STOPS);
  }
  for (const name of names) await addBroker(name);
  await writeLetters();
  for (const { ref } of (await gateway.readRecord(person)).waiting) await harness.letterWent(ref);
  harness.waitingTimeIsOver();
  await gateway.prepare(person, { ...EVERY_BROKER, letters: 0, forms: 0 }, NEVER_STOPS);
  const { waiting } = await gateway.readRecord(person);
  expect(waiting.map(({ kind, brokerName }) => [kind, brokerName])).toEqual(
    names.map((name) => ['reminder', name]),
  );
  return waiting;
}

const idOf = ({ ref, followUp }: WaitingLetter): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});

/** An answer to one broker waits, and the first letter to another. */
async function answerAndLetter(
  harness: GatewayHarness,
): Promise<[answer: WaitingLetter, letter: WaitingLetter]> {
  const [first] = await twoLetters(harness);
  await harness.letterWent(first.ref);
  await harness.brokerAsksFor('an ID', first.ref);
  const [answer, letter, ...more] = (await harness.gateway.readRecord(harness.person)).waiting;
  if (answer?.kind !== 'answer' || letter?.kind !== 'first-letter' || more.length > 0) {
    throw new Error('Expected an answer and a letter');
  }
  return [answer, letter];
}

export function describeSendContract(create: CreateGatewayHarness): void {
  describe('[consent-send-queue] sendQueued', () => {
    it('sends all that was approved, answers first, and says what went', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [answer, letter] = await answerAndLetter(harness);

      expect(await send(harness, [letter, answer])).toEqual({
        ...NOTHING_WENT,
        sent: [{ ref: answer.ref, followUp: 'answer-wants_id' }, { ref: letter.ref }],
        mayHaveGone: 'none',
      });
      expect(harness.delivered()).toEqual([answer.to, letter.to]);
      expect((await gateway.readRecord(person)).waiting).toEqual([]);
      expect(await requestIn(harness, answer.ref)).toMatchObject({ answer: 'sent' });
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        state: 'sent',
        sentLetter: { subject: letter.subject, text: letter.text },
      });
      // The person marked the first letter to that one, so only the answer has an id.
      expect(await requestIn(harness, answer.ref)).toMatchObject({
        letterIds: [expect.any(String)],
        wentLines: [{ what: 'first-letter' }, { what: 'answer' }],
      });
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        letterIds: [expect.any(String)],
        wentLines: [{ what: 'first-letter' }],
      });
      // Nothing is left, so nothing goes twice.
      expect(await send(harness, [])).toEqual({ ...NOTHING_WENT, mayHaveGone: 'none' });
      expect(harness.delivered()).toHaveLength(2);
    });

    it('sends nothing when a letter changed since it was approved', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const approved = await twoLetters(harness);
      await gateway.setProfile(
        person,
        { name: 'Zoë Newname', email: 'zoe@example.org', place: 'australia' },
        NEVER_STOPS,
      );
      const { waiting } = await gateway.readRecord(person);
      const changed = { ...NOTHING_WENT, stopped: 'letters-changed', mayHaveGone: 'none' };
      expect(await send(harness, approved)).toEqual(changed);
      // Nor with a letter too few or too many.
      expect(await send(harness, waiting.slice(1))).toEqual(changed);
      expect(await send(harness, [...waiting, ...approved.slice(1)])).toEqual(changed);
      expect(harness.delivered()).toEqual([]);
      expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
    });

    it('sends no more first letters than it was told, and refuses a number below 1', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      await expect(send(harness, [first, second], { limit: 0 })).rejects.toMatchObject({
        problem: 'refused',
      });
      expect(await send(harness, [first, second], { limit: 1 })).toEqual({
        ...NOTHING_WENT,
        sent: [{ ref: first.ref }],
        mayHaveGone: 'none',
      });
      expect(harness.delivered()).toEqual([first.to]);
      expect((await gateway.readRecord(person)).waiting).toEqual([second]);
    });

    it('sends nothing without the consent while a first letter waits, also when an answer waits and an earlier letter went', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const approved = await answerAndLetter(harness);
      const before = await gateway.readRecord(person);

      expect(
        await send(harness, approved, { acceptFirstLetterWarning: false, chosen: EVERY_BROKER }),
      ).toEqual({
        ...NOTHING_WENT,
        heldForConsent: 1,
        mayHaveGone: 'none',
      });
      expect(await gateway.readRecord(person)).toEqual(before);
      expect(harness.delivered()).toEqual([]);
    });

    it('sends an answer without the consent when no first letter waits', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [answer, letter] = await answerAndLetter(harness);
      await harness.letterWent(letter.ref);

      expect(
        await send(harness, [answer], { acceptFirstLetterWarning: false, chosen: EVERY_BROKER }),
      ).toMatchObject({
        sent: [{ ref: answer.ref, followUp: 'answer-wants_id' }],
        heldForConsent: 0,
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([]);
    });

    it('is refused for a person without details', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, newPerson, mailbox } = harness;
      await expect(
        gateway.sendQueued(
          newPerson,
          mailbox(),
          { approved: [], acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
          HELD,
        ),
      ).rejects.toMatchObject({ problem: 'refused' });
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
        expect(await send(harness, approved, {}, heldUntil(controller.signal))).toEqual({
          ...NOTHING_WENT,
          stopped: 'interrupted',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toEqual(approved);
        expect(harness.delivered()).toEqual([]);
      },
    );

    it('sends nothing when the job is no longer its own', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const approved = await twoLetters(harness);
      const before = await gateway.readRecord(person);
      const lost = { stop: NEVER_STOPS, confirm: () => Promise.resolve(false) };
      expect(await send(harness, approved, {}, lost)).toEqual({
        ...NOTHING_WENT,
        stopped: 'interrupted',
        mayHaveGone: 'none',
      });
      expect(await gateway.readRecord(person)).toEqual(before);
      expect(harness.delivered()).toEqual([]);
    });
  });
}

/** What ends a send before all went. */
export function describeStoppedSendContract(create: CreateGatewayHarness): void {
  describe('[failure-contract] sendQueued', () => {
    it.for(['server-unreachable', 'wrong-password'] as const)(
      'stops with %s when that is so, and changes nothing',
      async (problem, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const approved = await twoLetters(harness);
        const before = await gateway.readRecord(person);
        await harness.mailFails(problem);
        expect(await send(harness, approved)).toEqual({
          ...NOTHING_WENT,
          stopped: problem,
          mayHaveGone: 'none',
        });
        expect(await gateway.readRecord(person)).toEqual(before);
        expect(harness.delivered()).toEqual([]);
      },
    );

    it.for(['every address', 'the sender'] as const)(
      'sends nothing when the mail server refuses %s, and all of it once that is put right',
      async (what, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const letters = await answerAndLetter(harness);
        const before = await gateway.readRecord(person);
        const [answer, letter] = letters.map(({ ref, followUp }) => ({
          ref,
          ...(followUp === undefined ? {} : { followUp }),
        }));
        if (what === 'the sender') await harness.mailServerRefusesSender();
        else await harness.mailServerRefuses('@');
        expect(await send(harness, letters)).toEqual({
          ...NOTHING_WENT,
          ...(what === 'the sender'
            ? { stopped: 'sender-refused' }
            : { stopped: 'addresses-refused', refusedWhenAsked: [answer, letter] }),
          mayHaveGone: 'none',
        });
        if (what === 'the sender') {
          // Upstream does not take that for a missing address.
          expect(await send(harness, letters, { sendAllTheSame: true })).toEqual({
            ...NOTHING_WENT,
            stopped: 'sender-refused',
            mayHaveGone: 'none',
          });
        }
        expect(await gateway.readRecord(person)).toEqual(before);
        expect(harness.delivered()).toEqual([]);

        await harness.mailServerIsWell();
        expect(await send(harness, letters)).toEqual({
          ...NOTHING_WENT,
          sent: [answer, letter],
          mayHaveGone: 'none',
        });
      },
    );

    it('stops after one letter when the person sends all the same to a mail server that refuses every address, and says that this one may exist', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [first, second] = await twoLetters(harness);
      await harness.mailServerRefuses('@');
      const [form, dead] = [{ ref: first.ref }, { ref: second.ref }];
      expect(await send(harness, [first, second], { sendAllTheSame: true })).toEqual({
        ...NOTHING_WENT,
        bounced: [form],
        doubtfulBounces: [form],
        stopped: 'addresses-refused',
        mayHaveGone: 'none',
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([second]);
      // This company has a page, and the other one has none.
      expect(await requestIn(harness, first.ref)).toMatchObject({
        state: 'form',
        via: 'form',
        bouncedTo: first.to,
      });
      expect(await gateway.listForms(person, NEVER_STOPS)).toMatchObject([form]);

      expect(await send(harness, [second], { sendAllTheSame: true })).toMatchObject({
        bounced: [dead],
        doubtfulBounces: [dead],
        stopped: 'addresses-refused',
      });
      expect(await requestIn(harness, second.ref)).toMatchObject({
        state: 'bounced',
        bouncedTo: second.to,
      });
      expect(harness.delivered()).toEqual([]);
    });

    it.for([
      [4, 'the fifth is taken'],
      [5, 'it is asked about no more'],
    ] as const)(
      'asks about the first companies before it sends: %i that do not exist, and %s',
      async ([dead], test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person, addBroker, writeLetters } = harness;
        const { waiting } = await sixLetters();
        const isDead = waiting.map((_, at) => at < dead);
        for (const { to } of waiting.slice(0, dead)) expect(to).toContain('-gone.');
        await harness.mailServerRefuses('-gone.');
        const those = (which: boolean): { readonly ref: string }[] =>
          waiting.filter((_, at) => isDead[at] === which).map(({ ref }) => ({ ref }));
        const result = await send(harness, waiting);
        if (dead === 5) {
          expect(result).toEqual({
            ...NOTHING_WENT,
            refusedWhenAsked: those(true),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
        } else {
          // Not one of the four goes unnoticed: the send ends at the first one, and names the others.
          const [first, ...others] = those(true);
          expect(result).toEqual({
            ...NOTHING_WENT,
            bounced: [first],
            doubtfulBounces: [first],
            refusedWhenAsked: others,
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
        }

        async function sixLetters(): Promise<UpstreamRecord> {
          // The two that are there have their letters by hand.
          for (const { ref } of await twoLetters(harness)) await harness.letterWent(ref);
          for (let number = 1; number <= 6; number += 1) {
            await addBroker(`Number ${String(number)}${number <= dead ? ' Gone' : ''}`);
          }
          await writeLetters();
          return gateway.readRecord(person);
        }
      },
    );

    // The careful stop has a price. Decision 0014 and the screen (#184) name these numbers.
    it.for([
      { dead: 4, alive: 3, presses: 5, withSettingAside: 2 },
      { dead: 5, alive: 3, presses: 7, withSettingAside: 2 },
      { dead: 6, alive: 2, presses: 9, withSettingAside: 3 },
    ] as const)(
      'has to be told $presses times to send when $dead companies that do not exist come first, and $withSettingAside times when the letters that it names are set aside',
      async ({ dead, alive, presses, withSettingAside }, test) => {
        for (const isSettingAside of [false, true]) {
          const harness = await create(test.onTestFinished);
          const { gateway, person, addBroker } = harness;
          for (const { ref } of await twoLetters(harness)) await harness.letterWent(ref);
          for (let number = 1; number <= dead + alive; number += 1) {
            await addBroker(`Number ${String(number)}${number <= dead ? ' Gone' : ''}`);
          }
          await harness.writeLetters();
          await harness.mailServerRefuses('-gone.');

          let [count, sendAllTheSame] = [0, false];
          let result: SendResult;
          do {
            count += 1;
            const { waiting } = await gateway.readRecord(person);
            result = await send(harness, waiting, { sendAllTheSame });
            const named = waiting.filter(({ ref }) =>
              result.refusedWhenAsked?.some((letter) => letter.ref === ref),
            );
            sendAllTheSame = named.length > 0 && !isSettingAside;
            if (!isSettingAside) continue;
            for (const letter of named) await gateway.setAside(person, letter, NEVER_STOPS);
          } while (result.stopped === 'addresses-refused');
          expect(result).toMatchObject({ mayHaveGone: 'none', bounced: [] });
          expect(result).not.toHaveProperty('stopped');
          expect(result.sent).toHaveLength(alive);
          expect(count).toBe(isSettingAside ? withSettingAside : presses);
        }
      },
    );

    it('is not taken to refuse everyone after two addresses that do not exist, with a letter that went between them', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person, addBroker, writeLetters } = harness;
      for (const name of ['Charlie Gone', 'Delta', 'Echo Gone']) await addBroker(name);
      await writeLetters();
      const { waiting } = await gateway.readRecord(person);
      const isDead = waiting.map(({ to }) => to.includes('-gone.'));
      expect(isDead).toEqual([false, false, true, false, true]);
      await harness.mailServerRefuses('-gone.');
      const those = (dead: boolean): { readonly ref: string }[] =>
        waiting.filter((_, at) => isDead[at] === dead).map(({ ref }) => ({ ref }));
      expect(await send(harness, waiting)).toEqual({
        ...NOTHING_WENT,
        sent: those(false),
        bounced: those(true),
        mayHaveGone: 'none',
      });
    });

    it('goes on after one address that does not exist, with all that waited for that request', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [answer, letter] = await answerAndLetter(harness);
      harness.waitingTimeIsOver();
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
        NEVER_STOPS,
      );
      const { waiting } = await gateway.readRecord(person);
      expect(waiting).toMatchObject([
        answer,
        { ref: answer.ref, followUp: 'reminder' },
        { ref: letter.ref },
      ]);
      await harness.mailServerRefuses(answer.to);
      expect(await send(harness, waiting)).toEqual({
        ...NOTHING_WENT,
        sent: [{ ref: letter.ref }],
        bounced: [
          { ref: answer.ref, followUp: 'answer-wants_id' },
          { ref: answer.ref, followUp: 'reminder' },
        ],
        mayHaveGone: 'none',
      });
      const after = await gateway.readRecord(person);
      expect(after.waiting).toEqual([]);
      expect(harness.delivered()).toEqual([letter.to]);
      // The reminder was not even tried.
      const { log = [] } = after.requests.find(({ ref }) => ref === answer.ref) ?? {};
      expect(log.filter((line) => line.includes('Bounced: '))).toHaveLength(1);
    });

    it('stops after two reminders in a row to addresses that are refused, and those to come still wait', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const letters = await reminders(harness, 'Charlie', 'Delta Gone', 'Echo Gone', 'Foxtrot');
      await harness.mailServerRefuses('-gone.');
      const lost = letters.slice(1, 3).map(idOf);
      expect(await send(harness, letters)).toEqual({
        ...NOTHING_WENT,
        sent: letters.slice(0, 1).map(idOf),
        bounced: lost,
        doubtfulBounces: lost,
        stopped: 'addresses-refused',
        mayHaveGone: 'none',
      });
      const { waiting } = await gateway.readRecord(person);
      expect(waiting).toEqual(letters.slice(3));
      expect(await send(harness, waiting)).toEqual({
        ...NOTHING_WENT,
        sent: letters.slice(3).map(idOf),
        mayHaveGone: 'none',
      });
      expect(harness.delivered()).toEqual([letters[0], letters[3]].map((letter) => letter?.to));
    });
  });

  describe('[consent] sendQueued', () => {
    it('sends nothing once the consent was taken back', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const letters = await answerAndLetter(harness);
      const before = await gateway.readRecord(person);
      harness.consentEndsAfter(0);
      expect(await send(harness, letters)).toEqual({
        ...NOTHING_WENT,
        stopped: 'no-consent',
        mayHaveGone: 'none',
      });
      expect(await gateway.readRecord(person)).toEqual(before);
      expect(harness.delivered()).toEqual([]);
    });

    it.for([undefined, 'and is given again'] as const)(
      'ends before the next reminder when the consent ends after the second (%s)',
      async (again, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const letters = await reminders(harness, 'Charlie', 'Delta', 'Echo', 'Foxtrot');
        harness.consentEndsAfter(2, again);
        expect(await send(harness, letters)).toEqual({
          ...NOTHING_WENT,
          sent: letters.slice(0, 2).map(idOf),
          stopped: 'no-consent',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toEqual(letters.slice(2));
        expect(harness.delivered()).toEqual(letters.slice(0, 2).map(({ to }) => to));
      },
    );
  });
}
