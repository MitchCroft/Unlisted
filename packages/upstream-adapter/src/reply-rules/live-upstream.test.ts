import { networkInterfaces } from 'node:os';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Broker,
  type Installation,
  type Letter,
} from '../person.test-helper.js';
import { readHistoryLine } from '../state/history-line.js';
import { readUpstreamRecord, readUpstreamState } from '../state/index.js';

// What became of the four findings in upstream's own security review, and what a later reply changes
// (docs/research/upstream-findings.md, sections 7 and 11), on the real pinned release.
const upstreamDirectory = liveUpstreamDirectory('the reply-rules contract test', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = { name: 'Alpha Synthetic', email: 'privacy@alpha.example.net' };
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.net' };
const CHARLIE: Broker = { name: 'Charlie Synthetic', email: 'privacy@charlie.example.net' };

describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] upstream reply rules (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      let upstream: Installation;

      beforeAll(() => {
        upstream = installUpstream(upstreamDirectory ?? '');
      });
      afterAll(() => {
        upstream.remove();
      });

      const personWith = (test: TestContext, ...brokers: Broker[]): Promise<Person> =>
        Person.create(upstream, test.onTestFinished, { brokers });

      /** The broker answers the first letter. Gives the kind of reply that upstream saw. */
      async function answer(person: Person, letter: Letter, text: string): Promise<string> {
        const read = await person.call('fdb_read_reply', { ref: letter.ref, text });
        return (read as { kind: string }).kind;
      }

      it.for([
        ['the domain of the broker: followed', 'alpha.example.net', 'draft'],
        // Nobody can have these two addresses: a name at Gmail has at least six letters.
        ['a mail domain that anyone can join: not followed', 'gmail.com', 'sent'],
      ] as const)('a new address at %s', async ([, domain, state], test) => {
        const person = await personWith(test, { ...ALPHA, email: `old@${domain}` });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        const text = `This mailbox is no longer monitored. Please send your request to new@${domain}.`;
        expect(await answer(person, letter, text)).toBe('moved');
        expect(await person.states([letter])).toEqual([state]);
        const { brokers } = JSON.parse(person.savedState) as {
          brokers: Record<string, { email: string }>;
        };
        expect(Object.values(brokers).map(({ email }) => email)).toEqual([
          state === 'draft' ? `new@${domain}` : `old@${domain}`,
        ]);
      });

      it('a taught phrase closes the requests of every broker, unless the reply also asks for ID', async (test) => {
        const person = await personWith(test, ALPHA, BRAVO, CHARLIE);
        const letters = await person.recordLetters();
        const [alpha, bravo, charlie] = letters;
        if (!alpha || !bravo || !charlie) throw new Error('Expected three letters');
        const phrase = 'your file is now shredded';
        expect(await answer(person, alpha, phrase)).toBe('unclear');
        await person.call('fdb_teach', { kind: 'done', phrase });

        expect(await answer(person, bravo, phrase)).toBe('done');
        const demand = `Once we have a copy of your passport, ${phrase}. Please send a copy of your passport.`;
        expect(await answer(person, charlie, demand)).toBe('wants_id');
        expect(await person.states(letters)).toEqual(['sent', 'done', 'answered']);
      });

      it('a demand after "deleted" changes nothing, and one after our answer went queues a final notice', async (test) => {
        const person = await personWith(test, ALPHA, BRAVO);
        // Neither letter is marked as sent: an answer to it says that it arrived.
        const letters = await person.writeLetters();
        const [alpha, bravo] = letters;
        if (!alpha || !bravo) throw new Error('Expected two letters');
        const demand = 'Please send a copy of your government-issued photo ID.';
        const queued = async (): Promise<string[]> =>
          (await readUpstreamState(person.home)).queuedMail.map(({ label }) => label);

        await answer(person, alpha, 'Your personal data has been deleted.');
        await answer(person, alpha, demand);
        expect(await queued()).toEqual([]);

        // The same demand again, before our answer went, is still the first one.
        await answer(person, bravo, demand);
        await answer(person, bravo, demand);
        expect(await queued()).toEqual(['answer-wants_id']);
        await person.call('fdb_send');
        await answer(person, bravo, demand);
        expect(await queued()).toEqual(['final-notice']);
        expect(await person.states(letters)).toEqual(['done', 'refused']);
      });

      it('[action-cards] "their form demands an ID" counts as a demand each time, and leaves a line', async (test) => {
        const person = await personWith(test, { ...ALPHA, website: 'https://alpha.example.net' });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        const text = 'Please use our online form to submit your request.';
        expect(await answer(person, letter, text)).toBe('use_form');
        const { ref } = letter;
        const now = async () => {
          const state = await readUpstreamRecord(person.home);
          const request = state?.requests.find((each) => each.ref === ref);
          const waits = state?.waiting.map(({ followUp }) => followUp);
          return [request?.formDemandsId, waits];
        };
        expect(await now()).toEqual([undefined, []]);
        await person.call('fdb_form_demands_id', { ref });
        expect(await now()).toEqual([true, ['answer-wants_id']]);
        await person.call('fdb_send');
        await person.call('fdb_form_demands_id', { ref });
        expect(await now()).toEqual([true, ['final-notice']]);
      });

      it.for([
        ['broken', 'Answer form broken sent.', 'broken'],
        ['details', 'Answer form details sent.', 'asks-for-more'],
      ] as const)(
        '[action-cards] a problem with a form is told once, and the history says that it was: %s',
        async ([reason, line, toldThem], test) => {
          const person = await personWith(test, { ...ALPHA, website: 'https://alpha.example.net' });
          const [letter] = await person.recordLetters();
          if (letter === undefined) throw new Error('Expected a letter');
          const { ref } = letter;
          const report = { ref, reason };
          const told = async () => {
            const state = await readUpstreamRecord(person.home);
            const log = state?.requests.find((each) => each.ref === ref)?.log ?? [];
            return log.map(readHistoryLine).filter((each) => each.toldThem !== undefined);
          };
          const text = 'Please use our online form to submit your request.';
          await answer(person, letter, text);
          await person.call('fdb_form_problem', report);
          expect(await told()).toEqual([]);
          await person.call('fdb_send');
          expect(await told()).toMatchObject([{ text: line, toldThem }]);

          // They ask for the form again, so it waits, and the tool does not take the same problem.
          await answer(person, letter, text);
          expect(await person.states([letter])).toEqual(['form']);
          const before = person.savedState;
          expect(await person.refusal('fdb_form_problem', report)).toContain('already reported');
          expect(person.savedState).toBe(before);
          const other = reason === 'broken' ? 'details' : 'broken';
          await person.call('fdb_form_problem', { ref, reason: other });
        },
      );

      it.for(['-1', '0', '501'])(
        'a limit of %s is refused, and nothing is done',
        async (limit, test) => {
          const person = await personWith(test, ALPHA);
          const before = person.savedState;
          for (const tool of ['fdb_write_letters', 'fdb_send']) {
            expect(await person.refusal(tool, { limit })).toContain('from 1 to 500');
          }
          expect(person.savedState).toBe(before);
        },
      );

      it('the page of a form is given as https, also when the record says http', async (test) => {
        const person = await personWith(test, {
          ...ALPHA,
          website: 'http://alpha.example.net/privacy',
        });
        const [letter] = await person.recordLetters();
        if (letter === undefined) throw new Error('Expected a letter');
        expect(await answer(person, letter, 'Please use our online privacy request form.')).toBe(
          'use_form',
        );
        expect(await person.call('fdb_forms')).toMatchObject({
          forms: [{ ref: letter.ref, form_page: 'https://alpha.example.net/privacy' }],
        });
      });
    },
  );
