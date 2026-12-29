import {
  asRequestRef,
  type LetterId,
  type RequestRef,
  type UpstreamRecord,
  type WaitingForm,
  type WaitingLetter,
} from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import {
  BROKER_WRITES,
  requestIn,
  twoLetters,
  type CreateGatewayHarness,
  type GatewayHarness,
} from './gateway-contract.js';

const REFUSED = { name: 'UpstreamError', problem: 'refused' };
const DECISIONS = ['setAside', 'markSent'] as const;
const BOTH_ORDERS = DECISIONS.flatMap((first) =>
  DECISIONS.map((second) => [first, second] as const),
);

const nameOf = ({ ref, followUp }: LetterId): LetterId => ({
  ref,
  ...(followUp === undefined ? {} : { followUp }),
});
/** The requests that a decision about another one has to leave alone. */
const others = ({ requests }: UpstreamRecord, ref: RequestRef): unknown =>
  requests.filter((request) => request.ref !== ref);

/** The first letter went, the broker asked for an ID, and nobody has sent the answer and the reminder. */
async function answerAndReminder(
  harness: GatewayHarness,
): Promise<[answer: WaitingLetter, reminder: WaitingLetter, first: WaitingLetter]> {
  const { gateway, person } = harness;
  const [asked] = await twoLetters(harness);
  await harness.letterWent(asked.ref);
  await harness.brokerAsksFor('an ID', asked.ref);
  harness.waitingTimeIsOver();
  await gateway.prepare(person, { brokers: 'all', letters: 0, forms: 0 }, NEVER_STOPS);
  const [answer, reminder, first, ...more] = (await gateway.readRecord(person)).waiting;
  if (!answer || !reminder || !first || more.length > 0) throw new Error('Expected 3 letters');
  expect([answer.kind, reminder.kind, first.kind]).toEqual(['answer', 'reminder', 'first-letter']);
  expect(answer.ref).toBe(reminder.ref);
  return [answer, reminder, first];
}

/** Forms of brokers that have no address, as they are listed. */
async function formsOf(harness: GatewayHarness, forms: number): Promise<WaitingForm[]> {
  const { gateway, person, publishBrokerList } = harness;
  publishBrokerList();
  await gateway.prepare(person, { brokers: 'all', letters: 0, forms }, NEVER_STOPS);
  const listed = await gateway.listForms(person, NEVER_STOPS);
  expect(listed).toHaveLength(forms);
  return [...listed];
}

export function describeDecisionsContract(create: CreateGatewayHarness): void {
  describe('[review-approve] setAside and markSent', () => {
    it.for(DECISIONS)(
      '%s takes the letter to one broker, also when its name is part of others',
      async (decide, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        for (const name of ['Synthetic', 'Alpha Synthetic Plus']) await harness.addBroker(name);
        await harness.writeLetters();
        const before = await gateway.readRecord(person);
        expect(before.waiting).toHaveLength(4);
        const letter = before.waiting.find(({ brokerName }) => brokerName === 'Synthetic');
        if (letter === undefined) throw new Error('Expected its letter');

        await gateway[decide](person, nameOf(letter), NEVER_STOPS);

        const after = await gateway.readRecord(person);
        expect(after.waiting).toEqual(before.waiting.filter(({ ref }) => ref !== letter.ref));
        expect(others(after, letter.ref)).toEqual(others(before, letter.ref));
        const request = after.requests.find(({ ref }) => ref === letter.ref);
        if (decide === 'setAside') {
          expect(request).toBeUndefined();
        } else {
          expect(request).toMatchObject({
            state: 'sent',
            sentAt: expect.any(Date) as Date,
            sentLetter: { subject: letter.subject, text: letter.text },
          });
        }
        // Nobody is written to again, and the rest goes.
        await harness.writeLetters();
        expect((await gateway.readRecord(person)).requests).toEqual(after.requests);
        expect(await harness.sendAll()).toEqual(after.waiting.map(({ to }) => to));
      },
    );

    it.for(DECISIONS)(
      '%s takes one of two follow-ups that wait for a request, and keeps the request',
      async (decide, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [answer, reminder, first] = await answerAndReminder(harness);
        const before = await gateway.readRecord(person);

        await gateway[decide](person, nameOf(answer), NEVER_STOPS);

        const between = await gateway.readRecord(person);
        expect(between.waiting).toEqual([reminder, first]);
        expect(others(between, answer.ref)).toEqual(others(before, answer.ref));
        const { sentAt, sentLetter, state } = await requestIn(harness, answer.ref);
        const asked = before.requests.find(({ ref }) => ref === answer.ref);
        expect({ sentAt, sentLetter, state }).toEqual({
          sentAt: asked?.sentAt,
          sentLetter: asked?.sentLetter,
          state: 'answered',
        });

        await gateway[decide](person, nameOf(reminder), NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual([first]);
        // A reminder that did not go does not count as one.
        const { remindedAt } = await requestIn(harness, answer.ref);
        expect(remindedAt !== undefined).toBe(decide === 'markSent');
        expect(await harness.sendAll()).toEqual([first.to]);
      },
    );

    it.for(BOTH_ORDERS)(
      '%s and then %s of the same letter: the second is refused and changes nothing',
      async ([first, second], test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [asked, letter] = await twoLetters(harness);
        await harness.letterWent(asked.ref);
        await harness.brokerAsksFor('an ID', asked.ref);
        const answer = { ref: asked.ref, followUp: 'answer-wants_id' };
        for (const [each, left] of [
          [answer, [letter]],
          [nameOf(letter), []],
        ] as const) {
          await gateway[first](person, each, NEVER_STOPS);
          const after = await gateway.readRecord(person);
          expect(after.waiting).toEqual(left);
          await expect(gateway[second](person, each, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
          expect(await gateway.readRecord(person)).toEqual(after);
        }
        expect(await harness.sendAll()).toEqual([]);
      },
    );

    it.for(DECISIONS)(
      '%s of a letter that went in the meantime leaves the follow-ups of its request alone',
      async (decide, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [letter] = await twoLetters(harness);
        await harness.letterWent(letter.ref);
        await harness.brokerAsksFor('an ID', letter.ref);
        const before = await gateway.readRecord(person);
        await expect(gateway[decide](person, nameOf(letter), NEVER_STOPS)).rejects.toMatchObject(
          REFUSED,
        );
        expect(await gateway.readRecord(person)).toEqual(before);
      },
    );

    it.for(DECISIONS)('%s takes nothing but the full name of a letter', async (decide, test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await twoLetters(harness);
      const before = await gateway.readRecord(person);
      const wrong: readonly LetterId[] = [
        { ref: asRequestRef('all') },
        { ref: asRequestRef('') },
        { ref: asRequestRef('Alpha') },
        { ref: asRequestRef(one.ref.slice(0, -1)) },
        { ref: asRequestRef(one.ref.toUpperCase()) },
        { ref: asRequestRef(` ${one.ref}`) },
        { ref: asRequestRef(`${one.ref},${two.ref}`) },
        { ref: one.ref, followUp: '' },
        { ref: one.ref, followUp: 'request' },
        { ref: one.ref, followUp: `reminder,${two.ref}` },
        { ref: one.ref, followUp: 'answer-wants_id' },
        { ref: asRequestRef('req-00000000') },
      ];
      for (const name of wrong) {
        await expect(
          gateway[decide](person, name, NEVER_STOPS),
          JSON.stringify(name),
        ).rejects.toMatchObject(REFUSED);
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it('a letter that goes again cannot be set aside, and can be marked as sent', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter, other] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('another address', letter.ref);
      const before = await gateway.readRecord(person);
      const { sentAt, sentLetter } = await requestIn(harness, letter.ref);

      await expect(gateway.setAside(person, nameOf(letter), NEVER_STOPS)).rejects.toMatchObject(
        REFUSED,
      );
      expect(await gateway.readRecord(person)).toEqual(before);

      await gateway.markSent(person, nameOf(letter), NEVER_STOPS);
      expect((await gateway.readRecord(person)).waiting).toEqual([other]);
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        state: 'sent',
        sentAt,
        sentLetter,
      });
    });

    it('take one form of a broker without an address, and leave the others', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await formsOf(harness, 2);
      if (one === undefined || two === undefined) throw new Error('Expected 2 forms');
      await gateway.setAside(person, { ref: one.ref }, NEVER_STOPS);
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([two]);
      await gateway.markSent(person, { ref: two.ref }, NEVER_STOPS);
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      const { requests } = await gateway.readRecord(person);
      expect(requests).toMatchObject([
        { ref: two.ref, state: 'sent', via: 'form', sentAt: expect.any(Date) as Date },
      ]);
      expect(requests[0]).not.toHaveProperty('sentLetter');
    });

    it.for(
      DECISIONS.flatMap(
        (decide) =>
          [
            [decide, 'before it began'],
            [decide, 'while it runs'],
          ] as const,
      ),
    )('%s changes nothing when it is told to stop %s', async ([decide, when], test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter] = await twoLetters(harness);
      const before = await gateway.readRecord(person);
      const controller = new AbortController();
      const abort = (): void => {
        controller.abort();
      };
      if (when === 'while it runs') harness.whileNextJobRuns(abort);
      else abort();
      await expect(
        gateway[decide](person, nameOf(letter), controller.signal),
      ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
      expect(await gateway.readRecord(person)).toEqual(before);
      // It can be done again.
      await gateway[decide](person, nameOf(letter), NEVER_STOPS);
      expect((await gateway.readRecord(person)).waiting).toHaveLength(1);
    });
  });

  describe('[upstream-contract] listForms', () => {
    it('gives the page and what to enter, and writes no new form sheet', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      await gateway.setProfile(
        person,
        {
          name: 'Zoë Example',
          email: 'requests@example.org',
          otherEmails: ['zoe@example.org', 'zoe@example.net'],
          replyOnly: true,
          city: 'Hobart',
          place: 'australia',
        },
        NEVER_STOPS,
      );
      const [form] = await formsOf(harness, 1);
      const before = await gateway.readRecord(person);
      const [request] = before.requests;

      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([form]);

      expect(form).toEqual({
        ref: request?.ref,
        brokerName: request?.brokerName,
        page: expect.stringMatching(/^https:\/\//) as string,
        enter: {
          name: 'Zoë Example',
          email: 'zoe@example.org',
          email2: 'zoe@example.net',
          city: 'Hobart',
          request_text: request?.formText,
        },
      });
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it('is empty while no form waits, and refuses a person without details', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person, newPerson } = harness;
      const [letter] = await twoLetters(harness);
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      await harness.letterWent(letter.ref);
      await harness.brokerAsksFor('their form', letter.ref);
      expect(await gateway.listForms(person, NEVER_STOPS)).toMatchObject([
        { ref: letter.ref, brokerName: letter.brokerName, page: 'https://alpha.example.org' },
      ]);
      await expect(gateway.listForms(newPerson, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      expect((await gateway.readRecord(newPerson)).fingerprint).toBeUndefined();
    });
  });

  describe('[action-cards] reportForm', () => {
    it('that demands an ID ends it, when the broker has no address', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await formsOf(harness, 2);
      if (one === undefined || two === undefined) throw new Error('Expected 2 forms');
      const before = await gateway.readRecord(person);
      await gateway.reportForm(person, one.ref, 'demands-id', NEVER_STOPS);
      expect(await requestIn(harness, one.ref)).toMatchObject({ state: 'id_wall' });
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([two]);
      const after = await gateway.readRecord(person);
      expect(others(after, one.ref)).toEqual(others(before, one.ref));
      expect(after.waiting).toEqual([]);
    });

    it.for(['broken', 'asks-for-more'] as const)(
      'that is %s puts it on hold until the person tries again, when the broker has no address',
      async (problem, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [form] = await formsOf(harness, 1);
        if (form === undefined) throw new Error('Expected a form');
        const tryAgain = (): Promise<void> =>
          gateway.reportForm(person, form.ref, 'try-again', NEVER_STOPS);
        await expect(tryAgain()).rejects.toMatchObject(REFUSED);

        await gateway.reportForm(person, form.ref, problem, NEVER_STOPS);
        expect(await requestIn(harness, form.ref)).toMatchObject({ state: 'form_blocked' });
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);

        await tryAgain();
        expect(await requestIn(harness, form.ref)).toMatchObject({ state: 'draft', via: 'form' });
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([form]);
      },
    );

    it.for([
      ['demands-id', 'answer-wants_id', 'answered'],
      ['broken', 'answer-form_broken', 'form_followup'],
      ['asks-for-more', 'answer-form_details', 'form_followup'],
    ] as const)(
      'that %s writes an answer when a letter went before, and never sends it',
      async ([problem, followUp, state], test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [letter, other] = await twoLetters(harness);
        await harness.letterWent(letter.ref);
        await harness.brokerAsksFor('their form', letter.ref);
        const forms = await gateway.listForms(person, NEVER_STOPS);

        await gateway.reportForm(person, letter.ref, problem, NEVER_STOPS);

        const { waiting } = await gateway.readRecord(person);
        expect(waiting).toMatchObject([
          { ref: letter.ref, followUp, kind: 'answer', to: letter.to },
          { ref: other.ref, kind: 'first-letter' },
        ]);
        expect(await requestIn(harness, letter.ref)).toMatchObject({ state });
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);

        await gateway.setAside(person, { ref: letter.ref, followUp }, NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual([other]);
        // The form is back when the answer was about how it works.
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual(
          state === 'form_followup' ? forms : [],
        );
      },
    );

    it('is refused for a letter that waits and for a request that is not there', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter] = await twoLetters(harness);
      const before = await gateway.readRecord(person);
      for (const [ref, problem] of [
        [letter.ref, 'demands-id'],
        [letter.ref, 'broken'],
        [asRequestRef('req-00000000'), 'broken'],
      ] as const) {
        await expect(gateway.reportForm(person, ref, problem, NEVER_STOPS)).rejects.toMatchObject(
          REFUSED,
        );
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });
  });

  describe('[reply-classes] addReply', () => {
    it('records a reply for the request that was given, or that its text names', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await twoLetters(harness);
      for (const { ref } of [one, two]) await harness.letterWent(ref);

      expect(
        await gateway.addReply(
          person,
          { ref: one.ref, text: BROKER_WRITES['says it is deleted'] },
          NEVER_STOPS,
        ),
      ).toEqual({ recorded: true, reply: { ref: one.ref, kind: 'done' } });
      expect(await requestIn(harness, one.ref)).toMatchObject({ state: 'done' });
      expect(await requestIn(harness, two.ref)).toMatchObject({ state: 'sent' });

      const text = `Re: Request [${two.ref.toUpperCase()}]\n\n${BROKER_WRITES['asks for an ID']}`;
      expect(await gateway.addReply(person, { text }, NEVER_STOPS)).toEqual({
        recorded: true,
        reply: { ref: two.ref, kind: 'wants_id' },
      });
      expect((await gateway.readRecord(person)).waiting).toMatchObject([
        { ref: two.ref, followUp: 'answer-wants_id' },
      ]);
    });

    it('gives the answer that waits nowhere, because the broker has no address', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [form] = await formsOf(harness, 1);
      if (form === undefined) throw new Error('Expected a form');
      const { ref } = form;
      await gateway.markSent(person, { ref }, NEVER_STOPS);
      expect(
        await gateway.addReply(person, { ref, text: BROKER_WRITES['asks for an ID'] }, NEVER_STOPS),
      ).toEqual({
        recorded: true,
        reply: {
          ref,
          kind: 'wants_id',
          unsendableAnswer: {
            subject: expect.stringContaining(ref) as string,
            text: expect.stringContaining('You have asked for an identity document.') as string,
          },
        },
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([]);
    });

    it('records nothing while the letter or form of the request waits', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [again, waits] = await twoLetters(harness);
      await harness.letterWent(again.ref);
      await harness.brokerAsksFor('another address', again.ref);
      const [form] = await formsOf(harness, 1);
      if (form === undefined) throw new Error('Expected a form');
      const before = await gateway.readRecord(person);
      expect(before.waiting).toHaveLength(2);
      const says = BROKER_WRITES['says it is deleted'];
      for (const [ref, reply] of [
        [waits.ref, { ref: waits.ref, text: says }],
        [waits.ref, { text: `${says} ${waits.ref}` }],
        [again.ref, { ref: again.ref, text: says }],
        [form.ref, { ref: form.ref, text: says }],
      ] as const) {
        expect(await gateway.addReply(person, reply, NEVER_STOPS)).toEqual({
          recorded: false,
          because: 'still-waits',
          ref,
        });
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it('asks which request it answers when that is not clear, and records nothing', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await twoLetters(harness);
      for (const { ref } of [one, two]) await harness.letterWent(ref);
      const before = await gateway.readRecord(person);
      const says = BROKER_WRITES['says it is deleted'];
      for (const [reply, mayAnswer] of [
        [{ text: `${says} The team at Alpha Synthetic` }, [one.ref]],
        [{ text: `${says} privacy@bravo.example.org` }, [two.ref]],
        [{ text: `${says} Your reference: req-00000000` }, []],
        // It was given one request, and the text names another.
        [{ ref: one.ref, text: `${says} Your reference: ${two.ref}` }, [two.ref]],
      ] as const) {
        expect(await gateway.addReply(person, reply, NEVER_STOPS)).toEqual({
          recorded: false,
          because: 'which-request',
          mayAnswer,
        });
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it('refuses an empty reply, and one to a request that is not there', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      const before = await gateway.readRecord(person);
      for (const reply of [
        { ref: letter.ref, text: ' \n' },
        { ref: asRequestRef('req-00000000'), text: BROKER_WRITES['says it is deleted'] },
        { ref: asRequestRef(''), text: BROKER_WRITES['says it is deleted'] },
      ]) {
        await expect(gateway.addReply(person, reply, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });
  });
}
