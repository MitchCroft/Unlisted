import { fork } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import {
  installUpstream,
  type Installation,
} from '../../../upstream-adapter/src/person.test-helper.js';
import { DECLINE, UNCLEAR, approval, meaningWorld } from './meaning-live.test-helper.js';
import { cleanUp } from './server-process.test-helper.js';

/**
 * What somebody says that an unclear answer means (#523), when the app is stopped halfway, letters were approved
 * before, or the removal tool can write no answer. Otherwise as in `meaning-live-upstream.test.ts`.
 */
const upstreamFolder = liveUpstreamDirectory('What an answer means, after a stop', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const WORKER = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));

let upstream: Installation;

/** The letters to four companies have gone. */
const world = (test: TestContext) =>
  meaningWorld(
    {
      ...{ upstream, upstreamFolder: upstreamFolder ?? '' },
      start: (given) => {
        const child = fork(WORKER, [JSON.stringify(given)], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
          env: { PATH: process.env['PATH'] },
        });
        cleanUp.push(() => child.kill('SIGKILL'));
        return child;
      },
    },
    test,
  );

describe.skipIf(upstreamFolder === undefined)(
  '[reply-classes] what somebody says that an answer means, with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('[review-approve] has no reminder go that waited, was approved before, or was not taken out yet', async (test) => {
      const its = await world(test);
      const { answers, answerOf, got, idle, killedAt, later, letters, post, press, say } = its;
      for (const company of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await answers(company, UNCLEAR);
      await later();
      const due = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((company) => `${company} reminder`);
      expect(await its.waits()).toEqual({ shown: due, inTool: due });
      const went = got().length;

      // Approved, and nothing has begun to go.
      await its.stopWorker();
      expect((await post('send', approval(await letters()))).statusCode).toBe(200);
      expect((await answerOf('Bravo')).canSayMeaning?.takesOut).toHaveLength(1);
      expect((await press('Bravo', 'deleted')).statusCode).toBe(200);
      await its.startWorker();
      await idle();
      expect(got()).toHaveLength(went);
      expect(await its.sending()).toMatchObject({
        state: 'ended',
        stopped: { why: 'answer-said' },
      });
      const rest = ['Alpha reminder', 'Charlie reminder', 'Delta reminder'];
      expect(await its.waits()).toEqual({ shown: rest, inTool: rest });

      // Stopped before the tool was told. The letter still waits there, and nobody is shown it or can send it.
      await killedAt('before gateway.setAside', () => press('Charlie', 'refused'));
      const left = ['Alpha reminder', 'Delta reminder'];
      expect(await its.waits()).toEqual({ shown: left, inTool: rest });
      await say('Delta', 'nothing');
      expect(await its.waits()).toEqual({
        shown: ['Alpha reminder'],
        inTool: ['Alpha reminder', 'Charlie reminder'],
      });
      await its.sameDetails();
      expect(await its.sendAll()).toEqual(['privacy@alpha.example.org']);
      expect(got()).toHaveLength(went + 1);
      // The job that looks what is due takes it out as well.
      await later();
      expect((await its.waits()).inTool).not.toContain('Charlie reminder');
    });

    it('[failure-contract] has one answer that declines, or none, after a stop halfway', async (test) => {
      const its = await world(test);
      const { answers, killedAt, press, request, say, waits } = its;
      await answers('Bravo', UNCLEAR);
      await answers('Charlie', UNCLEAR);
      const none = { shown: [], inTool: [] };
      await killedAt('before gateway.reportForm', () => press('Bravo', 'details'));
      expect(await waits()).toEqual(none);
      expect(await request('Bravo')).toMatchObject({ said: { meaning: 'details' } });
      // The same press again has it written.
      await say('Bravo', 'details');
      const one = { shown: [`Bravo ${DECLINE}`], inTool: [`Bravo ${DECLINE}`] };
      expect(await waits()).toEqual(one);

      await killedAt('after gateway.reportForm', () => press('Charlie', 'details'));
      const both = [`Bravo ${DECLINE}`, `Charlie ${DECLINE}`];
      expect(await waits()).toEqual({ shown: both, inTool: both });
      await say('Charlie', 'details');
      expect(await waits()).toEqual({ shown: both, inTool: both });
    });

    it('[failure-contract] has the answer that declines written again when it was wanted again before it was taken out', async (test) => {
      const its = await world(test);
      const { answers, idle, killedAt, press, request, say, sendAll, waits } = its;
      const both = [`Bravo ${DECLINE}`, `Charlie ${DECLINE}`];
      const all = { shown: both, inTool: both };
      for (const company of ['Bravo', 'Charlie']) {
        await answers(company, UNCLEAR);
        await say(company, 'details');
      }
      expect(await waits()).toEqual(all);

      // Nothing has begun, for example because another job goes on.
      await its.stopWorker();
      for (const meaning of ['not-sure', 'details'] as const) {
        const pressed = await press('Bravo', meaning);
        expect(pressed.statusCode, pressed.body).toBe(200);
      }
      await its.startWorker();
      const states = (await idle()).slice(0, 2).map(({ state }) => state);
      expect(states).toEqual(['done', 'done']);
      expect(await waits()).toEqual(all);

      // Killed in the middle of a job, right before the letter is taken out and right after it. What waits fails
      // then, as after every such stop, and the same press asks for it again.
      for (const [company, at, left] of [
        ['Bravo', 'before gateway.setAside', both],
        ['Charlie', 'after gateway.setAside', both.slice(0, 1)],
      ] as const) {
        await killedAt(at, async () => {
          expect((await press(company, 'not-sure')).statusCode).toBe(200);
          return press(company, 'details');
        });
        expect(await waits()).toEqual({ shown: left, inTool: left });
        expect(await request(company)).toMatchObject({ said: { meaning: 'details' } });
        await say(company, 'details');
        expect(await waits()).toEqual(all);
      }
      await its.sameDetails();
      expect(await sendAll()).toEqual(['privacy@bravo.example.org', 'privacy@charlie.example.org']);
    });

    it('[review-approve] has the letters to others go as they were approved, whatever somebody says about this one', async (test) => {
      const its = await world(test);
      const { answers, got, idle, later, letters, post, press, say, waits } = its;
      await answers('Bravo', UNCLEAR);
      await say('Bravo', 'deleted');
      await later();
      const due = ['Alpha reminder', 'Charlie reminder', 'Delta reminder'];
      expect(await waits()).toEqual({ shown: due, inTool: due });
      const went = got().length;

      await its.stopWorker();
      expect((await post('send', approval(await letters()))).statusCode).toBe(200);
      for (const meaning of ['refused', 'details'] as const) {
        const pressed = await press('Bravo', meaning);
        expect(pressed.statusCode, pressed.body).toBe(200);
      }
      await its.startWorker();
      await idle();
      expect(got().slice(went)).toHaveLength(3);
      const sending = await its.sending();
      expect(sending.state === 'ended' ? sending.stopped : sending.state).toBeUndefined();
      // Written after they went, and it waits for a yes of its own.
      expect(await waits()).toEqual({ shown: [`Bravo ${DECLINE}`], inTool: [`Bravo ${DECLINE}`] });
    });

    it('[failure-contract] only notes it where the tool can write no answer, and nothing is put on hold', async (test) => {
      const its = await world(test);
      const { answers, later, readRecord, request, say, waits, zoe } = its;
      await answers('Bravo', UNCLEAR);
      const { ref } = await request('Bravo');
      // Their address does not work any more, by what the tool has written down.
      const file = its.inFile();
      Object.assign(file.requests[ref] ?? {}, { bounced_to: 'privacy@bravo.example.org' });
      writeFileSync(join(its.home, 'state.json'), JSON.stringify(file));
      await its.useWhatIsThere();
      const state = async () =>
        (await readRecord()).requests.find((each) => each.ref === ref)?.state;
      const before = await state();
      expect(await say('Bravo', 'details')).toMatchObject({ noAnswerBecause: 'no-address' });
      expect(await state()).toBe(before);
      expect(await waits()).toEqual({ shown: [], inTool: [] });
      await later();
      expect(await state()).not.toBe('form_blocked');
      expect(zoe.delivered).toHaveLength(4);
    });
  },
);
