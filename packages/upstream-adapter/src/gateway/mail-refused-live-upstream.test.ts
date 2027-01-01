import { statSync } from 'node:fs';
import { join } from 'node:path';
import { asRequestRef, type LetterId } from '@unlisted/core';
import { EVERY_BROKER, NEVER_STOPS, takeBack } from '@unlisted/testing';
import { describe, expect, it, vi, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS } from '../live-upstream.test-helper.js';
import { PAUSE_MS } from './send-watch.js';
import {
  ALPHA,
  BRAVO,
  broker,
  NOTHING_WENT,
  person,
  upstreamDirectory,
  useLiveMail,
  type Zoe,
} from './mail-live-upstream.test-helper.js';

// Sending in batches, a mail server that refuses everyone, and a consent that ends meanwhile.
describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] mail on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      const live = useLiveMail();
      const { personWith, monthPasses, letterWaitsAgain } = live;

      it('[consent-send-queue] sends in batches, with the answer in the first', async (test) => {
        const brokers = Array.from({ length: 12 }, (_, at) => broker(`Broker-${String(at + 10)}`));
        const { zoe, letters, send, logger, problems } = await personWith(test, brokers);
        const [first] = letters;
        if (first === undefined) throw new Error('Expected a letter');
        await zoe.receiveIdDemand(first);

        const result = await send();
        expect(result).toEqual({
          ...NOTHING_WENT,
          sent: [
            { ref: first.ref, followUp: 'answer-wants_id' },
            ...letters.slice(1).map(({ ref }) => ({ ref })),
          ],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual(brokers.map(({ email }) => email));
        expect(problems()).toEqual([]);
        const tools = logger.entries.map(({ fields }) => fields['tool']);
        expect(tools.filter((tool) => tool === 'fdb_send')).toHaveLength(2);
      });

      it('[failure-contract] tells apart what the mail server took, refused and does not know', async (test) => {
        const dead = { name: 'Dead Synthetic', email: 'dead@delta.example.org' };
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA, BRAVO, dead]);
        const [alpha, bravo, delta] = letters;
        if (!alpha || !delta || !bravo) throw new Error('Expected 3 letters');
        await zoe.receiveIdDemand(alpha);
        await zoe.receiveIdDemand(delta);
        letterWaitsAgain(zoe, delta.ref);
        const answer = { ref: alpha.ref, followUp: 'answer-wants_id' };
        await zoe.replaceSmtp({
          refuseRecipientsContaining: 'dead@',
          limitSubjectsContaining: alpha.ref,
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: bravo.ref }],
          bounced: [{ ref: delta.ref, followUp: 'answer-wants_id' }, { ref: delta.ref }],
          refused: [answer],
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toMatchObject([answer]);

        await zoe.replaceSmtp();
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: [answer], mayHaveGone: 'none' });
        expect(zoe.delivered).toEqual([ALPHA.email]);
      });

      it('[failure-contract] an answer that the mail server refused counts as sent once the first letter of its request goes, and the result says that it was refused', async (test) => {
        const { zoe, letters, send, gateway } = await personWith(test, [ALPHA]);
        const ref = letters[0]?.ref ?? '';
        await zoe.receiveIdDemand({ ref, to: ALPHA.email });
        letterWaitsAgain(zoe, ref);
        const { waiting } = await gateway.readRecord(person);
        expect(waiting).toMatchObject([
          { followUp: 'answer-wants_id' },
          { ref, kind: 'first-letter' },
        ]);
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref }],
          refused: [{ ref, followUp: 'answer-wants_id' }],
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
      });

      it.for([
        '553 5.7.1 marker: Sender address rejected: not owned by user',
        '554 5.7.1 marker: Relay access denied',
        '550 5.7.1 marker: refused by policy',
      ] as const)(
        '[failure-contract] a mail server that refuses everyone by its rules with "%s" costs no letter, also when the person sends all the same',
        async (answer, test) => {
          const brokers = Array.from({ length: 12 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const zoes = await personWith(test, brokers);
          const { zoe, gateway, logger, problems } = zoes;
          const ids = zoes.letters.map(({ ref }) => ({ ref }));
          await zoe.replaceSmtp({ recipientAnswer: () => answer });
          const before = zoe.savedState;
          const first = await zoes.send();
          // No address is named: the answer says nothing about one.
          expect(first).toEqual({
            ...NOTHING_WENT,
            stopped: 'sender-refused',
            mayHaveGone: 'none',
          });
          expect(zoe.savedState).toBe(before);

          // One call with a single letter, and one that upstream ends after three in a row. What was
          // refused goes last the next time.
          const refused = [ids.slice(0, 4), ids.slice(4, 8)];
          const results = [first];
          for (const four of refused) {
            const result = await zoes.sendAllTheSame();
            expect(result).toEqual({
              ...NOTHING_WENT,
              refused: four,
              stopped: 'interrupted',
              mayHaveGone: 'none',
            });
            results.push(result);
            expect((await gateway.readRecord(person)).waiting).toHaveLength(12);
          }
          expect(problems()).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'sender-refused' } },
            { message: 'Sending mail stopped', fields: { failure: 'interrupted' } },
            { fields: { sent: 0, bounced: 0, doubtful: 0, refused: 4 } },
            { message: 'Sending mail stopped', fields: { failure: 'interrupted' } },
            { fields: { sent: 0, bounced: 0, doubtful: 0, refused: 4 } },
          ]);
          expect(JSON.stringify(results)).not.toContain('marker');
          expect(logger.contains('marker')).toBe(false);

          await zoe.replaceSmtp();
          expect(await zoes.send()).toEqual({
            ...NOTHING_WENT,
            sent: [...ids.slice(8), ...ids.slice(0, 8)],
            mayHaveGone: 'none',
          });
        },
      );

      it.for(['550 5.1.1 marker: no such user', '550 marker'] as const)(
        '[failure-contract] a mail server that refuses every address with "%s" gets no letter, and all of them once it takes them; it gets one when the person sends all the same',
        async (answer, test) => {
          const brokers = Array.from({ length: 12 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const zoes = await personWith(test, brokers);
          const { zoe, gateway, logger, problems } = zoes;
          const ids = zoes.letters.map(({ ref }) => ({ ref }));
          await zoe.replaceSmtp({ recipientAnswer: () => answer });
          const before = zoe.savedState;
          const result = await zoes.send();
          expect(result).toEqual({
            ...NOTHING_WENT,
            refusedWhenAsked: ids.slice(0, 5),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect(zoe.savedState).toBe(before);
          expect(problems()).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'addresses-refused' } },
          ]);

          const lost = ids.slice(0, 1);
          const second = await zoes.sendAllTheSame();
          expect(second).toEqual({
            ...NOTHING_WENT,
            bounced: lost,
            doubtfulBounces: lost,
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect((await gateway.readRecord(person)).waiting).toHaveLength(11);
          expect(problems().slice(1)).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'addresses-refused' } },
            { fields: { sent: 0, bounced: 1, doubtful: 1, refused: 0 } },
          ]);
          expect(JSON.stringify([result, second])).not.toContain('marker');
          expect(logger.contains('marker')).toBe(false);

          await zoe.replaceSmtp();
          expect(await zoes.send()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(1),
            mayHaveGone: 'none',
          });
        },
      );

      it('[failure-contract] the result names the companies that the mail server refused before it took one, and one more send is enough once their letters are set aside', async (test) => {
        const brokers = Array.from({ length: 8 }, (_, at) => broker(`Broker-${String(at + 10)}`));
        const { zoe, gateway, letters, logger, send } = await personWith(test, brokers);
        const ids = letters.map(({ ref }) => ({ ref: asRequestRef(ref) }));
        const dead = letters.slice(0, 4).map(({ to }) => to);
        await zoe.replaceSmtp({
          recipientAnswer: (address) =>
            dead.includes(address) ? '550 5.1.1 marker: no such user' : undefined,
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          bounced: ids.slice(0, 1),
          doubtfulBounces: ids.slice(0, 1),
          refusedWhenAsked: ids.slice(1, 4),
          stopped: 'addresses-refused',
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toEqual([]);
        expect(logger.contains('marker')).toBe(false);
        expect(logger.contains(dead[1] ?? '@')).toBe(false);

        const { waiting } = await gateway.readRecord(person);
        for (const letter of waiting.slice(0, 3)) {
          await gateway.setAside(person, letter, NEVER_STOPS);
        }
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(4),
          mayHaveGone: 'none',
        });
        expect(zoe.delivered).toHaveLength(4);
      });

      /** Reminders to that many brokers wait, and nothing else. */
      async function withReminders(
        test: TestContext,
        count: number,
      ): Promise<Zoe & { readonly ids: readonly LetterId[] }> {
        const brokers = Array.from({ length: count }, (_, at) =>
          broker(`Broker-${String(at + 10)}`),
        );
        const zoes = await personWith(test, brokers, live.atItsPace);
        const { zoe, letters, gateway } = zoes;
        await zoe.call('fdb_mark_sent', { refs: letters.map(({ ref }) => ref).join(',') });
        monthPasses(zoe);
        await gateway.prepare(person, { ...EVERY_BROKER, letters: 0, forms: 0 }, NEVER_STOPS);
        const ids = letters.map(({ ref }) => ({
          ref: asRequestRef(ref),
          followUp: 'reminder',
        }));
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids);
        return { ...zoes, ids };
      }

      // Without a stop in the pause between two letters, this mail server gets each of them, and upstream
      // never sends those again. An odd answer to the end of the connection hides the interrupt from
      // upstream, which then ends for that reason.
      it.for([
        [60, undefined],
        [5, '421 4.3.2 marker'],
        [5, '250 2.0.0 marker'],
      ] as const)(
        '[failure-contract] a mail server that takes one letter and then refuses everyone costs two of %i waiting reminders (it ends the connection with "%s")',
        async ([count, quitAnswer], test) => {
          const { zoe, ids, gateway, sendAllTheSame, problems, logger } = await withReminders(
            test,
            count,
          );
          await zoe.replaceSmtp({
            recipientAnswer: (_address, number) =>
              number > 1 ? '550 5.1.1 marker: no such user' : undefined,
            ...(quitAnswer === undefined ? {} : { quitAnswer }),
          });
          expect(await sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(0, 1),
            bounced: ids.slice(1, 3),
            doubtfulBounces: ids.slice(1, 3),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          expect((await gateway.readRecord(person)).waiting).toMatchObject(ids.slice(3));
          expect(zoe.delivered).toHaveLength(1);
          expect(problems()).toMatchObject([
            { message: 'Sending mail stopped', fields: { failure: 'addresses-refused' } },
            { fields: { sent: 1, bounced: 2, doubtful: 2, refused: 0 } },
          ]);
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[failure-contract] a mail server that takes one letter and then refuses everyone by its rules costs no waiting reminder', async (test) => {
        const { zoe, ids, gateway, sendAllTheSame } = await withReminders(test, 8);
        await zoe.replaceSmtp({
          recipientAnswer: (_address, number) =>
            number > 1 ? '550 5.7.1 marker: refused by policy' : undefined,
        });
        expect(await sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(0, 1),
          refused: ids.slice(1, 4),
          stopped: 'interrupted',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toHaveLength(7);
      });

      it('[consent] a batch ends in the pause after the letter during which the consent was taken back', async (test) => {
        const { zoe, ids, people, gateway, send, problems } = await withReminders(test, 20);
        const { waiting } = await gateway.readRecord(person);
        const sending = send();
        await vi.waitFor(
          () => {
            expect(zoe.delivered).toHaveLength(3);
          },
          { timeout: 60_000, interval: 5 },
        );
        await takeBack(people, person);
        const result = await sending;
        const went = zoe.delivered.length;
        expect([3, 4]).toContain(went);
        expect(result).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(0, went),
          stopped: 'no-consent',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toEqual(waiting.slice(went));
        expect(problems()).toMatchObject([
          { message: 'Sending mail stopped', fields: { failure: 'no-consent' } },
        ]);
      });

      // What `SendWatch` goes by. If a release does otherwise, a stop can hit the middle of a letter.
      it('[failure-contract] waits two seconds after it has saved a letter, whatever became of that one, before it begins the next', async (test) => {
        const names = ['Taken', 'Dead', 'Spam', 'Again', 'Last'];
        const { zoe, letters, logger } = await personWith(test, names.map(broker), live.atItsPace);
        const file = join(zoe.home, 'state.json');
        const told = (): number => {
          const { requests } = zoe.rawState();
          return Object.values(requests).filter(
            (request) => request['state'] !== 'draft' || 'send_refused' in request,
          ).length;
        };
        const stamp = (): bigint => statSync(file, { bigint: true }).ctimeNs;
        // The last look that found the record as it was before the last save.
        let savedAfter = -Infinity;
        let [last, lookedAt] = [stamp(), performance.now()];
        const looks = setInterval(() => {
          const [now, found] = [performance.now(), stamp()];
          if (found !== last) [last, savedAfter] = [found, lookedAt];
          lookedAt = now;
        }, 5);
        test.onTestFinished(() => {
          clearInterval(looks);
        });
        const begun: { readonly told: number; readonly afterMs: number }[] = [];
        await zoe.replaceSmtp({
          limitSubjectsContaining: letters[2]?.ref ?? '',
          limitAnswer: '554 5.7.1 marker looks like spam',
          // Upstream waits for the answer to this meanwhile.
          recipientAnswer: (address) => {
            begun.push({ told: told(), afterMs: performance.now() - savedAfter });
            return address.includes('dead') ? '550 5.1.1 marker' : undefined;
          },
        });
        const answer = await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(answer).toMatchObject({ sent: expect.any(Array) as unknown });
        // Each one is in the record before the next one begins.
        expect(begun.map((letter) => letter.told)).toEqual([0, 1, 2, 3, 4]);
        for (const { afterMs } of begun.slice(1)) {
          expect(afterMs).toBeGreaterThanOrEqual(PAUSE_MS);
          expect(afterMs).toBeLessThan(Infinity);
        }
        expect(told()).toBe(5);
        expect(logger.entries).toEqual([]);
      });

      it.for(['421 4.3.2 marker', '502 5.5.2 marker', '250 2.0.0 marker'] as const)(
        '[failure-contract] a mail server that answers the end of the connection with "%s" gets all letters, and that does not hide that it refuses everyone',
        async (quitAnswer, test) => {
          const brokers = Array.from({ length: 13 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const { zoe, letters, problems, logger, ...zoes } = await personWith(test, brokers);
          const ids = letters.map(({ ref }) => ({ ref }));
          await zoe.replaceSmtp({ quitAnswer, recipientAnswer: () => '550 5.1.1 marker' });
          expect(await zoes.sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            bounced: ids.slice(0, 1),
            doubtfulBounces: ids.slice(0, 1),
            stopped: 'addresses-refused',
            mayHaveGone: 'none',
          });
          await zoe.replaceSmtp({ quitAnswer });
          expect(await zoes.send()).toEqual({
            ...NOTHING_WENT,
            sent: ids.slice(1),
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toHaveLength(12);
          expect(problems().at(-1)).toMatchObject({
            message: 'Sending mail went on after an error',
          });
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[failure-contract] a mail server that begins to refuse every address in the middle of a batch gets no other one', async (test) => {
        const brokers = Array.from({ length: 13 }, (_, at) => broker(`Broker-${String(at + 10)}`));
        const { zoe, letters, sendAllTheSame, gateway } = await personWith(test, brokers);
        await zoe.replaceSmtp({
          recipientAnswer: (_address, number) =>
            number > 4 ? '550 5.1.1 marker: no such user' : undefined,
        });
        const ids = letters.map(({ ref }) => ({ ref }));
        expect(await sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: ids.slice(0, 4),
          bounced: ids.slice(4, 11),
          doubtfulBounces: ids.slice(4, 11),
          stopped: 'addresses-refused',
          mayHaveGone: 'none',
        });
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids.slice(11));
      });
    },
  );
