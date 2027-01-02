import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  RequestReadModel,
  type PersonProfile,
  type UpstreamRecord,
  type UpstreamRequest,
} from '@unlisted/core';
import {
  FakeClock,
  FakeRequestRepository,
  nothingInDoubt,
  RecordingLogger,
  noJobsKnown,
} from '@unlisted/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LIVE_TEST_LIMIT_MS, liveUpstreamDirectory } from '../live-upstream.test-helper.js';
import { placeInUse } from '../jurisdictions/jurisdictions.js';
import { installUpstream, Person, type Installation } from '../person.test-helper.js';
import { fixtureNames, fixtureText, rawFixture } from './fixtures.test-helper.js';
import { readUpstreamRecord } from './index.js';

// A person who has written to companies with an older release goes on with the pinned one.
const upstreamDirectory = liveUpstreamDirectory('the test of records of older releases', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const person = asPersonId('11111111-1111-4111-8111-111111111111');

/** Where a company writes from is what the list says now, so a newer list changes it. */
const withoutList = (request: UpstreamRequest): object => ({ ...request, answersFrom: undefined });
/** And without where the person lives, which upstream changes by itself for somebody whose state has a place now. */
const withoutPlace = ({ details, ...request }: UpstreamRequest): object => ({
  ...withoutList(request),
  details: { ...details, now: { ...details?.now, place: undefined, letter: undefined } },
});

describe.skipIf(upstreamDirectory === undefined)(
  '[state-contract] a record that an older release wrote (skipped unless UNLISTED_UPSTREAM_DIR is set)',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    let upstream: Installation;
    beforeAll(() => {
      upstream = installUpstream(upstreamDirectory ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it.each(fixtureNames())('goes on working after %s', async (name) => {
      const zoe = await Person.create(upstream, (remove) => {
        cleanUp.push(remove);
      });
      const { requests } = rawFixture(name);
      const { profile } = JSON.parse(fixtureText(name)) as { profile: PersonProfile };
      const alike = placeInUse(profile) === profile.place ? withoutList : withoutPlace;
      writeFileSync(join(zoe.home, 'state.json'), fixtureText(name));
      const readRecord = async (): Promise<UpstreamRecord> => {
        const record = await readUpstreamRecord(zoe.home);
        if (record === undefined) throw new Error('Expected a record');
        return record;
      };
      const logger = new RecordingLogger();
      const model = new RequestReadModel({
        jobs: noJobsKnown,
        sendings: nothingInDoubt,
        gateway: { readRecord },
        repository: new FakeRequestRepository(),
        clock: new FakeClock(new Date()),
        logger,
      });
      /** What went stays as it was, and its history only gets longer. The app would refuse it otherwise. */
      const checkRecord = async (): Promise<void> => {
        expect(await model.rebuild(person)).toMatchObject({ ok: true });
        const now = zoe.rawState().requests;
        for (const [ref, before] of Object.entries(requests)) {
          if (!before['sent_at']) continue;
          expect(now[ref]?.['sent_at']).toBe(before['sent_at']);
          const lines = before['log'] as string[];
          expect((now[ref]?.['log'] as string[]).slice(0, lines.length)).toEqual(lines);
        }
      };
      await checkRecord();
      const before = await readRecord();

      // The first call takes in the lists of the pinned release.
      await zoe.call('fdb_status');
      await checkRecord();
      const loaded = await readRecord();
      expect(loaded.requests.map(alike)).toEqual(before.requests.map(alike));
      expect(loaded.waiting).toEqual(before.waiting);

      const { waiting } = loaded;
      expect(waiting.length).toBeGreaterThan(0);
      await zoe.call('fdb_send', { accept_warning: 'yes' });
      expect(zoe.delivered).toEqual(waiting.map(({ to }) => to));
      expect((await readRecord()).waiting).toEqual([]);
      await checkRecord();

      const [ref = '', sent] =
        Object.entries(requests).find(
          ([, { state, via }]) => state === 'sent' && via === undefined,
        ) ?? [];
      const from = String(zoe.rawState().brokers[String(sent?.['broker'])]?.['email']);
      const body = 'Your personal data has been deleted.';
      // Not an id that a recorded folder has as read already.
      const messageId = '<after-the-upgrade@example.com>';
      zoe.receive({ from, subject: `Re: [${ref}]`, body, messageId });
      expect((await zoe.checkInbox()).replies).toMatchObject([{ ref, kind: 'done' }]);
      expect((await zoe.request({ ref })).state).toBe('done');
      await checkRecord();
      expect(logger.entries).toEqual([]);
    });

    const cleanUp: (() => Promise<void>)[] = [];
    afterAll(async () => {
      for (const remove of cleanUp) await remove();
    });
  },
);
