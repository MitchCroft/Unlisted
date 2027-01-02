import { fork } from 'node:child_process';
import { networkInterfaces } from 'node:os';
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
import { DECLINE, UNCLEAR, meaningWorld } from './meaning-live.test-helper.js';
import { cleanUp } from './server-process.test-helper.js';

/**
 * Somebody says what an unclear answer means (#523), over HTTP, in the app as `main.ts` puts it together, with
 * the real pinned removal tool and mail servers on this machine. It has each row of the plan that the owner
 * agreed to, so a new release of the tool that does something else there fails here. All data is synthetic, and
 * nothing here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('What an answer means, over HTTP', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const WORKER = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));
const UNCLEAR_TOO = 'Hello again. Which shoes do you mean?';
const RECEIPT = 'We have received your request and will reply within 30 days.';
const DONE = 'We have deleted all personal information that we held about you.';
const REFUSAL = 'We refuse your request.';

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

    it('has the status and the letters of each choice, until a real answer comes', async (test) => {
      const its = await world(test);
      const { answers, answerOf, inFile, later, request, say, sendAll, waits } = its;
      for (const company of ['Alpha', 'Bravo', 'Charlie', 'Delta']) await answers(company, UNCLEAR);
      const taught = inFile();
      expect(await waits()).toEqual({ shown: [], inTool: [] });

      const before = await request('Charlie');
      await say('Bravo', 'deleted');
      // It counts for one company only, although the other one wrote the same.
      const { nextLook: _, ...charlie } = { nextLook: undefined, ...(await request('Charlie')) };
      expect(charlie).toEqual(before);
      await say('Charlie', 'nothing');
      await say('Delta', 'refused');
      const { noAnswerBecause } = await say('Alpha', 'details');
      expect(noAnswerBecause).toBeUndefined();

      const statuses = async () =>
        Promise.all(
          ['Alpha', 'Bravo', 'Charlie', 'Delta'].map(async (company) => {
            const { status } = await request(company);
            return status.kind === 'mapped' ? [status.bucket, status.label] : status.kind;
          }),
        );
      expect(await statuses()).toEqual([
        ['needs_you', 'Answer drafted'],
        ['they_say_resolved', 'You said: they say it is deleted'],
        ['they_say_resolved', 'You said: they say they have nothing'],
        ['needs_escalation', 'You said: they refuse'],
      ]);
      // One answer that declines waits for a look, and nothing was taught to the tool or left out in it.
      expect(await waits()).toEqual({
        shown: [`Alpha ${DECLINE}`],
        inTool: [`Alpha ${DECLINE}`],
      });
      expect([inFile().learned, inFile().skip]).toEqual([taught.learned, taught.skip]);
      expect(await sendAll()).toEqual(['privacy@alpha.example.org']);
      expect((await statuses())[0]?.[0]).toBe('waiting_on_broker');

      // The reminder comes as usual for that one, and for none of the others, however often it is due.
      for (const _ of [1, 2]) {
        await later();
        expect(await waits()).toEqual({ shown: ['Alpha reminder'], inTool: ['Alpha reminder'] });
      }
      expect(await sendAll()).toEqual(['privacy@alpha.example.org']);

      // A real answer counts from then on, also for the one that was said to be over.
      await answers('Bravo', REFUSAL);
      await answers('Delta', DONE);
      const [, bravo, , delta] = await statuses();
      // The tool writes one answer to a first refusal by itself.
      expect([bravo, delta?.[0]]).toEqual([['needs_you', 'Answer drafted'], 'they_say_resolved']);
      expect(JSON.stringify([bravo, delta])).not.toContain('You said');
      expect(await request('Bravo')).not.toHaveProperty('said');
      expect(await answerOf('Bravo')).not.toHaveProperty('canSayMeaning');
      // What was said stays in the timeline.
      const lines = (await request('Bravo')).timeline.flatMap((line) =>
        line.kind === 'reply' ? [line.reply.said?.meaning] : [],
      );
      expect(lines).toContain('deleted');
    });

    it('follows each change of it, before and after the answer went', async (test) => {
      const its = await world(test);
      const { answers, answerOf, got, later, request, say, sendAll, waits } = its;
      await answers('Bravo', UNCLEAR);
      await answers('Charlie', UNCLEAR);
      await say('Bravo', 'details');
      await say('Charlie', 'details');
      expect((await waits()).inTool).toEqual([`Bravo ${DECLINE}`, `Charlie ${DECLINE}`]);
      // Before it went: it is taken out.
      expect((await answerOf('Bravo')).canSayMeaning?.takesOut).toMatchObject([
        { followUp: DECLINE },
      ]);
      await say('Bravo', 'refused');
      expect(await waits()).toEqual({
        shown: [`Charlie ${DECLINE}`],
        inTool: [`Charlie ${DECLINE}`],
      });
      expect((await request('Bravo')).status).toMatchObject({ bucket: 'needs_escalation' });
      // The tool can write it once more, because none went.
      await say('Bravo', 'details');
      expect((await waits()).inTool).toEqual([`Bravo ${DECLINE}`, `Charlie ${DECLINE}`]);
      await say('Bravo', 'deleted');

      expect(await sendAll()).toEqual(['privacy@charlie.example.org']);
      // After it went: what comes later follows the new choice, and the tool writes none again.
      await say('Charlie', 'deleted');
      const went = got().length;
      await later();
      const { shown } = await waits();
      expect(shown.filter((name) => /Bravo|Charlie/.test(name))).toEqual([]);
      expect(await say('Charlie', 'details')).toMatchObject({ noAnswerBecause: 'went-before' });
      await say('Charlie', 'deleted');

      // Nobody is sure any more, so the next reminder that is due comes again, and only for that one.
      await say('Bravo', 'not-sure');
      await later();
      const again = (await waits()).shown.filter((name) => /Bravo|Charlie/.test(name));
      expect(again).toEqual(['Bravo reminder']);
      expect(got()).toHaveLength(went);
    });

    it('takes a reminder out for the answer that declines, and another one comes when it is due', async (test) => {
      const { answers, later, say, sendAll, waits } = await world(test);
      await answers('Bravo', UNCLEAR);
      await later();
      const ofBravo = async () => (await waits()).inTool.filter((name) => name.startsWith('Bravo'));
      expect(await ofBravo()).toEqual(['Bravo reminder']);
      await say('Bravo', 'details');
      expect(await ofBravo()).toEqual([`Bravo ${DECLINE}`]);
      // None comes while the answer waits for a look.
      await later();
      expect(await ofBravo()).toEqual([`Bravo ${DECLINE}`]);
      expect(await sendAll()).toContain('privacy@bravo.example.org');
      await later();
      expect(await ofBravo()).toEqual(['Bravo reminder']);
    });

    it('stays as it is after a receipt and a second look, and asks again after another unclear answer', async (test) => {
      const its = await world(test);
      const { answers, answerOf, ask, idle, later, personId, press, request, say, waits, zoe } =
        its;
      const { ref } = await request('Bravo');
      const mail = (body: string) => ({
        ...{ from: 'Privacy team <privacy@bravo.example.org>', body },
        subject: `Re: Privacy request [${ref}]`,
      });
      const look = async () => {
        const pressed = await ask('POST', `/api/people/${personId}/replies/look`);
        expect(pressed.statusCode, pressed.body).toBe(202);
        await idle();
      };
      zoe.receive(mail(UNCLEAR));
      await look();
      await say('Bravo', 'deleted');
      const said = (await request('Bravo')).said;
      zoe.receive(mail(RECEIPT));
      await look();
      expect((await request('Bravo')).said).toEqual(said);

      // Somebody has the first answer on their screen while the next one comes.
      const old = await answerOf('Bravo');
      await answers('Bravo', UNCLEAR_TOO);
      const url = `/api/people/${personId}/replies/${old.id}/meaning`;
      const late = await ask('POST', url, { meaning: 'refused', seen: old.canSayMeaning?.mark });
      expect(late.json()).toMatchObject({ reason: 'changed-since' });
      expect(await request('Bravo')).toMatchObject({ toDo: 'read-reply' });
      expect(await request('Bravo')).not.toHaveProperty('said');
      await later();
      expect((await waits()).shown).not.toContain('Bravo reminder');
      expect((await press('Bravo', 'refused', UNCLEAR_TOO)).statusCode).toBe(200);
      await idle();
      expect((await request('Bravo')).status).toMatchObject({ label: 'You said: they refuse' });
    });
  },
);
