import {
  NOTHING_KEPT_BACK,
  type KeptBack,
  type PersonProfile,
  type RequestRef,
  type UpstreamRequest,
} from '@unlisted/core';
import { NEVER_STOPS } from '@unlisted/testing';
import { describe, expect, it, type TestContext } from 'vitest';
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
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 3, forms: 2 },
          NEVER_STOPS,
        ),
      ).toEqual({ letters: 3, forms: 2, reminders: 0, takenOut: 0, notTakenOut: [] });
      const { requests, waiting } = await gateway.readRecord(person);
      expect(requests.map(({ state }) => state)).toEqual(requests.map(() => 'draft'));
      expect(requests.filter(({ via }) => via === 'email')).toHaveLength(3);
      expect(requests.filter(({ via }) => via === 'form')).toHaveLength(2);
      expect(waiting).toHaveLength(3);
      for (const { text } of waiting) expect(text).toContain('Full legal name: Zoë Example\n');
    });

    it('says how many letters are there while it writes them', async (test) => {
      const { gateway, person } = await newPersonIn(await create(test.onTestFinished));
      const heard: number[] = [];
      const { letters, forms } = await gateway.prepare(
        person,
        { brokers: 'people-search', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
        (count) => heard.push(count),
      );
      expect(forms).toBeGreaterThan(0);
      expect(heard.at(-1)).toBe(letters);
      expect(heard).toEqual([...new Set(heard)].sort((one, other) => one - other));
      expect((await gateway.readRecord(person)).waiting).toHaveLength(letters);
    });

    it('writes only to people-search brokers for the small set, and to every broker for all', async (test) => {
      const harness = await newPersonIn(await create(test.onTestFinished));
      const { gateway, person } = harness;
      const isSmall = ({ brokerKey }: UpstreamRequest): boolean =>
        harness.isPeopleSearch(brokerKey);

      const small = await gateway.prepare(
        person,
        { brokers: 'people-search', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      );
      const first = (await gateway.readRecord(person)).requests;
      expect(small.letters).toBeGreaterThan(1);
      expect(small.forms).toBeGreaterThan(0);
      expect(first).toHaveLength(small.letters + small.forms);
      expect(first.every(isSmall)).toBe(true);

      const all = await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [] },
        NEVER_STOPS,
      );
      const { requests } = await gateway.readRecord(person);
      expect(all.letters).toBeGreaterThan(1);
      expect(all.forms).toBeGreaterThan(0);
      expect(requests).toHaveLength(first.length + all.letters + all.forms);
      expect(requests.slice(0, first.length)).toEqual(first);
      expect(requests.slice(first.length).some(isSmall)).toBe(false);
      expect(new Set(requests.map(({ brokerKey }) => brokerKey)).size).toBe(requests.length);

      expect(
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [] },
          NEVER_STOPS,
        ),
      ).toEqual({
        letters: 0,
        forms: 0,
        reminders: 0,
        takenOut: 0,
        notTakenOut: [],
      });
    });

    it('writes none of what it is told to write none of', async (test) => {
      const { gateway, person } = await newPersonIn(await create(test.onTestFinished));
      const none = { letters: 0, forms: 0, reminders: 0, takenOut: 0, notTakenOut: [] };
      expect(
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
          NEVER_STOPS,
        ),
      ).toEqual(none);
      expect(
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 1 },
          NEVER_STOPS,
        ),
      ).toEqual({ ...none, forms: 1 });
      expect(
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 1, forms: 0 },
          NEVER_STOPS,
        ),
      ).toEqual({ ...none, letters: 1 });
      expect((await gateway.readRecord(person)).requests).toHaveLength(2);
    });

    it('writes one reminder when a broker did not answer in time, and none after that', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      const [late, waits] = await twoLetters(harness);
      expect(await requestIn(harness, late.ref)).toMatchObject({ reminder: 'none' });
      expect(await requestIn(harness, late.ref)).not.toHaveProperty('reminderAfterDays');
      await harness.letterWent(late.ref);
      expect(await requestIn(harness, late.ref)).toMatchObject({
        reminder: 'not_written',
        reminderAfterDays: 30,
      });
      const nothingNew = {
        brokers: 'all',
        workContacts: false,
        mayHaveGone: [],
        letters: 0,
        forms: 0,
      } as const;
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 0,
      });

      harness.waitingTimeIsOver();
      // The last look for replies failed, so the company may have answered.
      const none = { ...nothingNew, withoutReminders: true };
      const before = await gateway.readRecord(person);
      expect(await gateway.prepare(person, none, NEVER_STOPS)).toMatchObject({ reminders: 0 });
      expect((await gateway.readRecord(person)).waiting).toEqual(before.waiting);
      expect(await requestIn(harness, late.ref)).toMatchObject({ reminder: 'not_written' });

      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toEqual({
        letters: 0,
        forms: 0,
        reminders: 1,
        takenOut: 0,
        notTakenOut: [],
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
      expect(await requestIn(harness, late.ref)).toMatchObject({
        reminder: 'queued',
        reminderAfterDays: 30,
        remindedAt: expect.any(Date) as Date,
      });
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 0,
      });
    });

    describe('[review-approve] a reminder that must not go', () => {
      const NOTHING_NEW = {
        ...{ brokers: 'all' as const, workContacts: false, mayHaveGone: [] },
        ...{ letters: 0, forms: 0 },
      };
      const leftOut = (...refs: readonly RequestRef[]): KeptBack => ({
        requests: new Map(refs.map((ref) => [ref, { reason: 'left-out', since: undefined }])),
        damaged: [],
      });
      const waitingIn = async ({ gateway, person }: GatewayHarness) =>
        (await gateway.readRecord(person)).waiting.map(({ ref, followUp }) => [ref, followUp]);
      /** Two companies got a letter, and none of them answered in time. */
      const twoThatAreLate = async (test: TestContext) => {
        const harness = await create(test.onTestFinished);
        const [one, other] = await twoLetters(harness);
        await harness.letterWent(one.ref);
        await harness.letterWent(other.ref);
        harness.waitingTimeIsOver();
        return { harness, one: one.ref, other: other.ref };
      };

      it('does not wait after upstream wrote it, each time, and every other one does', async (test) => {
        const { harness, one, other } = await twoThatAreLate(test);
        const { gateway, person } = harness;
        const what = { ...NOTHING_NEW, keptBack: leftOut(one) };
        for (const reminders of [1, 0, 0]) {
          expect(await gateway.prepare(person, what, NEVER_STOPS)).toMatchObject({ reminders });
          expect(await waitingIn(harness)).toEqual([[other, 'reminder']]);
          expect(await requestIn(harness, one)).toMatchObject({ reminder: 'not_written' });
          expect(await requestIn(harness, one)).not.toHaveProperty('remindedAt');
        }
      });

      it('is taken out when it waits from a job that was cut off, also when none are written now', async (test) => {
        const { harness, one, other } = await twoThatAreLate(test);
        const { gateway, person } = harness;
        for (const more of [{}, { withoutReminders: true }]) {
          await gateway.prepare(person, NOTHING_NEW, NEVER_STOPS);
          expect(await waitingIn(harness)).toHaveLength(2);
          const what = { ...NOTHING_NEW, ...more, keptBack: leftOut(one) };
          expect(await gateway.prepare(person, what, NEVER_STOPS)).toMatchObject({ reminders: 0 });
          expect(await waitingIn(harness)).toEqual([[other, 'reminder']]);
        }
      });

      it('is every one while what is stored about them is damaged, and no other letter', async (test) => {
        const { harness } = await twoThatAreLate(test);
        const { gateway, person } = harness;
        const before = await waitingIn(harness);
        const keptBack = { requests: new Map(), damaged: ['reminder_kept_back.request_ref'] };
        const what = { ...NOTHING_NEW, letters: 1, keptBack };
        const { letters, reminders } = await gateway.prepare(person, what, NEVER_STOPS);
        expect(reminders).toBe(0);
        expect(await waitingIn(harness)).toHaveLength(before.length + letters);
        expect((await waitingIn(harness)).every(([, followUp]) => followUp === undefined)).toBe(
          true,
        );
      });

      it('is written again once it may go', async (test) => {
        const { harness, one } = await twoThatAreLate(test);
        const { gateway, person } = harness;
        await gateway.prepare(person, { ...NOTHING_NEW, keptBack: leftOut(one) }, NEVER_STOPS);
        expect(await gateway.prepare(person, NOTHING_NEW, NEVER_STOPS)).toMatchObject({
          reminders: 1,
        });
        expect(await requestIn(harness, one)).toMatchObject({ reminder: 'queued' });
      });
    });

    describe('[schedule] writing only the reminders that are due', () => {
      const due = (keptBack = NOTHING_KEPT_BACK) => ({ keptBack, now: new Date() });
      const waitingIn = async ({ gateway, person }: GatewayHarness) =>
        (await gateway.readRecord(person)).waiting.map(({ ref, followUp }) => [ref, followUp]);

      it('writes none before the time is over, then one for each company, and nothing else ever', async (test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [late, waits] = await twoLetters(harness);
        await harness.letterWent(late.ref);
        const before = await gateway.readRecord(person);
        expect(await gateway.writeReminders(person, due(), NEVER_STOPS)).toEqual({ reminders: 0 });
        expect((await gateway.readRecord(person)).requests).toEqual(before.requests);

        harness.waitingTimeIsOver();
        expect(await gateway.writeReminders(person, due(), NEVER_STOPS)).toEqual({ reminders: 1 });
        expect(await waitingIn(harness)).toEqual([
          [late.ref, 'reminder'],
          [waits.ref, undefined],
        ]);
        expect(await requestIn(harness, late.ref)).toMatchObject({ reminder: 'queued' });
        for (let day = 0; day < 3; day += 1) {
          expect(await gateway.writeReminders(person, due(), NEVER_STOPS)).toEqual({
            reminders: 0,
          });
        }
        const { requests } = await gateway.readRecord(person);
        expect(requests).toHaveLength(before.requests.length);
        expect(await waitingIn(harness)).toHaveLength(2);
      });

      it('leaves one out that must not go, day after day, without a line more in its history', async (test) => {
        const harness = await create(test.onTestFinished);
        const { gateway, person } = harness;
        const [one, other] = await twoLetters(harness);
        await harness.letterWent(one.ref);
        await harness.letterWent(other.ref);
        harness.waitingTimeIsOver();
        const keptBack: KeptBack = {
          requests: new Map([[one.ref, { reason: 'left-out', since: undefined }]]),
          damaged: [],
        };
        expect(await gateway.writeReminders(person, due(keptBack), NEVER_STOPS)).toEqual({
          reminders: 1,
        });
        const linesOf = async () => (await requestIn(harness, one.ref)).log.length;
        const lines = await linesOf();
        for (let day = 0; day < 3; day += 1) {
          expect(await gateway.writeReminders(person, due(keptBack), NEVER_STOPS)).toEqual({
            reminders: 0,
          });
          expect(await waitingIn(harness)).toEqual([[other.ref, 'reminder']]);
        }
        expect(await linesOf()).toBe(lines);
        expect(await gateway.writeReminders(person, due(), NEVER_STOPS)).toEqual({ reminders: 1 });
        // And it is taken out again when somebody leaves it out only now.
        await gateway.writeReminders(person, due(keptBack), NEVER_STOPS);
        expect(await waitingIn(harness)).toEqual([[other.ref, 'reminder']]);
      });

      it('refuses a person without details', async (test) => {
        const { gateway, newPerson } = await create(test.onTestFinished);
        await expect(gateway.writeReminders(newPerson, due(), NEVER_STOPS)).rejects.toMatchObject(
          REFUSED,
        );
      });
    });

    it('makes the reminder a form when the broker has no address, and that can only be submitted', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      harness.publishBrokerList();
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 1 },
        NEVER_STOPS,
      );
      const [first] = (await gateway.readRecord(person)).requests;
      if (first?.formText === undefined) throw new Error('Expected a form');
      const { ref, formText } = first;
      await gateway.markSent(person, { ref, formText }, NEVER_STOPS);
      expect(await requestIn(harness, ref)).toMatchObject({
        reminder: 'not_written',
        reminderAfterDays: 30,
      });

      harness.waitingTimeIsOver();
      const nothingNew = {
        brokers: 'all',
        workContacts: false,
        mayHaveGone: [],
        letters: 0,
        forms: 0,
      } as const;
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 1,
      });
      const reminded = await requestIn(harness, ref);
      expect(reminded).toMatchObject({
        state: 'form',
        via: 'form',
        reminder: 'queued',
        remindedAt: expect.any(Date) as Date,
      });
      expect((await gateway.readRecord(person)).waiting).toEqual([]);
      expect(await gateway.listForms(person, NEVER_STOPS)).toMatchObject([{ ref }]);
      const form = { ref, formText: reminded.formText ?? '' };
      expect(form.formText).not.toBe(formText);
      // The person sees another text than the first time, so the first form is not this one.
      for (const [decide, shown] of [
        ['markSent', { ref, formText }],
        ['setAside', form],
      ] as const) {
        await expect(gateway[decide](person, shown, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      }
      expect(await requestIn(harness, ref)).toEqual(reminded);

      // It still waits while the person has a problem with it.
      await gateway.reportForm(person, ref, 'broken', NEVER_STOPS);
      expect(await requestIn(harness, ref)).toMatchObject({
        state: 'form_blocked',
        reminder: 'queued',
      });
      await expect(gateway.markSent(person, form, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
      await gateway.reportForm(person, ref, 'try-again', NEVER_STOPS);

      await gateway.markSent(person, form, NEVER_STOPS);
      expect(await requestIn(harness, ref)).toMatchObject({
        state: 'sent',
        sentAt: first.sentAt ?? (expect.any(Date) as Date),
        reminder: 'sent',
        // Upstream gives the broker 14 days after a reminder, and counts from the first form.
        reminderAfterDays: 54,
      });
      expect(await gateway.prepare(person, nothingNew, NEVER_STOPS)).toMatchObject({
        reminders: 0,
      });
    });

    it('says that the reminder never went when the broker answers before its form was submitted', async (test) => {
      const harness = await create(test.onTestFinished);
      const { gateway, person } = harness;
      harness.publishBrokerList();
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 1 },
        NEVER_STOPS,
      );
      const [first] = (await gateway.readRecord(person)).requests;
      if (first?.formText === undefined) throw new Error('Expected a form');
      const { ref, formText } = first;
      await gateway.markSent(person, { ref, formText }, NEVER_STOPS);
      harness.waitingTimeIsOver();
      await gateway.prepare(
        person,
        { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
        NEVER_STOPS,
      );
      const reminded = await requestIn(harness, ref);
      expect(reminded.reminder).toBe('queued');

      await harness.brokerAsksFor('an ID', ref);
      expect(await requestIn(harness, ref)).toMatchObject({
        state: 'answered',
        reminder: 'never_went',
        remindedAt: reminded.remindedAt,
      });
      expect(await gateway.listForms(person, NEVER_STOPS)).toEqual([]);
      const form = { ref, formText: reminded.formText ?? '' };
      await expect(gateway.markSent(person, form, NEVER_STOPS)).rejects.toMatchObject(REFUSED);
    });

    it('refuses a person without details, and makes no record of them', async (test) => {
      const { gateway, newPerson, publishBrokerList } = await create(test.onTestFinished);
      publishBrokerList();
      await expect(
        gateway.prepare(
          newPerson,
          { brokers: 'people-search', workContacts: false, mayHaveGone: [] },
          NEVER_STOPS,
        ),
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
          gateway.prepare(
            person,
            { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 1 },
            controller.signal,
          ),
        ).rejects.toMatchObject({ name: 'UpstreamError', problem: 'not-finished' });
        expect(await gateway.readRecord(person)).toEqual(before);
      },
    );
  });
}
