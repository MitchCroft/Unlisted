import { networkInterfaces } from 'node:os';
import { DAYS_AFTER_REMINDER } from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { readUpstreamRecord, readUpstreamState } from '../state/index.js';

// What the words for a waiting request rest on: when upstream reminds, what it records then, and what
// becomes of an answer (docs/research/upstream-findings.md, section 7), on the real pinned release.
const upstreamDirectory = liveUpstreamDirectory('the reminders contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.net',
  website: 'https://alpha.example.net/privacy',
};
const DAY = 86_400;
const ID_DEMAND = 'Please send a copy of your government-issued photo ID.';
const USE_FORM = 'Please use our online privacy request form.';
const RECEIPT = 'We have received your request and will respond within 30 days.';
const OPTED_OUT = 'You have been successfully opted out of the sale of your personal information.';

interface Chased {
  readonly reminders: readonly { readonly ref: string }[];
  readonly complaints: readonly { readonly regulator: string; readonly why: string }[];
}

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream reminders (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      /** A person whose one letter was sent and is a day past upstream's waiting time. */
      async function overdue(test: TestContext, place = 'australia'): Promise<[Person, Letter]> {
        const person = await Person.create(upstream, test.onTestFinished, {
          brokers: [ALPHA],
          profile: { place },
        });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        change(person, letter, { due_at: daysAgo(1) });
        return [person, letter];
      }

      const daysAgo = (days: number): number => Math.floor(Date.now() / 1000) - days * DAY;

      function change(person: Person, { ref }: Letter, keys: Record<string, unknown>): void {
        person.editState((state) => Object.assign(state.requests[ref] ?? {}, keys));
      }

      /** The broker's record loses its email address, so it can be reached only through its form. */
      function removeAddress(person: Person): void {
        person.editState((state) => {
          const { brokers } = state as unknown as { brokers: Record<string, { email: string }> };
          for (const broker of Object.values(brokers)) broker.email = '';
        });
      }

      const reply = (person: Person, { ref }: Letter, text: string): Promise<unknown> =>
        person.call('fdb_read_reply', { ref, text });

      const chase = async (person: Person): Promise<Chased> =>
        (await person.call('fdb_chase')) as Chased;

      const queued = async (person: Person): Promise<string[]> =>
        (await readUpstreamState(person.home)).queuedMail.map(({ label }) => label);

      it('writes no reminder before the waiting time is over', async (test) => {
        const [person, letter] = await overdue(test);
        change(person, letter, { due_at: daysAgo(-1) });
        expect((await chase(person)).reminders).toEqual([]);
        expect(await queued(person)).toEqual([]);
      });

      it('records the reminder when it writes it, and starts the time again when it is sent', async (test) => {
        const [person, letter] = await overdue(test);
        expect((await chase(person)).reminders).toMatchObject([{ ref: letter.ref }]);
        expect((await person.request(letter)).remindedAt).toBeInstanceOf(Date);
        expect(await queued(person)).toEqual(['reminder']);
        expect(person.delivered).toEqual([]);

        // However long it waits in the queue, it is not repeated and nobody is named.
        change(person, letter, { reminded: daysAgo(DAYS_AFTER_REMINDER + 1) });
        expect(await chase(person)).toMatchObject({ reminders: [], complaints: [] });

        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
        expect(await queued(person)).toEqual([]);
        const { remindedAt } = await person.request(letter);
        expect(remindedAt?.getTime()).toBeGreaterThan(daysAgo(1) * 1000);
      });

      it.for([
        ['australia', ['the Office of the Australian Information Commissioner (OAIC)']],
        ['other', []],
      ] as const)(
        'reminds once, then names the regulator after 14 days where the place has one: %s',
        async ([place, regulators], test) => {
          const [person, letter] = await overdue(test, place);
          await chase(person);
          await person.call('fdb_mark_sent', { refs: letter.ref });

          change(person, letter, { reminded: daysAgo(DAYS_AFTER_REMINDER - 1) });
          expect(await chase(person)).toMatchObject({ reminders: [], complaints: [] });

          change(person, letter, { reminded: daysAgo(DAYS_AFTER_REMINDER + 1) });
          const { reminders, complaints } = await chase(person);
          expect(reminders).toEqual([]);
          expect(complaints.map(({ regulator }) => regulator)).toEqual(regulators);
          expect(await queued(person)).toEqual([]);
          // Only the answer to this call says so: the request itself still reads as waiting.
          expect(await person.states([letter])).toEqual(['sent']);
        },
      );

      /** Overdue, and its reminder went too. */
      async function reminded(test: TestContext): Promise<[Person, Letter]> {
        const [person, letter] = await overdue(test);
        await chase(person);
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
        return [person, letter];
      }

      /** Whether upstream names the regulator when the reminder went that many days ago. */
      async function isNamedAfter(days: number, person: Person, letter: Letter): Promise<boolean> {
        change(person, letter, { reminded: daysAgo(days) });
        const { reminders, complaints } = await chase(person);
        expect(reminders).toEqual([]);
        expect(complaints.length).toBeLessThan(2);
        return complaints.length > 0;
      }

      it('does not start the 14 days again when a receipt comes after the reminder', async (test) => {
        const [person, letter] = await reminded(test);
        change(person, letter, { reminded: daysAgo(DAYS_AFTER_REMINDER - 1) });
        const { remindedAt } = await person.request(letter);
        expect(await reply(person, letter, RECEIPT)).toMatchObject({ kind: 'received' });
        expect(await person.request(letter)).toMatchObject({ state: 'acknowledged', remindedAt });

        expect(await isNamedAfter(DAYS_AFTER_REMINDER - 1, person, letter)).toBe(false);
        expect(await isNamedAfter(DAYS_AFTER_REMINDER + 1, person, letter)).toBe(true);
      });

      it('does not start the 14 days again for a demand, but names nobody while the answer waits', async (test) => {
        const [person, letter] = await reminded(test);
        // The answer goes a day before the time is over.
        change(person, letter, { reminded: daysAgo(DAYS_AFTER_REMINDER - 1) });
        const { remindedAt } = await person.request(letter);
        await person.receiveIdDemand(letter);
        expect(await person.request(letter)).toMatchObject({ state: 'answered', remindedAt });
        expect(await queued(person)).toEqual(['answer-wants_id']);
        expect(await isNamedAfter(DAYS_AFTER_REMINDER + 1, person, letter)).toBe(false);

        change(person, letter, { reminded: (remindedAt?.getTime() ?? 0) / 1000 });
        await person.call('fdb_send');
        expect(person.delivered).toHaveLength(2);
        expect(await person.request(letter)).toMatchObject({ state: 'answered', remindedAt });
        expect(await isNamedAfter(DAYS_AFTER_REMINDER - 1, person, letter)).toBe(false);
        expect(await isNamedAfter(DAYS_AFTER_REMINDER + 1, person, letter)).toBe(true);
      });

      it('names nobody at exactly 14 days, and the regulator one second later', async (test) => {
        const now = 1_798_545_600;
        const still = installUpstream(
          upstreamDirectory ?? '',
          `import time\ntime.time = lambda: ${String(now)}.0\n`,
        );
        test.onTestFinished(still.remove);
        const person = await Person.create(still, test.onTestFinished, { brokers: [ALPHA] });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');

        const fourteenDaysAgo = now - DAYS_AFTER_REMINDER * DAY;
        change(person, letter, { due_at: now - 20 * DAY, reminded: fourteenDaysAgo });
        expect(await chase(person)).toMatchObject({ reminders: [], complaints: [] });
        change(person, letter, { reminded: fourteenDaysAgo - 1 });
        expect((await chase(person)).complaints).toHaveLength(1);
      });

      it('forgets a reminder that is set aside, and writes it again', async (test) => {
        const [person, letter] = await overdue(test);
        await chase(person);
        await person.call('fdb_skip_brokers', { text: letter.ref });
        expect(await queued(person)).toEqual([]);
        expect((await person.request(letter)).remindedAt).toBeUndefined();
        expect((await chase(person)).reminders).toHaveLength(1);
      });

      it('writes no reminder to a broker that the person skips, but still answers it', async (test) => {
        const [person, letter] = await overdue(test);
        await person.call('fdb_skip_brokers', { text: ALPHA.name });
        expect((await chase(person)).reminders).toEqual([]);

        await person.receiveIdDemand(letter);
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
      });

      it('keeps the form of a broker that the person skips, but no longer lists it', async (test) => {
        const [person, letter] = await overdue(test);
        await reply(person, letter, USE_FORM);
        expect(await person.call('fdb_forms')).toMatchObject({ forms: [{ ref: letter.ref }] });
        await person.call('fdb_skip_brokers', { text: ALPHA.name });
        expect(await person.states([letter])).toEqual(['form']);
        expect(await person.call('fdb_forms')).toMatchObject({ forms: [] });
      });

      it('makes the waiting time longer over the summer break in New Zealand', async (test) => {
        // Upstream's own clock stands at 29 December 2026, noon UTC.
        const late = installUpstream(
          upstreamDirectory ?? '',
          'import time\ntime.time = lambda: 1798545600.0\n',
        );
        test.onTestFinished(late.remove);
        const person = await Person.create(late, test.onTestFinished, {
          brokers: [ALPHA],
          profile: { place: 'new_zealand' },
        });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        const { sentAt, dueAt } = await person.request(letter);
        const days = ((dueAt?.getTime() ?? 0) - (sentAt?.getTime() ?? 0)) / 1000 / DAY;
        expect(days).toBe(52);
      });

      it('settles an opt-out through a form that also asked for deletion, with deletion unconfirmed', async (test) => {
        const [person, letter] = await overdue(test, 'california');
        await reply(person, letter, USE_FORM);
        expect((await person.request(letter)).body).toContain('delete all personal information');
        await person.call('fdb_mark_sent', { refs: letter.ref });
        expect(await reply(person, letter, OPTED_OUT)).toMatchObject({
          kind: 'suppressed',
          meaning: expect.stringContaining('Deletion is unconfirmed.') as string,
        });
        change(person, letter, { due_at: daysAgo(1) });
        expect((await chase(person)).reminders).toEqual([]);
        expect(await person.call('fdb_status')).toMatchObject({
          by_state: { 'opted out, deletion unconfirmed': 1 },
        });
      });

      it('gives the reminder as a form when the broker has no address, with nothing in the queue', async (test) => {
        const [person, letter] = await overdue(test);
        removeAddress(person);
        expect((await chase(person)).reminders).toHaveLength(1);
        expect(await queued(person)).toEqual([]);
        const waiting = await person.request(letter);
        expect(waiting).toMatchObject({ state: 'form', via: 'form' });
        expect(waiting.remindedAt).toBeInstanceOf(Date);

        await person.call('fdb_mark_sent', { refs: letter.ref });
        const { state, dueAt } = await person.request(letter);
        expect(state).toBe('sent');
        const days = ((dueAt?.getTime() ?? 0) / 1000 - daysAgo(0)) / DAY;
        expect(Math.round(days)).toBe(DAYS_AFTER_REMINDER);
      });

      it.for([
        ['names the regulator', 'stays on the list', 'never_went'],
        ['names nobody', 'is skipped', 'none'],
        ['names nobody', 'is off the list', 'none'],
      ] as const)(
        '%s 14 days after a reminder that never went, when its company %s',
        async ([, company, reminder], test) => {
          const [person, letter] = await overdue(test);
          removeAddress(person);
          expect((await chase(person)).reminders).toHaveLength(1);
          // The demand takes the request out of the forms, so nobody can submit the reminder any more.
          await reply(person, letter, ID_DEMAND);
          expect(await person.call('fdb_forms')).toMatchObject({ forms: [] });
          expect(await person.states([letter])).toEqual(['answered']);
          expect(person.delivered).toEqual([]);
          if (company === 'is skipped') {
            await person.call('fdb_skip_brokers', { text: ALPHA.name });
          } else if (company === 'is off the list') {
            person.editState((state) => {
              const { brokers } = state as unknown as { brokers: Record<string, object> };
              for (const broker of Object.values(brokers))
                Object.assign(broker, { left_out: true });
            });
          }

          const isOnList = company === 'stays on the list';
          expect(await isNamedAfter(DAYS_AFTER_REMINDER - 1, person, letter)).toBe(false);
          expect(await isNamedAfter(DAYS_AFTER_REMINDER + 1, person, letter)).toBe(isOnList);
          const record = await readUpstreamRecord(person.home);
          expect(record?.requests).toMatchObject([{ ref: letter.ref, reminder }]);
        },
      );

      it.for([
        ['sent', 'fdb_send', {}, ['wants_id'], 'Answer wants id sent.'],
        ['set aside', 'fdb_skip_brokers', 'ref', [], 'Answer wants id set aside, not sent.'],
      ] as const)(
        'keeps a request answered after the answer is %s, and tells it only in the log',
        async ([, tool, args, answers, line], test) => {
          const [person, letter] = await overdue(test);
          await person.receiveIdDemand(letter);
          expect(await queued(person)).toEqual(['answer-wants_id']);
          await person.call(tool, args === 'ref' ? { text: letter.ref } : args);

          expect(await queued(person)).toEqual([]);
          const request = await person.request(letter);
          expect(request).toMatchObject({ state: 'answered', answers });
          expect(request.log.at(-1)).toMatch(new RegExp(`^\\d{4}-\\d\\d-\\d\\d {2}${line}$`));
        },
      );

      it('records an answer that it cannot send, because the broker has no address, as answered', async (test) => {
        const [person, letter] = await overdue(test);
        removeAddress(person);
        const read = await reply(person, letter, ID_DEMAND);
        const ours = 'You have asked for an identity document.';
        expect((read as { answer: { body: string } }).answer.body).toContain(ours);
        expect(await queued(person)).toEqual([]);
        const request = await person.request(letter);
        expect(request).toMatchObject({ state: 'answered', answers: ['wants_id'] });
        expect(request.log.at(-1)).toContain('Answer written (wants_id).');

        // Nothing keeps the text, and saying that the person sent it changes nothing.
        expect(person.savedState).not.toContain(ours);
        await person.call('fdb_mark_sent', { refs: letter.ref });
        expect(await person.request(letter)).toEqual(request);
      });

      it('keeps a waiting answer when the broker points to its form again after it was submitted', async (test) => {
        const [person, letter] = await overdue(test);
        await reply(person, letter, USE_FORM);
        await person.call('fdb_mark_sent', { refs: letter.ref });
        await reply(person, letter, ID_DEMAND);
        expect(await queued(person)).toEqual(['answer-wants_id']);
        await reply(person, letter, USE_FORM);
        expect(await queued(person)).toEqual(['answer-wants_id']);
        const request = await person.request(letter);
        expect(request).toMatchObject({ state: 'answered', answers: ['wants_id'] });
        expect(request.log.join()).not.toContain('set aside');
      });

      it('keeps an answer in the queue when an opt-out is reported after a form follow-up', async (test) => {
        const [person, letter] = await overdue(test);
        await person.call('fdb_form_problem', { ref: letter.ref, reason: 'broken' });
        await person.call('fdb_mark_sent', { refs: letter.ref });
        await reply(person, letter, ID_DEMAND);
        await reply(person, letter, OPTED_OUT);
        expect(await person.states([letter])).toEqual(['suppressed']);
        expect(await queued(person)).toEqual(['answer-wants_id']);
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
      });

      it('puts a form on hold also when the person declines to give more details', async (test) => {
        const [person, letter] = await overdue(test);
        await reply(person, letter, USE_FORM);
        removeAddress(person);
        await person.call('fdb_form_problem', { ref: letter.ref, reason: 'details' });
        expect(await person.states([letter])).toEqual(['form_blocked']);
      });
    },
  );
