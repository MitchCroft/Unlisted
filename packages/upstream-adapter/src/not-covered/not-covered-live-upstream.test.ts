import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { asRequestRef } from '@unlisted/core';
import { HELD } from '@unlisted/testing';
import { describe, expect, it, type TestContext } from 'vitest';
import {
  ALPHA,
  BRAVO,
  person,
  upstreamDirectory,
  useLiveGateway,
} from '../gateway/live-gateway.test-helper.js';
import { LIVE_TEST_LIMIT_MS } from '../live-upstream.test-helper.js';
import { Person, type Letter } from '../person.test-helper.js';
import { SubprocessCommands } from './upstream-commands.js';

// Which requests upstream reports as outside its coverage, on the pinned release
// (docs/research/upstream-findings.md, section 7).
describe
  .skipIf(upstreamDirectory === undefined)
  .concurrent(
    '[contract-tests] requests without a checked way (skipped unless UNLISTED_UPSTREAM_DIR is set)',
    { timeout: LIVE_TEST_LIMIT_MS },
    () => {
      const live = useLiveGateway();

      /** The gateway for this person, and what it starts besides the totals. */
      const asked = (zoe: Person) => {
        const commands: (readonly string[])[] = [];
        const real = new SubprocessCommands(live.upstream.run);
        const gateway = live.gatewayFor(
          { [person]: zoe.home },
          ...([undefined, undefined, undefined, undefined, undefined] as const),
          {
            output: (job, args) => {
              commands.push(args);
              return real.output(job, args);
            },
          },
        );
        return { commands, ask: () => gateway.listNotCovered(person, HELD.stop), gateway };
      };
      const create = (test: TestContext, options: Parameters<typeof Person.create>[2]) =>
        Person.create(live.upstream, test.onTestFinished, options);
      const refsOf = (letters: readonly Pick<Letter, 'ref'>[]) =>
        letters.map(({ ref }) => asRequestRef(ref));

      it('asks only for the totals when there is a way to everybody', async (test) => {
        const zoe = await create(test, { brokers: [ALPHA] });
        await zoe.recordLetters();
        const before = zoe.savedState;
        const { ask, commands } = asked(zoe);
        expect(await ask()).toEqual([]);
        expect(commands).toEqual([]);
        expect(zoe.savedState).toBe(before);
      });

      it('finds a company that upstream ties to some places, once it names another address', async (test) => {
        // Those that it writes to only where it has looked into them, and at no other address than that one.
        const data = join(upstreamDirectory ?? '', 'fuck_data_brokers/data/batch_markets.json');
        const { providers } = JSON.parse(readFileSync(data, 'utf8')) as {
          providers: Record<string, { enforce_market?: boolean }>;
        };
        const zoe = await create(test, { profile: { place: 'uk' } });
        await zoe.call('fdb_import_brokers');
        const { brokers } = JSON.parse(zoe.savedState) as {
          brokers: Record<string, { name: string; email?: string; only?: string[] }>;
        };
        const tied = Object.entries(brokers).find(
          ([key, { only }]) => providers[key]?.enforce_market === true && only?.includes('uk'),
        )?.[1];
        if (tied?.email === undefined) throw new Error('Expected one for the United Kingdom');
        const letters = await zoe.writeLetters({ match: tied.name, limit: '1' });
        const [{ ref }] = letters as [Letter];
        await zoe.call('fdb_mark_sent', { refs: ref });
        const { ask, commands } = asked(zoe);
        expect(await ask()).toEqual([]);

        // It believes only an address where the company has its mail. Nothing is sent to it.
        const text = `Please send your request to dpo@${tied.email.split('@')[1] ?? ''} instead.`;
        await zoe.call('fdb_read_reply', { ref, text });
        // The letter is written again, and never goes.
        expect(await zoe.states(letters)).toEqual(['draft']);
        expect(await ask()).toEqual(refsOf(letters));
        expect(commands).toEqual([['list', '--hide', '--page', '1']]);
        await zoe.call('fdb_send', { accept_warning: 'yes' });
        expect(zoe.delivered).toEqual([]);
      });

      it('finds every request after a move to a place with a list of its own, and none after moving back', async (test) => {
        const zoe = await create(test, { brokers: [ALPHA, BRAVO] });
        const letters = await zoe.recordLetters();
        const { ask, gateway } = asked(zoe);
        const moveTo = (place: string) =>
          gateway.setProfile(
            person,
            { name: 'Zoë Example', email: 'zoe@example.org', place },
            HELD.stop,
          );
        await moveTo('hong_kong');
        expect(new Set(await ask())).toEqual(new Set(refsOf(letters)));
        await moveTo('australia');
        expect(await ask()).toEqual([]);
      });

      it('finds each of more than fit on one page, and nobody else', async (test) => {
        const zoe = await create(test, { brokers: [ALPHA, BRAVO] });
        const [, covered] = await zoe.recordLetters();
        zoe.editState(({ brokers, requests }) => {
          const [request] = Object.values(requests);
          if (request === undefined) throw new Error('Expected a request');
          // Upstream treats a broker with this mark, which it has no evidence for, as tied to a place.
          Object.assign(brokers[String(request['broker'])] ?? {}, { batch_only: true });
          for (let at = 0; at < 120; at += 1) {
            const ref = `req-${String(at).padStart(8, '0')}`;
            requests[ref] = { ...structuredClone(request), ref };
          }
        });
        const { ask, commands } = asked(zoe);
        const found = await ask();
        expect(new Set(found).size).toBe(121);
        expect(found).not.toContain(covered?.ref);
        expect(commands).toHaveLength(3);
      });

      it('does not find one that only opted out, which upstream does not say', async (test) => {
        const zoe = await create(test, { brokers: [ALPHA] });
        const [letter] = (await zoe.recordLetters()) as [Letter];
        const text =
          'You have been successfully opted out of the sale of your personal information.';
        await zoe.call('fdb_read_reply', { ref: letter.ref, text });
        zoe.editState(({ brokers }) => {
          for (const broker of Object.values(brokers)) Object.assign(broker, { batch_only: true });
        });
        expect(await asked(zoe).ask()).toEqual([]);
      });
    },
  );
