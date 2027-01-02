import { appendFileSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  asPersonId,
  CONSENT_WORDINGS,
  type Day,
  type PersonId,
  type SavedPerson,
} from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import {
  installUpstream,
  Person,
  type Installation,
} from '../../../upstream-adapter/src/person.test-helper.js';
import { liveApp, PASSWORD } from './live-app.test-helper.js';

/**
 * The daily round of three people over some weeks, in the app as `main.ts` puts it together, with the real
 * pinned removal tool and mail servers on this machine. All data is synthetic, and nothing here has a network.
 *
 * The clock of this computer stays as it is. In place of that, all that the app and the tool have written down
 * moves into the past.
 */
const upstreamFolder = liveUpstreamDirectory('The daily round', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const DAY_MS = 24 * 60 * 60_000;
const before = (day: Day, days: number): Day =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

let upstream: Installation;

interface RawState {
  readonly requests: Record<string, Record<string, unknown>>;
}

/** Zoë has a mailbox, Ben sends by hand, and the mail server of Cleo's mailbox does not answer any more. */
async function world(test: TestContext) {
  const start = () => {
    throw new Error('No process is killed here');
  };
  const parts = { upstream, upstreamFolder: upstreamFolder ?? '', start };
  const its = await liveApp(parts, test);
  const { allowed, ask, homeOf, idle, letters, personId: zoe, post, repositories, sending } = its;
  const { folderDetails, jobRepository, openJobs, people, schedule } = repositories;

  const shown = await letters();
  const { consent, detailsVersion: basedOn, listVersion, mailbox } = shown;
  const approved = {
    ...{ consent, basedOn, listVersion, mailbox, setAside: [] },
    letters: shown.letters.map(({ fingerprint, followUp, ref }) => ({
      ref,
      followUp,
      fingerprint,
    })),
  };
  expect((await post('send', approved)).statusCode).toBe(200);
  await vi.waitFor(
    async () => {
      expect((await sending()).state).toBe('ended');
    },
    {
      ...{ timeout: 60_000, interval: 100 },
    },
  );
  await idle();

  // So that the real list has few companies for them.
  const few = { startingSet: 'people-search', workContacts: false } as const;

  const noJobOf = (id: PersonId) =>
    vi.waitFor(
      async () => {
        expect(await openJobs.hasOpenJobs(id)).toBe(false);
      },
      {
        ...{ timeout: 60_000, interval: 50 },
      },
    );
  /** Somebody else with a copy of her folder, so that the same letters have gone. */
  const addPerson = async (name: string): Promise<PersonId> => {
    const details = {
      name,
      email: 'zoe@example.org',
      city: 'Leeds',
      country: 'United Kingdom',
      place: 'uk',
    };
    const added = await ask('POST', '/api/people', { displayName: name, details });
    expect(added.statusCode, added.body).toBe(200);
    const { person } = added.json<SavedPerson>();
    const yes = { wordingId: CONSENT_WORDINGS.guardian.id, givenFor: 'guardian' };
    const agreed = await ask('POST', `/api/people/${person.id}/consent`, {
      ...{ ...yes, basedOn: person.detailsVersion },
    });
    expect(agreed.statusCode, agreed.body).toBe(200);
    const id = asPersonId(person.id);
    await noJobOf(id);
    cpSync(homeOf(zoe), homeOf(id), { recursive: true });
    await its.useWhatIsThere(id);
    await folderDetails.noteVersion(id, person.detailsVersion);
    return id;
  };
  const ben = await addPerson('Ben Example');
  await people.rememberByHand(ben, true);
  const cleo = await addPerson('Cleo Example');
  const servers = await Person.create(upstream, test.onTestFinished);
  const { settings } = servers.mailbox;
  appendFileSync(its.zoe.certificates, readFileSync(servers.certificates, 'utf8'));
  allowed.allow(
    { ...{ host: 'localhost', port: settings.sending.port }, use: 'sending' },
    { ...{ host: 'localhost', port: settings.reading.port }, use: 'reading' },
  );
  const path = `/api/people/${cleo}/mailbox`;
  const saved = await ask('PUT', path, { settings, password: PASSWORD });
  expect(saved.statusCode, saved.body).toBe(200);
  await vi.waitFor(
    async () => {
      expect((await ask('GET', path)).json()).toMatchObject({ test: { state: 'passed' } });
    },
    { timeout: 40_000, interval: 100 },
  );
  await servers.imap.stop();

  const all = [zoe, ben, cleo];
  for (const id of all) {
    await noJobOf(id);
    await people.changeSettings(id, few);
    await people.noteSetUpFinished(id);
  }
  const everybody = async () => {
    const found = await schedule.list();
    expect(found.every(({ stored }) => stored !== undefined)).toBe(true);
    return found;
  };
  /** One job of it runs at a time. */
  const patience = { timeout: 240_000, interval: 200 };
  await vi.waitFor(everybody, patience);

  /** So many days go by, and then everybody has had a round. What each of its jobs was, and how it ended. */
  const after = async (days: number): Promise<Record<string, string>> => {
    for (const id of all) {
      const file = join(homeOf(id), 'state.json');
      const state = JSON.parse(readFileSync(file, 'utf8')) as RawState;
      for (const request of Object.values(state.requests)) {
        for (const time of ['created', 'sent_at', 'due_at', 'reminded', 'notice_due']) {
          // 0 for one that is not there yet.
          const was = Number(request[time] ?? 0);
          if (was > 0) request[time] = was - (days * DAY_MS) / 1000;
        }
      }
      writeFileSync(file, JSON.stringify(state));
      await its.useWhatIsThere(id);
    }
    const known = new Set<string>();
    for (const id of all)
      for (const job of await jobRepository.listNewest(id, 1000)) known.add(job.id);
    for (const { id, stored } of await everybody()) {
      if (stored === undefined) continue;
      const { round, version } = stored;
      const moved = {
        ...round,
        // A day more, so that it does not matter what time it is now.
        begunOn: before(round.begunOn, days + 1),
        wroteNewOn: before(round.wroteNewOn, days),
      };
      expect(await schedule.save(id, version, moved)).toBe(true);
    }
    const today = new Date().toISOString().slice(0, 10);
    await vi.waitFor(async () => {
      for (const { hasOpenJob, stored } of await everybody()) {
        expect([hasOpenJob, stored?.round.jobId]).toEqual([false, undefined]);
        expect(Date.parse(stored?.round.begunOn ?? '')).toBeGreaterThanOrEqual(
          Date.parse(before(today, 1)),
        );
      }
    }, patience);
    const ran = async (id: PersonId): Promise<string> =>
      (await jobRepository.listNewest(id, 1000))
        .filter((job) => !known.has(job.id))
        .reverse()
        .map(({ kind, state, failure }) => [kind, state, failure].filter(Boolean).join(' '))
        .join(', ');
    return { zoe: await ran(zoe), ben: await ran(ben), cleo: await ran(cleo) };
  };
  /** How many letters of each kind wait for somebody. */
  const waitingFor = async (id: PersonId): Promise<Record<string, number>> => {
    const counts: Record<string, number> = {};
    for (const { kind } of (await its.readRecord(id)).waiting)
      counts[kind] = (counts[kind] ?? 0) + 1;
    return counts;
  };
  /** The lines of all histories, as the tool has them. */
  const linesOf = async (id: PersonId): Promise<number> =>
    (await its.readRecord(id)).requests.reduce((sum, { log }) => sum + log.length, 0);
  return { ...its, ids: { zoe, ben, cleo }, after, waitingFor, linesOf };
}

describe.skipIf(upstreamFolder === undefined)(
  '[schedule] the daily round with the real removal tool',
  { timeout: 4 * LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('looks, reminds and writes for three people over five weeks, and sends nothing', async (test) => {
      const its = await world(test);
      const { after, got, ids, linesOf, logger, readRecord, waitingFor, zoe: mail } = its;
      const sent = got().length;
      expect(sent).toBeGreaterThan(2);

      const looked = 'read_replies done';
      const failed = 'read_replies failed mailbox-not-read';
      const quiet = { zoe: `${looked}, chase done`, ben: 'chase done', cleo: failed };
      expect(await after(1)).toEqual(quiet);
      for (const id of Object.values(ids)) expect(await waitingFor(id)).toEqual({});

      // One company answers, and the round of the next day finds it.
      const answered = (await readRecord(ids.zoe)).requests.find(({ brokerName }) =>
        brokerName.startsWith('Bravo'),
      );
      if (answered === undefined) throw new Error('No request to Bravo');
      mail.receive({
        from: 'Privacy team <privacy@bravo.example.org>',
        subject: `Re: Privacy request [${answered.ref}]`,
        body: 'We have deleted all personal information that we held about you.',
      });
      expect(await after(1)).toEqual(quiet);
      const stateOfBravo = async (id: PersonId) =>
        (await readRecord(id)).requests.find(({ ref }) => ref === answered.ref)?.state;
      expect([await stateOfBravo(ids.zoe), await stateOfBravo(ids.ben)]).toEqual(['done', 'sent']);

      // A week after the start there are letters to new companies, also for Cleo, and no reminder.
      expect(await after(5)).toEqual({
        ...{ zoe: `${looked}, prepare done`, ben: 'prepare done', cleo: `${failed}, prepare done` },
      });
      const first = await waitingFor(ids.zoe);
      expect(Object.keys(first)).toEqual(['first-letter']);
      expect(await waitingFor(ids.cleo)).toEqual(first);

      // Nobody else has answered for five weeks.
      expect(await after(28)).toMatchObject({
        zoe: `${looked}, prepare done`,
        ben: 'prepare done',
      });
      const late = await waitingFor(ids.zoe);
      expect(late['reminder']).toBeGreaterThan(0);
      // Nobody has read what the company wrote to Ben.
      expect((await waitingFor(ids.ben))['reminder']).toBe((late['reminder'] ?? 0) + 1);
      expect(await waitingFor(ids.cleo)).not.toHaveProperty('reminder');

      // And none comes twice, on any day after.
      const lines = [await linesOf(ids.zoe), await linesOf(ids.ben)];
      expect(await after(1)).toEqual(quiet);
      expect(await after(1)).toEqual(quiet);
      expect(await waitingFor(ids.zoe)).toEqual(late);
      expect([await linesOf(ids.zoe), await linesOf(ids.ben)]).toEqual(lines);

      expect(got()).toHaveLength(sent);
      for (const text of ['Cleo Example', 'Ben Example', 'bravo.example.org', PASSWORD]) {
        expect(logger.contains(text)).toBe(false);
      }
    });
  },
);
