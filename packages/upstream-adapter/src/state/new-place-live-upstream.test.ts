import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  oldDetailsOf,
  RequestReadModel,
  textOfLetter,
  type PersonProfile,
  type UpstreamRecord,
} from '@unlisted/core';
import {
  FakeClock,
  FakeRequestRepository,
  FakeTimers,
  HELD,
  NEVER_STOPS,
  noJobsKnown,
  nothingInDoubt,
  peopleWhoAgreed,
  RecordingLogger,
  RecordingRuns,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { mailServersOnLoopback } from '../mail-servers.test-helper.js';
import { UpstreamMcpClient } from '../mcp/index.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { SubprocessUpstreamGateway } from '../subprocess-upstream-gateway.js';
import { placeInUse } from '../jurisdictions/jurisdictions.js';
import { fixtureText } from './fixtures.test-helper.js';
import { NO_COMMANDS } from '../no-commands.test-helper.js';

// Somebody chose "Another US state" and lives in Oklahoma, and wrote to companies with the release before.
// The pinned one puts them in a place of their own by itself (docs/research/upstream-findings.md, section 14).
const upstreamDirectory = liveUpstreamDirectory('the test of somebody in a new place', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');
/** As the app has them, before it follows upstream. */
const SAVED: PersonProfile = {
  ...{ name: 'Test Person', email: 'zoe@example.org', city: 'Tulsa' },
  ...{ region: 'Oklahoma', country: 'United States', place: 'us_other' },
};
const EVERYBODY = { brokers: 'all', workContacts: true } as const;
const [REMINDED, ASKS_FOR_ID, WAITS] = ['alpha', 'bravo', 'foxtrot'].map(
  (name) => `privacy@${name}.example.org`,
);
/** The general text, and the one that the new place has. */
const [GENERAL, OWN] = ['Under the privacy law of my state of residence', '75A O.S. section 301'];

describe.skipIf(upstreamDirectory === undefined)(
  '[contract-tests] [profile] somebody for whom the pinned release has a new place (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    async function world(test: TestContext) {
      const zoe = await Person.create(upstream, test.onTestFinished);
      const putBack = (state = fixtureText('v1231-oklahoma')): void => {
        writeFileSync(join(zoe.home, 'state.json'), state);
      };
      putBack();
      const logger = new RecordingLogger();
      const gateway = new SubprocessUpstreamGateway({
        folders: { open: () => Promise.resolve(zoe.home) },
        client: new UpstreamMcpClient({ command: upstream.mcp, logger }),
        commands: NO_COMMANDS,
        inherited: { PATH: '/usr/bin:/bin' },
        runs: new RecordingRuns(),
        logger,
        mailCertificates: zoe.certificates,
        mailServers: mailServersOnLoopback(),
        mailCheck: upstream.mailCheck(zoe.certificates),
        people: peopleWhoAgreed(person),
        timers: new FakeTimers(),
      });
      const repository = new FakeRequestRepository();
      const model = new RequestReadModel({
        ...{ gateway, repository, jobs: noJobsKnown, sendings: nothingInDoubt, logger },
        clock: new FakeClock(new Date()),
      });
      const rebuild = () => model.rebuild(person);
      expect(await rebuild()).toMatchObject({ ok: true });
      const read = (): Promise<UpstreamRecord> => gateway.readRecord(person);
      return {
        ...{ zoe, gateway, rebuild, read, putBack, repository },
        place: () => zoe.rawState().profile['place'],
        /** Sends all that waits, and gives who got something. */
        sendAll: async () => {
          const before = zoe.delivered.length;
          const { waiting } = await read();
          const sent = await gateway.sendQueued(
            person,
            zoe.mailbox,
            { approved: waiting, acceptFirstLetterWarning: true, chosen: EVERYBODY },
            HELD,
          );
          expect(sent).toMatchObject({ mayHaveGone: 'none', bounced: [], refused: [] });
          expect(sent.stopped).toBeUndefined();
          return zoe.delivered.slice(before);
        },
        /** What the pages say about the details in each text that waits. */
        marks: async () => {
          const { requests, waiting } = await repository.list(person);
          return waiting.map((letter) =>
            oldDetailsOf(
              requests.find(({ ref }) => ref === letter.ref),
              textOfLetter(letter),
              false,
            ),
          );
        },
      };
    }

    it('gets each letter that waits sent once, as it was approved, and its replies read', async (test) => {
      const it = await world(test);
      const before = await it.read();
      expect(before.waiting.map(({ to }) => to)).toEqual([ASKS_FOR_ID, REMINDED, WAITS]);
      const { requests } = before;

      expect(await it.sendAll()).toEqual([ASKS_FOR_ID, REMINDED, WAITS]);
      expect(it.place()).toBe(placeInUse(SAVED));
      expect(await it.rebuild()).toMatchObject({ ok: true });
      expect((await it.read()).waiting).toEqual([]);
      expect(await it.marks()).toEqual([]);
      // No letter went again to somebody who has one, and none is written again.
      await it.zoe.writeLetters();
      expect((await it.read()).waiting).toEqual([]);

      const went = requests.find(({ brokerName }) => brokerName === 'Charlie Synthetic');
      it.zoe.receive({
        from: 'privacy@charlie.example.org',
        subject: `Re: [${went?.ref ?? ''}]`,
        body: 'We have deleted your personal information.',
      });
      const { replies } = await it.gateway.readReplies(person, it.zoe.mailbox, HELD);
      expect(replies).toMatchObject([{ ref: went?.ref, kind: 'done' }]);
      expect(await it.rebuild()).toMatchObject({ ok: true });
      // The law of a request is the one that its letter named.
      expect(new Set((await it.read()).requests.map(({ law }) => law))).toEqual(
        new Set(['us_other']),
      );
    });

    it('can change their details: what has not gone names the own law then, and nothing else changes', async (test) => {
      const it = await world(test);
      const before = await it.read();
      const place = placeInUse(SAVED);
      await it.gateway.setProfile(person, { ...SAVED, name: 'Zoë Newname', place }, NEVER_STOPS);
      expect(it.place()).toBe(place);

      const after = await it.read();
      expect(after.waiting.slice(0, 2)).toEqual(before.waiting.slice(0, 2));
      expect(before.waiting[2]?.text).toContain(GENERAL);
      expect(after.waiting[2]).toMatchObject({ ref: before.waiting[2]?.ref, to: WAITS });
      expect(after.waiting[2]?.text).toContain(OWN);
      expect(after.waiting[2]?.text).not.toContain(GENERAL);
      expect(await it.rebuild()).toMatchObject({ ok: true });
      expect(await it.marks()).toMatchObject([{ changed: [] }, { changed: [] }, undefined]);

      // The next job does not put them back.
      await it.gateway.listForms(person, NEVER_STOPS);
      expect(it.place()).toBe(place);
      expect((await it.read()).waiting).toEqual(after.waiting);
      expect(await it.sendAll()).toEqual([ASKS_FOR_ID, REMINDED, WAITS]);
    });

    it('says nothing of old details for what is written in the first job', async (test) => {
      const it = await world(test);
      const echo = (await it.read()).requests.find(
        ({ brokerName }) => brokerName === 'Charlie Synthetic',
      );
      it.zoe.receive({
        from: 'privacy@charlie.example.org',
        subject: `Re: [${echo?.ref ?? ''}]`,
        body: 'Please send a copy of your government-issued photo ID.',
      });
      await it.gateway.readReplies(person, it.zoe.mailbox, HELD);
      expect(it.place()).toBe('oklahoma');
      expect(await it.rebuild()).toMatchObject({ ok: true });
      const { waiting } = await it.read();
      const marks = await it.marks();
      const added = waiting.findIndex(({ to }) => to === 'privacy@charlie.example.org');
      expect(marks[added]).toBeUndefined();
      // Of a first letter that waits nothing is said either: it is true, and names no law.
      expect(marks[waiting.findIndex(({ to }) => to === WAITS)]).toBeUndefined();
    });

    it('is moved again when a copy from before is put back, and one that something went after is refused', async (test) => {
      const it = await world(test);
      await it.gateway.listForms(person, NEVER_STOPS);
      expect(it.place()).toBe('oklahoma');
      expect(await it.rebuild()).toMatchObject({ ok: true });
      it.putBack();
      expect(await it.rebuild()).toMatchObject({ ok: true });
      await it.gateway.listForms(person, NEVER_STOPS);
      expect(it.place()).toBe('oklahoma');

      await it.sendAll();
      expect(await it.rebuild()).toMatchObject({ ok: true });
      it.putBack();
      expect(await it.rebuild()).toEqual({ ok: false, problem: 'older' });
    });
  },
);
