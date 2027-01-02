import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROUTES } from '@unlisted/core';
import { describe, expect, it, vi, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { openRepositories, SystemClock } from '../../../../apps/server/src/compose.js';
import { setupCodeIn, surroundings } from '../../../../apps/server/src/journeys/app.test-helper.js';
import { Visitor } from '../../../../apps/server/src/journeys/visitor.test-helper.js';
import { NodeTimers } from '../../../jobs/src/index.js';
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import { RecordingLogger } from '../recording-logger.js';
import { freePort } from './server-process.test-helper.js';

/**
 * The part of the first journey in which the app is killed while it sends, and started again. It is the real
 * `main.ts` in a process of its own, with the real pinned removal tool. It is here and not with the other
 * journeys, because tests in the apps may not start processes. All data is synthetic, and nothing here has a
 * network.
 */
const upstreamFolder = liveUpstreamDirectory('The journey with a power cut', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const SERVER = fileURLToPath(new URL('../../../../apps/server/src/main.ts', import.meta.url));
const ZOE = 'zoe@example.org';
const PASSWORD = 'marker horse battery staple';

async function world({ onTestFinished }: TestContext) {
  const port = await freePort();
  const baseUrl = `http://localhost:${String(port)}`;
  const around = await surroundings(upstreamFolder ?? '', baseUrl, [ZOE]);
  onTestFinished(around.end);
  const dataRoot = join(around.folder, 'data');
  mkdirSync(dataRoot);
  const settings: Record<string, string> = {
    ...around.settingsFor(dataRoot),
    PORT: String(port),
  };
  let written = '';
  let child: ChildProcess | undefined;
  const kill = async () => {
    if (child?.exitCode !== null || child.signalCode !== null) return;
    const over = once(child, 'exit');
    child.kill('SIGKILL');
    await over;
  };
  onTestFinished(kill);
  return {
    ...around,
    kill,
    log: () => written,
    visitor: () => new Visitor(`http://127.0.0.1:${String(port)}`, baseUrl),
    start: async (more: Readonly<Record<string, string>>) => {
      const started = fork(SERVER, {
        execArgv: ['--import', 'tsx'],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...settings, ...more },
      });
      child = started;
      for (const stream of [started.stdout, started.stderr]) {
        stream?.on('data', (text: Buffer) => (written += text.toString()));
      }
      await vi.waitFor(
        async () => {
          expect(started.exitCode, written).toBeNull();
          expect((await fetch(`http://127.0.0.1:${String(port)}/healthz`)).status).toBe(200);
        },
        { timeout: 60_000, interval: 50 },
      );
    },
    /** What the app that is back does by itself after two minutes without a sign of life of the job. */
    noticeCutOff: async () => {
      const clock = new SystemClock();
      const { close, jobRepository } = await openRepositories({
        ...{ url: settings['DATABASE_URL'] ?? '', clock, timers: new NodeTimers() },
        ...{ logger: new RecordingLogger(), appVersion: '0.0.0-test' },
      });
      const running = await jobRepository.listRunning();
      for (const job of running) await jobRepository.failAbandoned(job, clock.now(), 'cut-off');
      await close();
      return running.length;
    },
  };
}

describe.skipIf(upstreamFolder === undefined)(
  '[phase-1] the first journey with a power cut while letters go, with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('writes to no company twice, and asks about each letter that may have gone', async (test) => {
      const its = await world(test);
      const [mail] = its.mailboxes;
      if (mail === undefined) throw new Error('No mailbox');
      const signIn = { body: { email: ZOE, password: PASSWORD } };
      const recipients = () => mail.delivered().map(({ to }) => to);

      await its.start({ LETTERS_A_DAY: '3' });
      const zoe = its.visitor();
      const account = { code: setupCodeIn(its.log()), displayName: 'Zoë', ...signIn.body };
      await zoe.ask(ROUTES.makeFirstAdmin, { body: account });
      await zoe.ask(ROUTES.signIn, signIn);
      for (const use of ['sending', 'reading'] as const) {
        const { host, port } = mail.settings[use];
        await zoe.ask(ROUTES.allowMailServer, { body: { host, port, use } });
      }
      const requests = await zoe.setUp('Zoë Example', mail);
      const shown = await requests.letters();
      expect((await requests.approve(shown)).status).toBe(200);
      // At the moment when the second one is there. Nobody knows what the removal tool has noted by then.
      await vi.waitFor(
        () => {
          expect(recipients().length).toBeGreaterThanOrEqual(2);
        },
        { timeout: 60_000, interval: 1 },
      );
      await its.kill();
      const gone = recipients();
      expect(gone).toHaveLength(2);

      expect(await its.noticeCutOff()).toBe(1);
      await its.start({ LETTERS_A_DAY: '5' });
      // The same browser is still signed in. Nothing goes by itself.
      const overview = await zoe.ask(ROUTES.overview, requests);
      expect([overview.stuck, overview.hold?.why]).toEqual(['on-hold', 'cut-off']);
      expect((await requests.letters()).whyNotSend).toBe('on-hold');

      // She is the admin too, and goes on with what is there.
      const { people } = await zoe.ask(ROUTES.peopleOnHold, {});
      const [held] = people;
      expect([people.length, held?.why]).toEqual([1, 'cut-off']);
      const { fingerprint = '', id = '' } = held ?? {};
      await zoe.ask(ROUTES.useWhatIsThere, { params: { held: id }, body: { fingerprint } });
      await requests.untilIdle();

      const sending = await zoe.ask(ROUTES.sending, requests);
      if (sending.state !== 'ended') throw new Error(`It is ${sending.state}`);
      const addressOf = ({ ref }: { readonly ref: string }) =>
        shown.letters.find((letter) => letter.ref === ref)?.to;
      // What the page says of each letter is true, or a question.
      const [went, open] = [sending.went.map(addressOf), sending.open.map(addressOf)];
      for (const to of went) expect(gone).toContain(to);
      for (const to of gone) expect([...went, ...open]).toContain(to);
      expect(sending.stillWait.map(addressOf).filter((to) => gone.includes(to))).toEqual([]);
      expect((await requests.letters()).whyNotSend).toBe('open-question');
      expect((await requests.approve(await requests.letters())).error.reason).toBe('open-question');

      // The day had room for three.
      const openGone = open.filter((to) => gone.includes(to));
      expect(sending.openAtMost).toBe(Math.min(open.length, 3 - went.length));
      expect(sending.openAtMost).toBeGreaterThanOrEqual(openGone.length);
      // Each has what helps to find it in a mailbox.
      for (const { ref, subject, to } of sending.open) {
        const its = shown.letters.find((letter) => letter.ref === ref);
        expect([to, subject]).toEqual([its?.to, its?.subject]);
      }

      // She looks into the folder "Sent", ticks those that are there, is not sure about one, and presses once.
      const namesOf = (isGone: boolean) =>
        sending.open
          .filter((letter) => gone.includes(addressOf(letter)) === isGone)
          .map(({ ref }) => ({ ref }));
      const [unsure, ...didNotGo] = namesOf(false);
      if (unsure === undefined) throw new Error('All went');
      const list = { went: namesOf(true), didNotGo, cannotTell: [unsure] };
      const press = () =>
        zoe.send(ROUTES.sayWhichWent, {
          params: requests.params,
          body: { sendId: sending.id, ...list },
        });
      expect((await press()).status).toBe(200);
      // The same press once more changes nothing.
      expect((await press()).error.reason).toBe('letters-changed');
      // Nothing goes before she has chosen what counts for that one. It is to go again.
      expect((await requests.letters()).whyNotSend).toBe('open-question');
      const choose = () =>
        zoe.send(ROUTES.sayWhatCounts, {
          params: requests.params,
          body: { sendId: sending.id, sendAgain: [unsure], countAsSent: [] },
        });
      expect((await choose()).status).toBe(200);
      expect((await choose()).error.reason).toBe('letters-changed');
      await requests.untilIdle();
      if ((await requests.letters()).whyNotSend === 'folder-behind') {
        await zoe.ask(ROUTES.takeOutNotChosen, requests);
        await requests.untilIdle();
      }
      const rest = await requests.letters();
      expect(rest.whyNotSend).toBeUndefined();
      expect(rest.letters.map(({ to }) => to).sort()).toEqual(
        shown.letters
          .map(({ to }) => to)
          .filter((to) => !gone.includes(to))
          .sort(),
      );
      expect(recipients()).toEqual(gone);

      // The one that was cut off counts for the day with all three, so two are left.
      const second = await requests.sendAll(rest);
      expect([second.went.length, second.open.length]).toEqual([2, 0]);
      expect([recipients().length, new Set(recipients()).size]).toEqual([4, 4]);
      const { sent } = await zoe.ask(ROUTES.sentLetters, requests);
      expect(sent.map(addressOf).sort()).toEqual([...recipients()].sort());
    });
  },
);
