import { fork } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RepliesAnswer, ReplyAnswer, RequestAnswer, RunAnswer } from '@unlisted/core';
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
import { liveApp } from './live-app.test-helper.js';
import { cleanUp } from './server-process.test-helper.js';

/**
 * "Add an answer" and the forms of companies over HTTP, in the app as `main.ts` puts it together, with the real
 * pinned removal tool. All data is synthetic, and nothing here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('Answers over HTTP', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const WORKER = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));
const MARKER = 'marker-of-what-came-by-post';
const ID_DEMAND = 'Please send a copy of your government-issued photo ID.';
const OTHER_DEMAND = 'We still need a copy of your passport before we can go on.';
const USE_FORM = 'Please use our online form to submit your request.';

let upstream: Installation;

/** An answer to Alpha and the first letters to Bravo, Charlie and Delta wait. Nothing is sent here. */
async function world(test: TestContext) {
  const its = await liveApp(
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
  const { ask, folder, idle, letters, logger, personId, readRecord, repositories } = its;
  // Without the letters that a job would write now to companies of the real list.
  await repositories.people.noteSetUpFinished(personId);
  const url = `/api/people/${personId}`;
  const get = async <T>(path: string): Promise<T> => {
    const response = await ask('GET', `${url}${path}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };
  const waiting = async (company: string) => {
    const found = (await letters()).letters.find((each) => each.company.startsWith(company));
    if (found === undefined) throw new Error(`Nothing waits for ${company}`);
    return found;
  };
  /** Until its job is over. */
  const ended = async (response: Awaited<ReturnType<typeof ask>>): Promise<RunAnswer> => {
    expect([200, 202], response.body).toContain(response.statusCode);
    const { id } = response.json<RunAnswer>();
    const run = (await idle()).find((each) => each.id === id);
    if (run === undefined) throw new Error('No run');
    return run;
  };
  const press = (ref: string, text: string, sentMyself?: string) =>
    ask('POST', `${url}/requests/${ref}/reply`, {
      text,
      ...(sentMyself === undefined ? {} : { sentMyself }),
    });
  return {
    ...its,
    ...{ ended, press, waiting },
    request: (ref: string) => get<RequestAnswer>(`/requests/${ref}`),
    form: (ref: string, path: string, body: object) =>
      ask('POST', `${url}/requests/${ref}/${path}`, body),
    /** What the person sees of the answers of one company. */
    answers: async (ref: string) =>
      Promise.all(
        (await get<RepliesAnswer>('/replies')).replies
          .filter((reply) => reply.ref === ref)
          .map(async ({ id }) => {
            const { content, kind, text } = await get<ReplyAnswer>(`/replies/${id}`);
            return `${kind}: ${content?.text ?? text}`;
          }),
      ),
    inTool: async (ref: string) => {
      const record = await readRecord();
      const found = record.requests.find((each) => each.ref === ref);
      const waits = record.waiting.filter((each) => each.ref === ref);
      return {
        state: found?.state,
        replies: (found?.replyLines ?? []).map(({ kind }) => kind),
        waits: waits.map(({ followUp }) => followUp ?? 'first letter'),
      };
    },
    /** In which files of the app this is, and whether it is in the log. */
    whereIs: (what: string) => [
      ...readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((name) => {
        const path = join(folder, name);
        return statSync(path).isFile() && readFileSync(path, 'latin1').includes(what);
      }),
      ...(logger.contains(what) ? ['the log'] : []),
    ],
  };
}

describe.skipIf(upstreamFolder === undefined)(
  '[reply-classes] "Add an answer" over HTTP with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('asks about a letter that waits, marks only that one after a yes, and notes the answer once', async (test) => {
      const its = await world(test);
      const { answers, ended, inTool, press, waiting } = its;
      const [bravo, charlie] = [await waiting('Bravo'), await waiting('Charlie')];
      const text = `${ID_DEMAND} ${MARKER}`;
      expect((await press(bravo.ref, text)).json()).toMatchObject({ reason: 'still-waits' });
      expect(await inTool(bravo.ref)).toMatchObject({ state: 'draft', waits: ['first letter'] });

      const run = await ended(await press(bravo.ref, text, bravo.fingerprint));
      expect(run).toMatchObject({ state: 'done' });
      expect(run.outcome).toContain('The answer is noted');
      expect(await answers(bravo.ref)).toEqual([`wants_id: ${text}`]);
      expect(await inTool(bravo.ref)).toMatchObject({
        ...{ replies: ['wants_id'], waits: ['answer-wants_id'] },
      });
      expect(await inTool(charlie.ref)).toMatchObject({ state: 'draft', waits: ['first letter'] });
      expect(its.got()).toEqual([]);

      expect((await press(bravo.ref, ` ${text}\n`)).json()).toMatchObject({
        reason: 'same-answer',
      });
      expect((await inTool(bravo.ref)).replies).toEqual(['wants_id']);
      // The database has it beside the reply. Nothing else has it.
      expect(its.whereIs(MARKER).filter((name) => !name.startsWith('unlisted.db'))).toEqual([]);
    });

    it('[reply-text] keeps none of it for somebody who wants no texts', async (test) => {
      const its = await world(test);
      const { answers, ask, ended, personId, press, waiting } = its;
      const bravo = await waiting('Bravo');
      const chosen = await ask('PUT', `/api/people/${personId}/reply-texts`, {
        replyTexts: 'nothing',
      });
      expect(chosen.statusCode, chosen.body).toBe(200);
      await ended(await press(bravo.ref, `${ID_DEMAND} ${MARKER}`, bravo.fingerprint));
      expect(await answers(bravo.ref)).toEqual(['wants_id: switched-off']);
      expect(its.whereIs(MARKER)).toEqual([]);
    });

    it('[upstream-contract] gets a final notice for a repeated demand, which a second press never causes', async (test) => {
      const its = await world(test);
      const { ended, inTool, post, press, waiting } = its;
      const bravo = await waiting('Bravo');
      await ended(await press(bravo.ref, ID_DEMAND, bravo.fingerprint));
      // The person sends the answer that the tool wrote from their own mail.
      const { fingerprint, followUp } = await waiting('Bravo');
      expect(followUp).toBe('answer-wants_id');
      await ended(await post('sent', { ref: bravo.ref, followUp, fingerprint }));
      expect(await inTool(bravo.ref)).toMatchObject({ waits: [] });

      expect((await press(bravo.ref, ID_DEMAND)).json()).toMatchObject({ reason: 'same-answer' });
      expect(await inTool(bravo.ref)).toMatchObject({ replies: ['wants_id'], waits: [] });
      // The company really writes again.
      await ended(await press(bravo.ref, OTHER_DEMAND));
      expect(await inTool(bravo.ref)).toMatchObject({
        ...{ replies: ['wants_id', 'wants_id'], waits: ['final-notice'] },
      });
    });

    it('[failure-contract] gives it to the tool once when the app is killed right after that', async (test) => {
      const its = await world(test);
      const { answers, ended, inTool, killedAt, press, waiting } = its;
      const [bravo, charlie] = [await waiting('Bravo'), await waiting('Charlie')];
      await killedAt('after gateway.addReply', () => press(bravo.ref, MARKER, bravo.fingerprint));
      expect((await inTool(bravo.ref)).replies).toHaveLength(1);
      expect(its.whereIs(MARKER)).toEqual([]);

      // The next job notes what became of it. Its words are gone.
      await ended(await press(charlie.ref, ID_DEMAND, charlie.fingerprint));
      expect(await answers(bravo.ref)).toEqual(['unclear: not-fetched']);
      expect((await inTool(bravo.ref)).replies).toHaveLength(1);
      expect((await press(bravo.ref, MARKER)).json()).toMatchObject({ reason: 'same-answer' });
    });

    it('[action-cards] shows the form of a company, and tells the tool what became of it', async (test) => {
      const its = await world(test);
      const { answers, ask, ended, form, inTool, personId, press, request, waiting } = its;
      const newReplies = async () => {
        const look = await ended(await ask('POST', `/api/people/${personId}/replies/look`));
        expect(look).toMatchObject({ kind: 'read_replies', state: 'done' });
        return (await its.repositories.looks.find(personId))?.newReplies;
      };
      // The one that Alpha wrote before.
      expect(await newReplies()).toBe(1);
      const delta = await waiting('Delta');
      await ended(await press(delta.ref, USE_FORM, delta.fingerprint));
      const shown = await request(delta.ref);
      if (shown.form === undefined) throw new Error('No form');
      const { canDemandId, enter, fingerprint, page, text } = shown.form;
      expect(page).toBe('https://delta.example.org');
      expect(canDemandId).toBe(true);
      expect(enter).toContainEqual({ label: 'Email address', value: 'zoe@example.org' });
      expect(text).toBeTruthy();

      const old = { fingerprint: 'f'.repeat(64) };
      expect((await form(delta.ref, 'form-submitted', old)).json()).toMatchObject({
        reason: 'letters-changed',
      });
      const run = await ended(
        await form(delta.ref, 'form-problem', { fingerprint, problem: 'demands-id' }),
      );
      expect(run).toMatchObject({ state: 'done' });
      const once = await inTool(delta.ref);
      expect(once.waits).toEqual(['answer-wants_id']);
      // The person said it, so there is no reply of the company to look for.
      expect(once.replies).toEqual(['use_form']);
      const said = [`use_form: ${USE_FORM}`];
      expect(await answers(delta.ref)).toEqual(said);
      expect(await newReplies()).toBe(0);
      expect(await answers(delta.ref)).toEqual(said);
      const { timeline } = await request(delta.ref);
      const notes = timeline.flatMap((each) => (each.kind === 'note' ? [each.text] : []));
      expect(notes).toContain('Their form demands an identity document.');
      expect(notes.filter((text) => text.startsWith('Reply: '))).toEqual([]);
      // To say it again could make a final notice, so the app does not.
      const again = await form(delta.ref, 'form-problem', { fingerprint, problem: 'demands-id' });
      expect(again.json()).toMatchObject({ reason: 'letters-changed' });
      expect(await inTool(delta.ref)).toEqual(once);
    });

    it('[action-cards] tells a company only once that its form does not work', async (test) => {
      const its = await world(test);
      const { ended, form, inTool, post, press, request, waiting } = its;
      const { ref, fingerprint: letter } = await waiting('Delta');
      await ended(await press(ref, USE_FORM, letter));
      const first = (await request(ref)).form;
      expect(first?.toldThem).toEqual([]);
      const broken = { fingerprint: first?.fingerprint, problem: 'broken' };
      expect(await ended(await form(ref, 'form-problem', broken))).toMatchObject({ state: 'done' });
      // The person sends what the tool wrote about it from their own mail, and the company asks again.
      const { fingerprint, followUp } = await waiting('Delta');
      expect(followUp).toBe('answer-form_broken');
      await ended(await post('sent', { ref, followUp, fingerprint }));
      await ended(await press(ref, `${USE_FORM} Thank you.`));

      const second = (await request(ref)).form;
      expect(second?.toldThem).toEqual(['broken']);
      const about = { fingerprint: second?.fingerprint };
      const again = await form(ref, 'form-problem', { ...about, problem: 'broken' });
      expect(again.json()).toMatchObject({ reason: 'letters-changed' });
      const other = await ended(
        await form(ref, 'form-problem', { ...about, problem: 'asks-for-more' }),
      );
      expect(other).toMatchObject({ state: 'done' });
      expect(await inTool(ref)).toMatchObject({ waits: ['answer-form_details'] });
    });

    it('[action-cards] notes that the person submitted the form, once', async (test) => {
      const its = await world(test);
      const { ended, form, inTool, press, request, waiting } = its;
      const delta = await waiting('Delta');
      await ended(await press(delta.ref, USE_FORM, delta.fingerprint));
      const fingerprint = (await request(delta.ref)).form?.fingerprint ?? '';
      await ended(await form(delta.ref, 'form-submitted', { fingerprint }));
      expect((await inTool(delta.ref)).state).toBe('sent');
      const shown = await request(delta.ref);
      expect(shown.form).toBeUndefined();
      expect(shown.timeline.some(({ kind }) => kind === 'form')).toBe(true);
      expect((await form(delta.ref, 'form-submitted', { fingerprint })).statusCode).toBe(409);
    });
  },
);
