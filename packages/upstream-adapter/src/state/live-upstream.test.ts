import { networkInterfaces } from 'node:os';
import { mapStatus, oldDetailsOf, type StatusView, type UpstreamRequest } from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { JURISDICTION_EXPORT } from '../jurisdictions/jurisdictions.js';
import { readUpstreamRecord } from './index.js';

// What the reader says of an answer and a reminder, beside what the pinned release did with them
// (docs/research/upstream-findings.md, section 7).
const upstreamDirectory = liveUpstreamDirectory('the state reader contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
const DAY = 86_400;
const ID_DEMAND = 'Please send a copy of your government-issued photo ID.';
const DETAILS_DEMAND = 'Please provide your date of birth so that we can process your request.';
const OPTED_OUT = 'You have been successfully opted out of the sale of your personal information.';

const { countries, places } = JURISDICTION_EXPORT;
const inEu = places.find(({ key }) => key === 'eu')?.countries ?? [];
/** Each country that the EU choice covers too, and some that had only the choice "anywhere else" before. */
const choices = places.flatMap(({ key, countries: [code, ...others] }) => {
  const place = others.length > 0 ? undefined : inEu.includes(code ?? '') ? 'eu' : 'other';
  const country = countries.find((each) => each.code === code)?.name;
  const isOne = place === 'eu' || ['vietnam', 'nepal', 'paraguay'].includes(key);
  return place === undefined || country === undefined || !isOne
    ? []
    : [[place, country, key] as const];
});

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] what is read of answers and reminders (skipped unless UNLISTED_UPSTREAM_DIR is set)',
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
      async function overdue(test: TestContext): Promise<[Person, Letter]> {
        const person = await Person.create(upstream, test.onTestFinished, {
          brokers: [ALPHA],
        });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        person.editState(({ requests }) => {
          Object.assign(requests[letter.ref] ?? {}, { due_at: secondsAgo(1) });
        });
        return [person, letter];
      }
      const secondsAgo = (days: number): number => Math.floor(Date.now() / 1000) - days * DAY;

      const editBroker = (person: Person, change: Record<string, unknown>): void => {
        person.editState(({ brokers }) => {
          for (const broker of Object.values(brokers)) Object.assign(broker, change);
        });
      };

      async function read(person: Person): Promise<UpstreamRequest> {
        const request = (await readUpstreamRecord(person.home))?.requests[0];
        if (request === undefined) throw new Error('Expected a request');
        return request;
      }

      const status = (request: UpstreamRequest, now = new Date(), byHandOnly = false): StatusView =>
        mapStatus({
          upstreamState: request.state,
          hasFormSheet: request.via === 'form',
          ownPhoneCompany: request.ownPhoneCompany,
          byHandOnly,
          answer: request.answer,
          reminder: request.reminder,
          reminderAfterDays: request.reminderAfterDays,
          remindedAt: request.remindedAt,
          noLongerHandled: request.noLongerHandled,
          dueAt: request.dueAt,
          regulator: 'the Example Privacy Commissioner',
          autopilotSendsIt: false,
          now,
        });

      it('follows two answers to the same broker, and what became of each', async (test) => {
        const [person, { ref }] = await overdue(test);
        expect(await read(person)).toMatchObject({ answer: 'not_sent' });
        await person.receiveIdDemand({ ref, to: '' });
        expect(await read(person)).toMatchObject({ state: 'answered', answer: 'queued' });
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
        expect(await read(person)).toMatchObject({ state: 'answered', answer: 'sent' });

        expect(await person.call('fdb_read_reply', { ref, text: DETAILS_DEMAND })).toMatchObject({
          kind: 'wants_details',
        });
        expect(await read(person)).toMatchObject({ state: 'answered', answer: 'queued' });
        await person.call('fdb_skip_brokers', { text: ref });
        expect(await read(person)).toMatchObject({ state: 'answered', answer: 'set_aside' });
        expect(person.delivered).toHaveLength(1);
      });

      it('says that an answer did not go when the broker has no address, also after an earlier one went', async (test) => {
        const [person, { ref }] = await overdue(test);
        await person.receiveIdDemand({ ref, to: '' });
        await person.call('fdb_send');
        editBroker(person, { email: '' });
        await person.call('fdb_read_reply', { ref, text: DETAILS_DEMAND });
        const request = await read(person);
        expect(request).toMatchObject({ state: 'answered', answer: 'not_sent' });
        expect(status(request)).toMatchObject({ bucket: 'needs_you', label: 'Answer not sent' });
      });

      it('shows an answer that still goes after an opt-out, before the reminder beside it', async (test) => {
        const [person, letter] = await overdue(test);
        await person.call('fdb_form_problem', { ref: letter.ref, reason: 'broken' });
        await person.call('fdb_send');
        await person.receiveIdDemand(letter);
        await person.call('fdb_read_reply', { ref: letter.ref, text: OPTED_OUT });
        await person.call('fdb_chase');
        const request = await read(person);
        expect(request).toMatchObject({
          state: 'suppressed',
          answer: 'queued',
          reminder: 'queued',
        });
        expect(status(request)).toMatchObject({ bucket: 'needs_you', label: 'Answer drafted' });

        await person.call('fdb_send');
        expect(person.delivered).toHaveLength(3);
        const after = await read(person);
        expect(after).toMatchObject({ state: 'suppressed', answer: 'sent', reminder: 'sent' });
        expect(status(after)).toMatchObject({ bucket: 'waiting_on_broker' });
      });

      it('follows a reminder until it went, and says that none follows once the broker is skipped', async (test) => {
        const [person] = await overdue(test);
        expect(await read(person)).toMatchObject({ reminder: 'not_written' });
        await person.call('fdb_chase');
        expect(await read(person)).toMatchObject({ reminder: 'queued' });
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
        const went = await read(person);
        expect(went).toMatchObject({ reminder: 'sent' });
        const later = new Date(Date.now() + 15 * DAY * 1000);
        expect(status(went, later)).toMatchObject({ bucket: 'needs_escalation' });

        await person.call('fdb_skip_brokers', { text: ALPHA.name });
        const skipped = await read(person);
        expect(skipped).toMatchObject({ reminder: 'no_further' });
        expect(status(skipped, later)).toMatchObject({
          bucket: 'waiting_on_broker',
          note: 'No further reminder will go to this company.',
        });
        // Upstream names the regulator no more either.
        person.editState(({ requests }) => {
          for (const request of Object.values(requests)) request['reminded'] = secondsAgo(15);
        });
        expect(await person.call('fdb_chase')).toMatchObject({ reminders: [], complaints: [] });
      });

      it('does not say that a reminder waits for a broker that is off the list since, and none goes', async (test) => {
        const [person] = await overdue(test);
        await person.call('fdb_chase');
        editBroker(person, { left_out: true });
        const request = await read(person);
        expect(request).toMatchObject({ reminder: 'none', remindedAt: expect.any(Date) as Date });
        expect(status(request)).toMatchObject({
          bucket: 'waiting_on_broker',
          note: 'No reminder will go to this company.',
        });
        await person.call('fdb_send');
        expect(person.delivered).toEqual([]);
        expect(person.savedState).toContain('"label": "reminder"');
      });

      /** Each ends with one letter that waits. */
      const waits = {
        'a first letter': async (person, { ref }) => {
          const text = 'Please send your request to dpo@alpha.example.org instead.';
          await person.call('fdb_read_reply', { ref, text });
        },
        'an answer': async (person, { ref }) => {
          await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
        },
        'a final notice': async (person, { ref }) => {
          await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
          await person.call('fdb_send');
          await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
        },
        'a reminder': async (person) => {
          await person.call('fdb_chase');
        },
      } satisfies Record<string, (person: Person, letter: Letter) => Promise<void>>;

      it('sends nothing of what waits to a broker that is off the list since, and lets it wait', async (test) => {
        for (const waiting of ['a first letter', 'an answer'] as const) {
          const [person, letter] = await overdue(test);
          await waits[waiting](person, letter);
          expect(status(await read(person))).toMatchObject({ bucket: 'needs_you' });
          editBroker(person, { left_out: true });
          const before = await read(person);
          expect(before).toMatchObject({ noLongerHandled: 'off-the-list', answer: 'not_sent' });
          expect(status(before)).toMatchObject(
            waiting === 'an answer'
              ? { bucket: 'needs_you', label: 'Answer not sent' }
              : { bucket: 'closed', label: 'No longer on the list of companies' },
          );
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toEqual([]);
          expect((await read(person)).state).toBe(before.state);
          // Another list can have it again, and then the same one goes.
          editBroker(person, { left_out: false });
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toHaveLength(1);
        }
      });

      it('takes note of what a broker off the list writes, writes no answer, and keeps a result', async (test) => {
        const [person, { ref }] = await overdue(test);
        editBroker(person, { left_out: true });
        await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
        expect(await read(person)).toMatchObject({ state: 'sent', answer: 'not_sent' });
        expect((await readUpstreamRecord(person.home))?.waiting).toEqual([]);
        await person.call('fdb_read_reply', {
          ref,
          text: 'We have deleted all of your personal information from our systems.',
        });
        expect(status(await read(person))).toMatchObject({ bucket: 'they_say_resolved' });
      });

      it('needs no form of a broker that the person skipped, until they undo it', async (test) => {
        const [person, { ref }] = await overdue(test);
        const text = 'Please submit your request on our form: https://alpha.example.org/privacy';
        await person.call('fdb_read_reply', { ref, text });
        const form = await read(person);
        expect(status(form)).toMatchObject({ bucket: 'needs_you', label: 'Form needed' });

        const forms = async () => {
          const answer = (await person.call('fdb_forms')) as { forms: readonly object[] };
          return answer.forms.length;
        };
        expect(await forms()).toBe(1);

        await person.call('fdb_skip_brokers', { text: ALPHA.name });
        const skipped = await read(person);
        expect(skipped).toMatchObject({ state: form.state, noLongerHandled: 'left-out' });
        expect(status(skipped)).toMatchObject({ bucket: 'closed', label: 'Left out' });
        expect(await forms()).toBe(0);
        await person.call('fdb_skip_brokers', { text: ALPHA.name, undo: 'yes' });
        expect(await forms()).toBe(1);
        expect(status(await read(person))).toEqual(status(form));
      });

      it('sends a letter that goes again and an answer to a broker that the person skipped', async (test) => {
        for (const waiting of ['a first letter', 'an answer'] as const) {
          const [person, letter] = await overdue(test);
          // The skip takes out what waits, so the company writes after it.
          await person.call('fdb_skip_brokers', { text: ALPHA.name });
          await waits[waiting](person, letter);
          const request = await read(person);
          expect(request).toMatchObject({ noLongerHandled: 'left-out' });
          expect(status(request)).toMatchObject({ bucket: 'needs_you' });
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toHaveLength(1);
        }
      });

      // Tests that run side by side have to use their own onTestFinished, not the global one.
      it.for([
        ['a first letter', 'first-letter', 'Draft ready', 'This letter'],
        ['an answer', 'answer', 'Answer drafted', 'This answer'],
        ['a final notice', 'final-notice', 'Refused twice', 'A final notice is written. This one'],
        ['a reminder', 'reminder', 'Reminder ready', 'A reminder is written. This one'],
      ] as const)(
        'leaves %s to the person for a broker that nobody has looked at, and says so',
        async ([name, kind, label, start], test) => {
          const [person, letter] = await overdue(test);
          await waits[name](person, letter);
          editBroker(person, { unseen: true });
          const record = await readUpstreamRecord(person.home);
          expect(record?.waiting).toMatchObject([{ kind, byHandOnly: true }]);
          expect(status(await read(person), new Date(), true)).toMatchObject({
            label,
            note: `${start} does not go by itself: you have to send it yourself.`,
          });

          const before = person.delivered.length;
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toHaveLength(before);
          expect((await readUpstreamRecord(person.home))?.waiting).toEqual(record?.waiting);
          // It was only that mark that held it back.
          editBroker(person, { unseen: false });
          await person.call('fdb_send', { accept_warning: 'yes' });
          expect(person.delivered).toHaveLength(before + 1);
        },
      );

      it.for(choices)(
        'keeps what went under "%s" for somebody in %s who takes the own choice of that country, and writes what waits again',
        async ([place, country, own], test) => {
          const person = await Person.create(upstream, test.onTestFinished, {
            brokers: [ALPHA],
            profile: { place, country },
          });
          const [went] = await person.recordLetters();
          if (went === undefined) throw new Error('Expected a letter');
          await person.addBroker({ name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' });
          await person.writeLetters();
          const before = await readUpstreamRecord(person.home);
          const [letter] = before?.waiting ?? [];

          const { name, email } = person.rawState().profile as { name: string; email: string };
          await person.call('fdb_setup', { name, email, country, place: own });
          const after = await readUpstreamRecord(person.home);
          const [then, now] = [before, after].map((record) =>
            record?.requests.find(({ ref }) => ref === went.ref),
          );
          const anew = after?.requests.find(({ ref }) => ref !== went.ref);
          const [{ details: had } = {}, { details: has } = {}] = [then, anew];
          if (then === undefined || had === undefined || has === undefined) {
            throw new Error('Expected the requests and the details');
          }
          const isSame = after?.waiting[0]?.text === letter?.text;
          expect(after?.waiting).toHaveLength(1);
          expect(after?.waiting[0]?.to).toBe(letter?.to);

          // Within the EU only the authority for a complaint changes, and the history says so.
          const isRoute = place === 'eu' && isSame;
          const route = `Follow-ups now use the complaint route for ${country}.`;
          const lines = isRoute ? [expect.stringContaining(route) as string] : [];
          const law = isRoute ? anew?.law : then.law;
          expect(law === then.law).toBe(!isRoute);
          // The text and the subject are the same ones. The details are those that upstream has now, with the law of the request.
          const details = {
            texts: had.texts,
            subject: had.subject,
            now: { ...has.now, law: isRoute ? has.now.law : had.now.law },
          };
          expect(had.subject).toBeDefined();
          expect(now).toEqual({ ...then, law, log: [...then.log, ...lines], details });
          const { place: placeNow, letter: letterNow, law: lawNow, ...others } = details.now;
          expect(had.now).toMatchObject(others);
          expect(placeNow).not.toBe(had.now.place);
          expect(lawNow === had.now.law).toBe(!isRoute);

          // If it goes again, it goes as it is. It is old only if upstream would write another one now.
          // Only a final notice names the authority, which follows from the law of the request.
          const { law: _, ...inLetter } = had.now;
          const written = { what: 'letter', text: '', with: inLetter } as const;
          const old = oldDetailsOf(
            { sentAt: new Date(), details: { now: details.now, texts: [written] } },
            { what: 'letter' },
            false,
          );
          expect(old).toEqual(
            letterNow === undefined
              ? { isCertain: false, changed: [] }
              : isSame
                ? undefined
                : { isCertain: true, changed: ['law'] },
          );

          person.editState(({ requests }) => {
            Object.assign(requests[went.ref] ?? {}, { due_at: secondsAgo(1) });
          });
          expect(await person.call('fdb_chase')).toMatchObject({ reminders: [{ ref: went.ref }] });
        },
      );

      it('writes no reminder after a move to a place with a list of its own, and says so', async (test) => {
        const [person] = await overdue(test);
        await person.call('fdb_setup', {
          name: 'Zoë Example',
          email: 'zoe@example.org',
          place: 'hong_kong',
        });
        expect(await read(person)).toMatchObject({ reminder: 'none' });
        expect(await person.call('fdb_chase')).toMatchObject({ reminders: [] });
      });

      it('cannot see that upstream holds back a broker that it ties to some places', async (test) => {
        const [person, { ref }] = await overdue(test);
        const text = 'Please send your request to dpo@alpha.example.org instead.';
        await person.call('fdb_read_reply', { ref, text });
        // Upstream treats a broker with this mark, which it has no evidence for, as one of those.
        editBroker(person, { batch_only: true });
        const record = await readUpstreamRecord(person.home);
        expect(record?.requests).toMatchObject([{ state: 'draft' }]);
        expect(record?.waiting).toMatchObject([{ ref, to: 'dpo@alpha.example.org' }]);

        await person.call('fdb_send', { accept_warning: 'yes' });
        expect(person.delivered).toEqual([]);
        await expect(person.call('fdb_mark_sent', { refs: ref })).rejects.toThrow(
          'No verified route',
        );
        // Its totals say so, but not for a request with an opt-out.
        const states = async (): Promise<unknown> =>
          ((await person.call('fdb_status')) as { by_state: unknown }).by_state;
        expect(await states()).toEqual({
          'outside current regional coverage, no further requests': 1,
        });
        await person.call('fdb_read_reply', { ref, text: OPTED_OUT });
        expect(await read(person)).toMatchObject({ state: 'suppressed', reminder: 'not_written' });
        expect(await states()).toEqual({ 'opted out, deletion unconfirmed': 1 });
        expect(await person.call('fdb_chase')).toMatchObject({ reminders: [] });
      });

      it('does not say that a reminder waits after the broker wrote while its form was on hold', async (test) => {
        const [person, { ref }] = await overdue(test);
        editBroker(person, { email: '' });
        await person.call('fdb_chase');
        await person.call('fdb_form_problem', { ref, reason: 'broken' });
        expect(await read(person)).toMatchObject({ state: 'form_blocked', reminder: 'queued' });
        await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
        expect(await read(person)).toMatchObject({ state: 'answered', reminder: 'never_went' });
        expect(await person.call('fdb_forms')).toMatchObject({ forms: [] });
        expect(await person.call('fdb_chase')).toMatchObject({ reminders: [] });
      });

      it('says the same when the broker has an address again, and our answer went', async (test) => {
        const [person, letter] = await overdue(test);
        editBroker(person, { email: '' });
        await person.call('fdb_chase');
        await person.call('fdb_form_problem', { ref: letter.ref, reason: 'broken' });
        editBroker(person, { email: ALPHA.email });
        await person.receiveIdDemand(letter);
        await person.call('fdb_send');
        expect(person.delivered).toEqual([ALPHA.email]);
        const request = await read(person);
        expect(request).toMatchObject({
          state: 'answered',
          answer: 'sent',
          reminder: 'never_went',
        });
        expect(status(request)).toMatchObject({
          bucket: 'waiting_on_broker',
          note: 'No reminder will go to this company.',
        });

        // Nothing is left that upstream could send or ask for.
        expect(await person.call('fdb_chase')).toMatchObject({ reminders: [] });
        await person.call('fdb_send');
        expect(person.delivered).toHaveLength(1);
        expect(await person.call('fdb_forms')).toMatchObject({ forms: [] });
      });

      it('does not take a reminder for sent when its form was never submitted, although upstream does', async (test) => {
        const [person, { ref }] = await overdue(test);
        editBroker(person, { email: '' });
        await person.call('fdb_chase');
        expect(await read(person)).toMatchObject({ state: 'form', reminder: 'queued' });
        await person.call('fdb_read_reply', { ref, text: ID_DEMAND });
        expect(await read(person)).toMatchObject({
          state: 'answered',
          answer: 'not_sent',
          reminder: 'never_went',
        });
        // The form cannot be submitted any more, and upstream says that the broker was reminded.
        const before = person.savedState;
        await person.call('fdb_mark_sent', { refs: ref });
        expect(JSON.parse(person.savedState)).toEqual(JSON.parse(before));
        person.editState(({ requests }) => {
          Object.assign(requests[ref] ?? {}, { reminded: secondsAgo(15) });
        });
        expect(await person.call('fdb_chase')).toMatchObject({
          complaints: [{ ref, why: expect.stringContaining('even after a reminder') as string }],
        });
      });
    },
  );
