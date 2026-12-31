import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type SentLetter,
} from '../person.test-helper.js';
import { readUpstreamState } from '../state/index.js';

// A reply that names a request only by the company's own number, one that repeats what we answered, and
// one that cannot be read (docs/research/upstream-findings.md, section 7), on the real pinned release.
const upstreamDirectory = liveUpstreamDirectory('the contract test of company numbers', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.net' };
const NUMBER = 'PRV-7K2M9QXA4';
const RECEIVED = `We have received your request. Your reference number is ${NUMBER}.`;
const DELETED = 'Your personal data has been deleted.';
const ID_DEMAND = 'Please send a copy of your government-issued photo ID.';
const BY_NUMBER = `Your request, reference number ${NUMBER}`;

/** What the person's own provider writes at the top of a mail that it has checked. */
const checked = (result: string, domain: string): string =>
  `Authentication-Results: mx.example.org; dmarc=${result} header.from=${domain}`;
const PASSED = checked('pass', 'alpha.example.net');

const MINUTE = 60;
const arrivedAt = (seconds: number): string => {
  const time = new Date(seconds * 1000).toUTCString().replace('GMT', '+0000');
  return `Received: from mx.alpha.example.net by mx.example.org; ${time}`;
};

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] replies without our reference, and repeated ones (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      async function writtenToAlpha(
        test: TestContext,
        brokers: readonly Broker[] = [ALPHA],
      ): Promise<{ readonly person: Person; readonly letter: SentLetter }> {
        const person = await Person.create(upstream, test.onTestFinished, { brokers });
        return { person, letter: await person.sendLetter() };
      }

      /** Alpha confirms the request and gives it a number. */
      async function numberGiven(
        test: TestContext,
        headers: readonly string[] = [PASSED],
      ): Promise<{ readonly person: Person; readonly letter: SentLetter }> {
        const { person, letter } = await writtenToAlpha(test);
        const subject = `Re: [${letter.ref}]`;
        person.receive({ from: ALPHA.email, subject, body: RECEIVED, headers });
        expect((await person.checkInbox()).replies).toMatchObject([
          { ref: letter.ref, kind: 'received' },
        ]);
        return { person, letter };
      }

      const numbersOf = (person: Person, { ref }: SentLetter): unknown =>
        person.rawState().requests[ref]?.['numbers'];

      it('acts on one that names only the number, from the same address, when the provider vouches for both', async (test) => {
        const { person, letter } = await numberGiven(test);
        expect(numbersOf(person, letter)).toEqual([{ number: NUMBER, from: ALPHA.email }]);

        person.receive({ from: ALPHA.email, subject: BY_NUMBER, body: DELETED, headers: [PASSED] });
        expect((await person.checkInbox()).replies).toMatchObject([
          { ref: letter.ref, kind: 'done' },
        ]);
        expect(await person.states([letter])).toEqual(['done']);
        // The app reads such a record, and shows the number that upstream names for it.
        expect(await person.request(letter)).toMatchObject({ theirRef: NUMBER, extra: {} });
      });

      it.for([
        ['the same address, and nobody checked the sender', ALPHA.email, [], 'unconfirmed'],
        [
          'the same address, and the check failed',
          ALPHA.email,
          [checked('fail', 'alpha.example.net')],
          'unconfirmed',
        ],
        [
          'the same address, and the check was about another domain',
          ALPHA.email,
          [checked('pass', 'mallory.example.com')],
          'unconfirmed',
        ],
        [
          'the same address, with a second line below that of the provider',
          ALPHA.email,
          [checked('fail', 'alpha.example.net'), PASSED],
          'unconfirmed',
        ],
        ['another address of the company', 'sales@alpha.example.net', [PASSED], 'unconfirmed'],
        [
          'somebody else',
          'someone@mallory.example.com',
          [checked('pass', 'mallory.example.com')],
          undefined,
        ],
        [
          'somebody else with the name of the company',
          `"${ALPHA.email}" <someone@mallory.example.com>`,
          [checked('pass', 'mallory.example.com')],
          undefined,
        ],
      ] as const)(
        'changes nothing when the number comes from %s',
        async ([, from, headers, kind], test) => {
          const { person, letter } = await numberGiven(test);
          const before = person.rawState().requests;
          for (const body of [DELETED, ID_DEMAND]) {
            person.receive({ from, subject: BY_NUMBER, body, headers });
            const { replies } = await person.checkInbox();
            expect(replies).toMatchObject(
              kind === undefined ? [] : [{ ref: letter.ref, kind, answer: null }],
            );
          }
          expect(person.rawState().requests).toEqual(before);
          expect(await person.states([letter])).toEqual(['acknowledged']);
        },
      );

      it('keeps no number from a sender whom the provider did not vouch for', async (test) => {
        const { person, letter } = await numberGiven(test, []);
        expect(numbersOf(person, letter)).toBeUndefined();
        person.receive({ from: ALPHA.email, subject: BY_NUMBER, body: DELETED, headers: [PASSED] });
        expect((await person.checkInbox()).replies).toMatchObject([{ kind: 'unconfirmed' }]);
        expect(await person.states([letter])).toEqual(['acknowledged']);
      });

      /** Alpha wants an ID, and our answer to that went at the time that this gives. */
      async function answered(
        test: TestContext,
      ): Promise<{ readonly person: Person; readonly letter: SentLetter; readonly at: number }> {
        const { person, letter } = await writtenToAlpha(test);
        await person.receiveIdDemand(letter);
        await person.call('fdb_send');
        const at = Number(person.rawState().requests[letter.ref]?.['answered_at']);
        expect(at).toBeGreaterThan(0);
        expect((await person.request(letter)).answeredAt).toEqual(new Date(at * 1000));
        return { person, letter, at };
      }

      it.for([
        ['arrives four minutes after our answer went', 4 * MINUTE, []],
        ['arrived before our answer went', -MINUTE, []],
        ['is from an automatic responder', 60 * MINUTE, ['Auto-Submitted: auto-replied']],
      ] as const)(
        'takes a repeated demand for no second refusal when it %s',
        async ([, after, headers], test) => {
          const { person, letter, at } = await answered(test);
          const before = await person.request(letter);
          person.receive({
            from: ALPHA.email,
            subject: `Re: [${letter.ref}]`,
            body: ID_DEMAND,
            headers: [arrivedAt(at + after), ...headers],
          });
          expect((await person.checkInbox()).replies).toMatchObject([
            { ref: letter.ref, kind: 'wants_id', answer: null },
          ]);
          const request = await person.request(letter);
          const { log } = request;
          expect({ ...request, log: [] }).toEqual({ ...before, log: [] });
          // Only added to, as everywhere.
          expect(log.slice(0, before.log.length)).toEqual(before.log);
          expect(log.slice(before.log.length)).toEqual([
            expect.stringMatching(/ Reply: wants_id\.$/),
            expect.stringMatching(/ Not counted as a second wants_id: /),
          ]);
          expect((await readUpstreamState(person.home)).queuedMail).toEqual([]);
        },
      );

      it('writes the final notice after a repeated demand that can be about our answer', async (test) => {
        const { person, letter, at } = await answered(test);
        person.receive({
          from: ALPHA.email,
          subject: `Re: [${letter.ref}]`,
          body: ID_DEMAND,
          headers: [arrivedAt(at + 6 * MINUTE)],
        });
        await person.checkInbox();
        expect((await readUpstreamState(person.home)).queuedMail).toMatchObject([
          { ref: letter.ref, label: 'final-notice' },
        ]);
      });

      it('names a mail that it cannot read once, also after it had noted its id', async (test) => {
        const { person, letter } = await writtenToAlpha(test, [ALPHA, BRAVO]);
        person.receive({
          from: ALPHA.email,
          subject: '',
          body: '',
          headers: [`In-Reply-To: ${letter.messageId}`],
        });
        const before = person.rawState().requests;
        expect((await person.checkInbox()).replies).toMatchObject([
          { ref: letter.ref, kind: 'unreadable', answer: null },
        ]);
        expect(person.rawState().requests).toEqual(before);
        expect(await person.checkInbox()).toMatchObject({ new_replies: 0, replies: [] });
      });
    },
  );
