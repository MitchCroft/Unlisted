import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { RequestReadModel, asPersonId, asRequestRef, type RebuildResult } from '@unlisted/core';
import { FakeClock, FakeRequestRepository, RecordingLogger } from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { installUpstream, Person, type Broker, type Installation } from '../person.test-helper.js';
import { readUpstreamRecord } from './index.js';

// The app takes a record for an older copy when a request that a letter went for is not in it, went at
// another time, or has lost a line of its history. That is only right if the pinned release never does
// any of this itself (docs/research/upstream-findings.md, section 3).
const upstreamDirectory = liveUpstreamDirectory('the test of older copies', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const ALPHA: Broker = {
  name: 'Alpha Synthetic',
  email: 'privacy@alpha.example.org',
  website: 'https://alpha.example.org',
};
const BRAVO: Broker = { name: 'Bravo Synthetic', email: 'privacy@bravo.example.org' };
const person = asPersonId('11111111-1111-4111-8111-111111111111');
const DAY = 86_400;

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] a request that a letter went for (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: 120_000 },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('stays, whatever upstream does later, and each earlier copy is told from the newest', async (test) => {
      const zoe = await Person.create(upstream.python, test.onTestFinished, {
        brokers: [ALPHA, BRAVO],
      });
      const repository = new FakeRequestRepository();
      const model = new RequestReadModel({
        gateway: {
          readRecord: async () => {
            const record = await readUpstreamRecord(zoe.home);
            if (record === undefined) throw new Error('Expected a record');
            return record;
          },
        },
        repository,
        clock: new FakeClock(new Date()),
        logger: new RecordingLogger(),
      });
      const rebuild = (): Promise<RebuildResult> => model.rebuild(person);

      const [alpha, bravo] = await zoe.writeLetters();
      if (alpha === undefined || bravo === undefined) throw new Error('Expected two letters');
      const { ref } = alpha;
      const setup = (place: string) => () =>
        zoe.call('fdb_setup', { name: 'Zoë Newname', email: 'zoe@example.net', place });
      const reply = (text: string) => () => zoe.call('fdb_read_reply', { ref, text });
      const steps: readonly (readonly [string, () => unknown])[] = [
        ['the other is left out', () => zoe.call('fdb_skip_brokers', { text: BRAVO.name })],
        ['the letter went', () => zoe.call('fdb_mark_sent', { refs: ref })],
        ['they want an ID', reply('Please send a copy of your government-issued photo ID.')],
        ['the answer went', () => zoe.call('fdb_send')],
        ['they want their form', reply('Please use our online form to submit your request.')],
        ['the form was sent', () => zoe.call('fdb_mark_sent', { refs: ref })],
        ['the form failed', () => zoe.call('fdb_form_problem', { ref, reason: 'broken' })],
        ['they name another address', reply('Please send your request to dpo@alpha.example.org.')],
        ['the letter went again', () => zoe.call('fdb_mark_sent', { refs: ref })],
        [
          'the waiting time is over',
          () => {
            zoe.editState(({ requests }) => {
              const seconds = Math.floor(Date.now() / 1000) - DAY;
              Object.assign(requests[ref] ?? {}, { due_at: seconds });
            });
          },
        ],
        ['a reminder is written', () => zoe.call('fdb_chase')],
        ['the reminder went', () => zoe.call('fdb_send')],
        ['they say it is done', reply('We have deleted your personal information.')],
        ['the person moves to a place with a list of its own', setup('hong_kong')],
        ['the person moves to another', setup('uk')],
        ['upstream brings its list of brokers', () => zoe.call('fdb_import_brokers')],
        [
          'the person leaves the broker out',
          () => zoe.call('fdb_skip_brokers', { text: ALPHA.name }),
        ],
        [
          'and takes it in again',
          () => zoe.call('fdb_skip_brokers', { text: ALPHA.name, undo: 'yes' }),
        ],
      ];

      expect(await rebuild()).toMatchObject({ ok: true });
      const copies = [{ state: zoe.savedState, events: 0 }];
      for (const [name, step] of steps) {
        await step();
        expect(await rebuild(), name).toMatchObject({ ok: true });
        const { request } = (await repository.find(person, asRequestRef(ref))) ?? {};
        copies.push({ state: zoe.savedState, events: request?.log.length ?? 0 });
      }
      // The other request never went, so upstream took it off its list.
      expect((await repository.list(person)).requests).toMatchObject([{ ref }]);

      const events = copies.at(-1)?.events ?? 0;
      const older = copies.filter((copy) => copy.events < events);
      expect(older.length).toBeGreaterThan(8);
      for (const { state } of older) {
        writeFileSync(join(zoe.home, 'state.json'), state);
        expect(await rebuild()).toEqual({ ok: false, problem: 'older' });
      }
      writeFileSync(join(zoe.home, 'state.json'), copies.at(-1)?.state ?? '');
      expect(await rebuild()).toMatchObject({ ok: true });
    });
  },
);
