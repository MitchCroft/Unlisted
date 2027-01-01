import {
  asRequestRef,
  type LetterId,
  type RequestRef,
  type ShownForm,
  type ShownLetter,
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
  await gateway.prepare(
    person,
    { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
    NEVER_STOPS,
  );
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
  await gateway.prepare(
    person,
    { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms },
    NEVER_STOPS,
  );
  const listed = await gateway.listForms(person, NEVER_STOPS);
  expect(listed).toHaveLength(forms);
  return [...listed];
}

/** The form of a request, as the person is shown it. */
async function shownForm(harness: GatewayHarness, ref: RequestRef): Promise<ShownForm> {
  const { formText } = await requestIn(harness, ref);
  if (formText === undefined) throw new Error('Expected a form');
  return { ref, formText };
}

/** An answer that waits, as the person is shown it. */
async function shownFollowUp(
  { gateway, person }: GatewayHarness,
  { ref, followUp }: LetterId,
): Promise<WaitingLetter> {
  const { waiting } = await gateway.readRecord(person);
  const letter = waiting.find((each) => each.ref === ref && each.followUp === followUp);
  if (letter === undefined) throw new Error('Expected a follow-up');
  return letter;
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

        await gateway[decide](person, letter, NEVER_STOPS);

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

        await gateway[decide](person, answer, NEVER_STOPS);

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

        await gateway[decide](person, reminder, NEVER_STOPS);
        expect((await gateway.readRecord(person)).waiting).toEqual([first]);
        // A reminder that did not go does not count as one.
        const request = await requestIn(harness, answer.ref);
        expect(request.remindedAt !== undefined).toBe(decide === 'markSent');
        expect(request).toMatchObject(
          decide === 'markSent'
            ? { answer: 'sent', reminder: 'sent' }
            : { answer: 'set_aside', reminder: 'not_written' },
        );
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
        const answer = await shownFollowUp(harness, {
          ref: asked.ref,
          followUp: 'answer-wants_id',
        });
        for (const [each, left] of [
          [answer, [letter]],
          [letter, []],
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
        await expect(gateway[decide](person, letter, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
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
          gateway[decide](person, { ...one, ...name }, NEVER_STOPS),
          JSON.stringify(name),
        ).rejects.toMatchObject(REFUSED);
      }
      expect(await gateway.readRecord(person)).toEqual(before);
    });

    it.for(DECISIONS)(
      '%s takes a letter, an answer or a form only as the person was shown it',
      async (decide, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [asked, letter] = await twoLetters(harness);
        await harness.letterWent(asked.ref);
        await harness.brokerAsksFor('an ID', asked.ref);
        const answer = await shownFollowUp(harness, {
          ref: asked.ref,
          followUp: 'answer-wants_id',
        });
        const [listed] = await formsOf(harness, 1);
        if (listed === undefined) throw new Error('Expected a form');
        const form = await shownForm(harness, listed.ref);
        const before = await gateway.readRecord(person);
        const others: readonly ShownLetter[] = [
          { ...letter, to: 'privacy@old.example.org' },
          { ...letter, subject: `${letter.subject}.` },
          { ...letter, text: letter.text.replace('Zoë', 'Zoe') },
          { ...answer, text: `${answer.text}\n` },
          { ref: letter.ref, formText: letter.text },
          { ref: letter.ref, formText: form.formText },
          { ...form, formText: `${form.formText}.` },
          { ...letter, ref: form.ref },
          { ...letter, ref: form.ref, text: form.formText },
        ];
        for (const other of others) {
          await expect(
            gateway[decide](person, other, NEVER_STOPS),
            JSON.stringify(other),
          ).rejects.toMatchObject(REFUSED);
        }
        expect(await gateway.readRecord(person)).toEqual(before);

        // As it came back from a browser, with its fields in another order.
        const sameLetter = Object.fromEntries(Object.entries(letter).reverse()) as WaitingLetter;
        for (const same of [sameLetter, answer, form]) {
          await gateway[decide](person, same, NEVER_STOPS);
        }
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      },
    );

    it('a letter that goes again cannot be set aside, and can be marked as sent', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [letter, other] = await twoLetters(harness);
      await harness.letterWent(letter.ref);
      harness.waitingTimeIsOver();
      await harness.brokerAsksFor('another address', letter.ref);
      const before = await gateway.readRecord(person);
      const { sentAt, sentLetter } = await requestIn(harness, letter.ref);

      const again = before.waiting.find(({ ref }) => ref === letter.ref);
      if (again === undefined) throw new Error('Expected it again');
      expect(again).toEqual({ ...letter, to: expect.stringMatching(/^dpo@/) as string });

      // What went to the first address is not what waits.
      await expect(gateway.markSent(person, letter, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      await expect(gateway.setAside(person, again, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      expect(await gateway.readRecord(person)).toEqual(before);

      await gateway.markSent(person, again, NEVER_STOPS);
      expect((await gateway.readRecord(person)).waiting).toEqual([other]);
      expect(await requestIn(harness, letter.ref)).toMatchObject({
        state: 'sent',
        sentAt,
        sentLetter,
        reminder: 'not_written',
        // Upstream gives the broker 30 days more, and the first letter keeps its time.
        reminderAfterDays: 70,
      });
    });

    it('take one form of a broker without an address, and leave the others', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [one, two] = await formsOf(harness, 2);
      if (one === undefined || two === undefined) throw new Error('Expected 2 forms');
      const [first, second] = [
        await shownForm(harness, one.ref),
        await shownForm(harness, two.ref),
      ];
      await gateway.setAside(person, first, NEVER_STOPS);
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([two]);
      await gateway.markSent(person, second, NEVER_STOPS);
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
      await expect(gateway[decide](person, letter, controller.signal)).rejects.toMatchObject({
        name: 'UpstreamError',
        problem: 'not-finished',
      });
      expect(await gateway.readRecord(person)).toEqual(before);
      // It can be done again.
      await gateway[decide](person, letter, NEVER_STOPS);
      expect((await gateway.readRecord(person)).waiting).toHaveLength(1);
    });
  });
}

export function describeFormsAndRepliesContract(create: CreateGatewayHarness): void {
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
        const { replyLines } = await requestIn(harness, letter.ref);

        await gateway.reportForm(person, letter.ref, problem, NEVER_STOPS);

        // The person said it, and the company wrote nothing.
        expect(replyLines).toHaveLength(1);
        expect((await requestIn(harness, letter.ref)).replyLines).toEqual(replyLines);

        const { waiting } = await gateway.readRecord(person);
        expect(waiting).toMatchObject([
          { ref: letter.ref, followUp, kind: 'answer', to: letter.to },
          { ref: other.ref, kind: 'first-letter' },
        ]);
        expect(await requestIn(harness, letter.ref)).toMatchObject({ state });
        expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);

        const written = await shownFollowUp(harness, { ref: letter.ref, followUp });
        await gateway.setAside(person, written, NEVER_STOPS);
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

    it.for(['asks for an ID', 'has received it', 'asks for its form'] as const)(
      'changes nothing when a broker that deleted it %s after that, as an automatic mail does',
      async (what, test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [{ ref }] = await twoLetters(harness);
        await harness.letterWent(ref);
        const add = (text: string): Promise<unknown> =>
          gateway.addReply(person, { ref, text }, NEVER_STOPS);
        await add(BROKER_WRITES['says it is deleted']);
        const before = await gateway.readRecord(person);

        expect(await add(BROKER_WRITES[what])).toMatchObject({ recorded: true });

        const after = await gateway.readRecord(person);
        expect(after.waiting).toEqual(before.waiting);
        // The history says that it came, and nothing else is another.
        const was = before.requests.find((request) => request.ref === ref);
        const now = await requestIn(harness, ref);
        const withoutHistory = { log: [], replyLines: [] };
        expect({ ...now, ...withoutHistory }).toEqual({ ...was, ...withoutHistory });
        expect(now.replyLines).toHaveLength((was?.replyLines?.length ?? 0) + 1);
      },
    );

    it('changes nothing when a broker points to its form again after the person submitted it', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [{ ref }] = await twoLetters(harness);
      await harness.letterWent(ref);
      const add = (text: string): Promise<unknown> =>
        gateway.addReply(person, { ref, text }, NEVER_STOPS);
      await add(BROKER_WRITES['asks for its form']);
      await gateway.markSent(person, await shownForm(harness, ref), NEVER_STOPS);
      const sent = await requestIn(harness, ref);

      expect(await add(BROKER_WRITES['asks for its form'])).toEqual({
        recorded: true,
        reply: { ref, kind: 'use_form' },
      });

      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      const { state, dueAt } = await requestIn(harness, ref);
      expect({ state, dueAt }).toEqual({ state: 'sent', dueAt: sent.dueAt });

      // An answer that waits is about something else, so it waits on.
      await add(BROKER_WRITES['asks for an ID']);
      const { waiting } = await gateway.readRecord(person);
      expect(waiting).toMatchObject([{ ref, followUp: 'answer-wants_id' }, {}]);
      await add(BROKER_WRITES['asks for its form']);
      expect((await gateway.readRecord(person)).waiting).toEqual(waiting);
      expect(await requestIn(harness, ref)).toMatchObject({ state: 'answered', answer: 'queued' });
    });

    it('gives the answer that waits nowhere, because the broker has no address', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [form] = await formsOf(harness, 1);
      if (form === undefined) throw new Error('Expected a form');
      const { ref } = form;
      await gateway.markSent(person, await shownForm(harness, ref), NEVER_STOPS);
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
