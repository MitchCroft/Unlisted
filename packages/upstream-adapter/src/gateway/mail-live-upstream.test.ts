import { connect, createServer, type AddressInfo } from 'node:net';
import { asRequestRef, type LetterId } from '@unlisted/core';
import { EVERY_BROKER, heldUntil, NEVER_STOPS } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS } from '../live-upstream.test-helper.js';
import { diskFullAfter, installUpstream, type Installation } from '../person.test-helper.js';
import {
  ALPHA,
  BRAVO,
  broker,
  CHARLIE,
  FAST,
  NOTHING_WENT,
  person,
  upstreamDirectory,
  useLiveMail,
  type Zoe,
} from './mail-live-upstream.test-helper.js';

// What became of each letter, and what the app says when it cannot know.
describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] mail on real upstream (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      const { personWith, sendingBy, monthPasses, letterWaitsAgain, hangingUpAt } = useLiveMail();
      let fullAfterLetter: Installation;
      beforeAll(() => {
        fullAfterLetter = installUpstream(
          upstreamDirectory ?? '',
          FAST + diskFullAfter('smtplib.SMTP', 'sendmail'),
        );
      });
      afterAll(() => {
        fullAfterLetter.remove();
      });

      /** The answer to one letter and a reminder of it wait, with the first letter to another broker. */
      async function answerAndReminder({ zoe, letters, gateway }: Zoe): Promise<LetterId[]> {
        const [ref, other] = letters.map((letter) => asRequestRef(letter.ref));
        if (ref === undefined || other === undefined) throw new Error('Expected 2 letters');
        await zoe.call('fdb_mark_sent', { refs: ref });
        const text = 'Please send a copy of your government-issued photo ID.';
        await gateway.addReply(person, { ref, text }, NEVER_STOPS);
        monthPasses(zoe);
        await gateway.prepare(
          person,
          { brokers: 'all', workContacts: false, mayHaveGone: [], letters: 0, forms: 0 },
          NEVER_STOPS,
        );
        const ids = [
          { ref, followUp: 'answer-wants_id' },
          { ref, followUp: 'reminder' },
          { ref: other },
        ];
        expect((await gateway.readRecord(person)).waiting).toMatchObject(ids);
        return ids;
      }

      it('[failure-contract] counts a letter as sent that the mail server took after it had refused another one to the same address', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder, letter] = await answerAndReminder(zoes);
        await zoes.zoe.replaceSmtp({
          recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
        });
        const marks = async () => {
          const { requests } = await zoes.gateway.readRecord(person);
          const { letterIds = [], wentLines = [] } =
            requests.find(({ ref }) => ref === answer?.ref) ?? {};
          return { ids: letterIds.length, lines: wentLines.length };
        };
        const before = await marks();
        expect(await zoes.sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: [reminder, letter],
          bounced: [answer],
          mayHaveGone: 'none',
        });
        // One of the two went, and only its id says so.
        expect(await marks()).toEqual({ ids: before.ids + 1, lines: before.lines });
        expect(zoes.zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
      });

      it('[failure-contract] names an answer as bounced that was refused for its text, when the address is refused for the reminder after it', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder, letter] = await answerAndReminder(zoes);
        if (answer === undefined || reminder === undefined) throw new Error('Expected 3 letters');
        await zoes.zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
          recipientAnswer: (_address, number) => (number === 2 ? '550 5.1.1 marker' : undefined),
        });
        expect(await zoes.sendAllTheSame()).toEqual({
          ...NOTHING_WENT,
          sent: [letter],
          bounced: [answer, reminder],
          mayHaveGone: 'none',
        });
        expect((await zoes.gateway.readRecord(person)).waiting).toEqual([]);
      });

      it.for([
        ['a page', { ...ALPHA, website: 'https://alpha.example.org' }],
        ['no page', ALPHA],
      ] as const)(
        '[failure-contract] does the same with a first letter, to a broker with %s',
        async ([, alpha], test) => {
          const { zoe, letters, sendAllTheSame } = await personWith(test, [alpha]);
          const ref = letters[0]?.ref ?? '';
          await zoe.receiveIdDemand({ ref, to: alpha.email });
          letterWaitsAgain(zoe, ref);
          await zoe.replaceSmtp({
            recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
          });
          expect(await sendAllTheSame()).toEqual({
            ...NOTHING_WENT,
            sent: [{ ref }],
            bounced: [{ ref, followUp: 'answer-wants_id' }],
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toEqual([alpha.email]);
        },
      );

      it('[failure-contract] says that more than one may have gone when it is cut off after another one had bounced', async (test) => {
        const zoes = await personWith(test, [ALPHA, BRAVO]);
        const [answer, reminder] = await answerAndReminder(zoes);
        await zoes.zoe.replaceSmtp({
          recipientAnswer: (_address, number) => (number === 1 ? '550 5.1.1 marker' : undefined),
        });
        const result = await zoes.sendAllTheSame(await hangingUpAt(test, zoes.zoe, 2));
        expect(result).toMatchObject({
          sent: [],
          // Upstream has no line about the reminder, although it went.
          bounced: [answer, reminder],
          stopped: 'server-unreachable',
          mayHaveGone: 'any',
        });
        expect(result).not.toHaveProperty('stoppedAt');
        expect(zoes.zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
      });

      it('[failure-contract] stops after three refusals in a row, and names those as refused', async (test) => {
        const brokers = [ALPHA, BRAVO, CHARLIE, broker('Delta'), broker('Echo'), broker('Foxtrot')];
        const { zoe, letters, send } = await personWith(test, brokers);
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'req-',
          limitAnswer: '554 5.7.1 marker looks like spam',
        });
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          // One in the first call, and three in the second.
          refused: letters.slice(0, 4).map(({ ref }) => ({ ref })),
          stopped: 'interrupted',
          mayHaveGone: 'none',
        });
      });

      it.for([
        [3, undefined],
        [5, undefined],
        // This takes the place of what upstream says about the refusals.
        [5, '502 5.5.2 marker'],
      ] as const)(
        '[failure-contract] sends every first letter in the second try when the mail server refuses %i answers for their text, and ends the connection with "%s"',
        async ([count, quitAnswer], test) => {
          const brokers = Array.from({ length: count + 12 }, (_, at) =>
            broker(`Broker-${String(at + 10)}`),
          );
          const { zoe, letters, send, problems } = await personWith(test, brokers);
          for (const letter of letters.slice(0, count)) await zoe.receiveIdDemand(letter);
          await zoe.replaceSmtp({
            limitSubjectsContaining: 'Re: ',
            limitAnswer: '554 5.7.1 marker looks like spam',
            ...(quitAnswer === undefined ? {} : { quitAnswer }),
          });
          const answers = letters
            .slice(0, count)
            .map(({ ref }) => ({ ref, followUp: 'answer-wants_id' }));
          expect(await send()).toEqual({
            ...NOTHING_WENT,
            refused: answers.slice(0, 3),
            stopped: 'interrupted',
            mayHaveGone: 'none',
          });
          expect(zoe.delivered).toEqual([]);
          const { refused, ...result } = await send();
          expect(result).toMatchObject({
            sent: letters.slice(count).map(({ ref }) => ({ ref })),
            bounced: [],
            mayHaveGone: 'none',
          });
          expect(result).not.toHaveProperty('stopped');
          expect(refused).toHaveLength(count);
          expect(refused).toEqual(expect.arrayContaining(answers));
          expect(zoe.delivered).toEqual(brokers.slice(count).map(({ email }) => email));
          expect(problems().slice(2)).toMatchObject([
            { message: 'Sending mail went on after an error', fields: { failure: 'interrupted' } },
            { fields: { sent: 12, bounced: 0, doubtful: 0, refused: count } },
          ]);
        },
      );

      it('[failure-contract] never comes to a letter again that was refused once, behind three answers that are always refused, until those are set aside', async (test) => {
        const {
          zoe,
          letters,
          sendAllTheSame: send,
          gateway,
        } = await personWith(test, [ALPHA, BRAVO, CHARLIE, broker('Delta')]);
        for (const letter of letters.slice(0, 3)) await zoe.receiveIdDemand(letter);
        let asked = 0;
        await zoe.replaceSmtp({
          limitSubjectsContaining: 'Re: ',
          limitAnswer: '554 5.7.1 marker looks like spam',
          recipientAnswer: (address) => {
            if (!address.includes('delta')) return undefined;
            asked += 1;
            return asked === 1 ? '552 5.2.2 marker: mailbox full' : undefined;
          },
        });
        const answers = letters
          .slice(0, 3)
          .map(({ ref }) => ({ ref, followUp: 'answer-wants_id' }));
        const last = { ref: letters[3]?.ref };
        const again = { ...NOTHING_WENT, stopped: 'interrupted', mayHaveGone: 'none' };
        expect(await send()).toEqual({ ...again, refused: answers });
        // It has its turn before two of the answers, and is refused too.
        expect(await send()).toEqual({ ...again, refused: [last, ...answers.slice(0, 2)] });
        for (let press = 3; press < 6; press += 1) {
          expect(await send()).toEqual({ ...again, refused: answers });
        }
        expect(asked).toBe(1);

        const { waiting } = await gateway.readRecord(person);
        for (const letter of waiting.filter(({ followUp }) => followUp !== undefined)) {
          await gateway.setAside(person, letter, NEVER_STOPS);
        }
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: [last], mayHaveGone: 'none' });
      });

      it('[failure-contract] never comes to it either behind three first letters that are always refused, until those are set aside', async (test) => {
        const {
          zoe,
          letters,
          sendAllTheSame: send,
          gateway,
        } = await personWith(test, [ALPHA, BRAVO, CHARLIE, broker('Delta')]);
        let asked = 0;
        await zoe.replaceSmtp({
          recipientAnswer: (address) => {
            const isLast = address.includes('delta');
            if (isLast) asked += 1;
            return isLast && asked > 1 ? undefined : '552 5.2.2 marker: mailbox full';
          },
        });
        const ids = letters.map(({ ref }) => ({ ref }));
        const [three, last] = [ids.slice(0, 3), ids.slice(3)];
        const refused = { ...NOTHING_WENT, mayHaveGone: 'none' };
        // Each has its turn the first time.
        expect(await send()).toEqual({ ...refused, refused: ids });
        for (let press = 2; press < 6; press += 1) {
          expect(await send()).toEqual({ ...refused, refused: three, stopped: 'interrupted' });
        }
        expect(asked).toBe(1);

        for (const letter of (await gateway.readRecord(person)).waiting.slice(0, 3)) {
          await gateway.setAside(person, letter, NEVER_STOPS);
        }
        expect(await send()).toEqual({ ...NOTHING_WENT, sent: last, mayHaveGone: 'none' });
        expect((await gateway.readRecord(person)).waiting).toEqual([]);
      });

      it('[failure-contract] never sends an answer again that may have gone when it was tried once more after a refusal', async (test) => {
        const { zoe, letters, sendAllTheSame } = await personWith(test, [ALPHA, BRAVO, CHARLIE]);
        const [alpha] = letters;
        if (alpha === undefined) throw new Error('Expected a letter');
        await zoe.receiveIdDemand(alpha);
        // It takes the answer in the second call, and the connection is lost right after that.
        await zoe.replaceSmtp({
          recipientAnswer: (_address, number) =>
            number === 1 ? '552 5.2.2 marker: Mailbox full' : undefined,
        });
        expect(await sendAllTheSame(await hangingUpAt(test, zoe, 3))).toEqual({
          ...NOTHING_WENT,
          sent: letters.slice(1).map(({ ref }) => ({ ref })),
          stopped: 'server-unreachable',
          mayHaveGone: 'one',
          stoppedAt: { ref: alpha.ref, followUp: 'answer-wants_id' },
        });
        expect(zoe.delivered).toEqual([BRAVO.email, CHARLIE.email, ALPHA.email]);
      });

      it('[failure-contract] says that one letter may have gone when the connection is lost after it, and sends nothing again', async (test) => {
        const { zoe, letters, send, problems, logger } = await personWith(test, [
          ALPHA,
          BRAVO,
          CHARLIE,
        ]);
        expect(await send(await hangingUpAt(test, zoe, 2))).toEqual({
          ...NOTHING_WENT,
          sent: [{ ref: letters[0]?.ref }],
          stopped: 'server-unreachable',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[1]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email, BRAVO.email]);
        expect(problems()).toMatchObject([
          { message: 'Sending mail stopped', fields: { failure: 'server-unreachable' } },
        ]);
        expect(logger.contains('nothing will be sent twice')).toBe(false);
      });

      it('[failure-contract] says that one letter may have gone when it could not be recorded', async (test) => {
        const { zoe, letters, send, problems, logger } = await personWith(
          test,
          [ALPHA, BRAVO],
          fullAfterLetter,
        );
        expect(await send()).toEqual({
          ...NOTHING_WENT,
          stopped: 'disk-full',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[0]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
        expect(problems()).toMatchObject([{ fields: { failure: 'disk-full', code: 28 } }]);
        expect(logger.contains('marker')).toBe(false);
      });

      it.for(['421 4.3.2 marker', '502 5.5.2 marker'] as const)(
        '[failure-contract] says that one letter may have gone when it could not be recorded, also when the mail server then ends the connection with "%s"',
        async (quitAnswer, test) => {
          const { zoe, letters, send, problems, logger } = await personWith(
            test,
            [ALPHA, BRAVO],
            fullAfterLetter,
          );
          await zoe.replaceSmtp({ quitAnswer });
          expect(await send()).toEqual({
            ...NOTHING_WENT,
            stopped: 'disk-full',
            mayHaveGone: 'one',
            stoppedAt: { ref: letters[0]?.ref },
          });
          expect(zoe.delivered).toEqual([ALPHA.email]);
          expect(problems()).toMatchObject([{ fields: { failure: 'disk-full' } }]);
          expect(logger.contains('marker')).toBe(false);
        },
      );

      it('[failure-contract] says that one letter may have gone when upstream was cut off in the middle of it', async (test) => {
        const { zoe, letters, gateway } = await personWith(test, [ALPHA, BRAVO]);
        const controller = new AbortController();
        // Takes everything, and answers nothing any more once it has the first letter.
        const relay = createServer((client) => {
          const server = connect(zoe.smtp.port, zoe.smtp.host);
          client.pipe(server);
          server.on('data', (data) => {
            if (zoe.delivered.length === 0) client.write(data);
            else controller.abort();
          });
          client.on('error', () => server.destroy());
          client.on('close', () => server.destroy());
          server.on('error', () => client.destroy());
        });
        test.onTestFinished(() => {
          relay.close();
        });
        await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
        const { waiting } = await gateway.readRecord(person);
        expect(
          await gateway.sendQueued(
            person,
            sendingBy(zoe, (relay.address() as AddressInfo).port),
            { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERY_BROKER },
            heldUntil(controller.signal),
          ),
        ).toEqual({
          ...NOTHING_WENT,
          stopped: 'interrupted',
          mayHaveGone: 'one',
          stoppedAt: { ref: letters[0]?.ref },
        });
        expect(zoe.delivered).toEqual([ALPHA.email]);
      });
    },
  );
