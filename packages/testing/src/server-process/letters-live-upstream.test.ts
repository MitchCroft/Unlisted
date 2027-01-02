import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  asJobId,
  type LettersToCheck,
  type RequestAnswer,
  type Sending,
  type SendingEnded,
} from '@unlisted/core';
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
import { liveApp, PASSWORD, type LiveApp as World } from './live-app.test-helper.js';
import { textOf } from './mail-text.test-helper.js';
import { cleanUp } from './server-process.test-helper.js';

/**
 * Somebody goes through all pages with letters, over HTTP, in the app as `main.ts` puts it together, with the
 * real pinned removal tool and a mail server on this machine. What the pages say is compared with what that
 * server got. All data is synthetic, and nothing here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('Letters over HTTP', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const WORKER = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));

let upstream: Installation;

/** Three first letters and an answer wait, and the mailbox has passed its test. */
const world = (test: TestContext, which?: 'people-search') =>
  liveApp(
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
    which,
  );

/** What the page sends for "Send". */
const approval = ({ consent, detailsVersion, letters, listVersion, mailbox }: LettersToCheck) => ({
  ...{ listVersion, basedOn: detailsVersion, consent, mailbox, setAside: [] },
  letters: letters.map(({ fingerprint, followUp, ref }) => ({ ref, followUp, fingerprint })),
});

/** As the page does it. What it has seen on the way comes back as well. */
async function untilItEnded({ sending }: World) {
  const steps: Exclude<Sending, SendingEnded | { readonly state: 'none' }>[] = [];
  for (;;) {
    const now = await sending();
    if (now.state === 'ended') return { ended: now, steps };
    if (now.state === 'none') throw new Error('There is no send');
    steps.push(now);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The tool writes what is due, and no first letter. */
async function lookForWhatIsDue({ idle, personId, repositories }: World): Promise<void> {
  const [before] = await repositories.jobRepository.listNewest(personId, 1);
  if (before?.requestedBy === undefined) throw new Error('No job');
  const { requestedBy } = before;
  await repositories.jobRepository.add({
    ...{ id: asJobId(randomUUID()), personId, kind: 'prepare', createdAt: new Date() },
    ...{ requestedBy, arguments: { atMostLetters: 0, atMostForms: 0 } },
  });
  expect((await idle())[0]).toMatchObject({ kind: 'prepare', state: 'done' });
}

const companies = (letters: readonly { readonly company: string }[]): readonly string[] =>
  letters.map(({ company }) => company).sort();
const recipients = (letters: readonly { readonly to: string | undefined }[]) =>
  letters.map(({ to }) => to).sort();

describe.skipIf(upstreamFolder === undefined)(
  '[review-approve] [sent-log] letters over HTTP with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('go once each, exactly as they were shown, and one that was set aside does not', async (test) => {
      const its = await world(test);
      const { got, idle, letters, logger, post, sent } = its;
      const before = await letters();
      expect(before.letters).toHaveLength(4);
      expect(before.whyNotSend).toBeUndefined();
      const aside = before.letters.at(-1);
      if (aside === undefined) throw new Error('No letter');

      const { fingerprint, ref } = aside;
      expect((await post('set-aside', { letters: [{ ref, fingerprint }] })).statusCode).toBe(200);
      expect((await idle())[0]).toMatchObject({ kind: 'act', state: 'done' });
      const shown = await letters();
      expect(shown.letters).toEqual(before.letters.slice(0, -1));
      // A page from before that.
      expect((await post('send', approval(before))).json()).toMatchObject({
        reason: 'letters-changed',
      });
      expect(got()).toEqual([]);

      // Two presses at once.
      const answers = await Promise.all([1, 2].map(() => post('send', approval(shown))));
      expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
      const { ended, steps } = await untilItEnded(its);
      expect(ended).toMatchObject({ mayHaveGone: 'none', open: [], toTell: [], stillWait: [] });
      expect(ended.stopped).toBeUndefined();
      expect(companies(ended.went)).toEqual(companies(shown.letters));
      const counts = steps.map(({ went }) => went.length);
      expect(counts).toEqual(counts.toSorted((a, b) => a - b));
      expect(counts.some((count) => count > 0 && count < 3)).toBe(true);
      expect(new Set(steps.map(({ of }) => of))).toEqual(new Set([3]));

      await idle();
      expect((await post('send', approval(shown))).statusCode).toBe(409);
      expect(recipients(got())).toEqual(recipients(shown.letters));
      const went = await sent();
      expect([went.total, went.damaged]).toEqual([4, 0]);
      // The first letter to one company went before the app was there.
      const [byTheApp, earlier] = [true, false].map((is) =>
        went.sent.filter(({ how }) => (how === 'mail') === is),
      );
      expect(earlier).toMatchObject([{ how: 'not-by-the-app', company: 'Alpha Synthetic' }]);
      expect(recipients(byTheApp ?? [])).toEqual(recipients(got()));
      for (const { subject, text, to, how } of byTheApp ?? []) {
        const [was, came] = [
          shown.letters.find((letter) => letter.to === to),
          got().find((letter) => letter.to === to),
        ];
        expect([how, subject, text]).toEqual(['mail', was?.subject, was?.text]);
        expect(textOf(came?.raw ?? '')).toBe(text?.trimEnd());
      }
      expect((await letters()).letters).toEqual([]);

      for (const word of ['Synthetic', 'Zoë', 'example.org', PASSWORD, 'delete']) {
        expect(logger.contains(word), word).toBe(false);
      }
      expect(its.answers.join('\n')).not.toContain(PASSWORD);
    });

    it('do not go to companies that are not chosen, and one press takes those out', async (test) => {
      const its = await world(test, 'people-search');
      const { got, idle, letters, post } = its;
      const shown = await letters();
      expect([shown.letters.length, shown.whyNotSend]).toEqual([4, undefined]);
      expect((await post('send', approval(shown))).statusCode).toBe(200);
      const { ended } = await untilItEnded(its);
      expect(ended).toMatchObject({
        went: [],
        mayHaveGone: 'none',
        stopped: { why: 'not-chosen' },
      });
      expect(companies(ended.stillWait)).toEqual(companies(shown.letters));
      await idle();
      expect((await letters()).whyNotSend).toBe('not-chosen');

      expect((await post('not-chosen')).statusCode).toBe(200);
      expect((await idle())[0]).toMatchObject({ kind: 'prepare', state: 'done' });
      const now = await letters();
      expect(now.whyNotSend).toBeUndefined();
      // The answer is to a company that has a letter already, so it stays.
      expect(now.letters.map(({ kind }) => kind)).toEqual(['answer']);
      expect((await post('send', approval(now))).statusCode).toBe(200);
      const second = await untilItEnded(its);
      expect(companies(second.ended.went)).toEqual(companies(now.letters));
      expect(recipients(got())).toEqual(recipients(now.letters));
    });

    it('are taken out right after somebody chooses fewer companies, and the first press sends the rest', async (test) => {
      const its = await world(test);
      const { ask, got, idle, letters, personId, post } = its;
      expect((await letters()).letters).toHaveLength(4);
      const fewer = { startingSet: 'people-search', workContacts: false };
      expect((await ask('PUT', `/api/people/${personId}/choices`, fewer)).statusCode).toBe(200);
      expect((await idle())[0]).toMatchObject({ kind: 'prepare', state: 'done' });
      const now = await letters();
      expect([now.letters.map(({ kind }) => kind), now.whyNotSend]).toEqual([
        ['answer'],
        undefined,
      ]);
      expect(got()).toEqual([]);
      expect((await post('send', approval(now))).statusCode).toBe(200);
      const { ended } = await untilItEnded(its);
      expect([companies(ended.went), ended.stopped]).toEqual([companies(now.letters), undefined]);
      expect(recipients(got())).toEqual(recipients(now.letters));
    });

    it('do not go in silence when the app was killed while it marked one or set one aside', async (test) => {
      const its = await world(test);
      const { got, idle, killedAt, letters, post } = its;
      const [first, second] = (await letters()).letters.filter(({ kind }) => kind !== 'answer');
      if (first === undefined || second === undefined) throw new Error('No letters');
      // As it is on the page now: other details in a letter make it another one.
      const named = async ({ ref }: typeof first) => {
        const letter = (await letters()).letters.find((each) => each.ref === ref);
        return { ref, fingerprint: letter?.fingerprint };
      };
      const mark = async () => post('sent', await named(first));
      const setAside = async () => post('set-aside', { letters: [await named(second)] });
      const old: LettersToCheck[] = [await letters()];

      const kill = async (at: string, press: () => ReturnType<typeof post>) => {
        const meanwhile = await killedAt(at, press);
        expect(meanwhile.whyNotSend).toBe('still-telling');
        old.push(meanwhile);
        // Nobody knows which details the removal tool has. One press brings them there.
        expect((await letters()).whyNotSend).toBe('folder-behind');
        expect((await post('not-chosen')).statusCode).toBe(200);
        await idle();
        expect((await letters()).whyNotSend).toBeUndefined();
      };
      await kill('before gateway.markSent', mark);
      old.push(await letters());
      await kill('before gateway.setAside', setAside);

      const now = await letters();
      const problems = new Map(now.letters.map(({ didNotWork, ref }) => [ref, didNotWork]));
      expect([problems.get(first.ref), problems.get(second.ref)]).toEqual([
        'mark-sent',
        'set-aside',
      ]);
      // Whoever looked before that has not seen it.
      for (const before of old) {
        const { letters: all, ...rest } = approval(before);
        const yes = all.map((letter) => ({ ...letter, mayArriveTwice: true }));
        for (const letters of [all, yes]) {
          expect((await post('send', { ...rest, letters })).json()).toMatchObject({
            reason: 'letters-changed',
          });
        }
      }
      expect((await post('send', approval(now))).json()).toMatchObject({
        reason: 'may-arrive-twice',
        details: { letters: [{ ref: first.ref }] },
      });
      expect(got()).toEqual([]);

      // The same again works this time, and the rest goes.
      expect((await mark()).statusCode).toBe(200);
      await idle();
      expect((await setAside()).statusCode).toBe(200);
      await idle();
      const rest = await letters();
      expect(rest.letters.map(({ didNotWork }) => didNotWork)).toEqual([undefined, undefined]);
      expect((await post('send', approval(rest))).statusCode).toBe(200);
      await untilItEnded(its);
      const others = now.letters.filter(({ ref }) => ref !== first.ref && ref !== second.ref);
      expect(others).toHaveLength(2);
      expect(recipients(got())).toEqual(recipients(others));
    });

    it('has no reminder among them that somebody left out, also after a crash, until they undo that', async (test) => {
      const its = await world(test);
      const { ask, got, home, idle, letters, personId, post, repositories, useWhatIsThere } = its;
      await post('send', approval(await letters()));
      await untilItEnded(its);
      await idle();
      expect(got()).toHaveLength(4);
      const stateFile = join(home, 'state.json');
      const tool = () =>
        JSON.parse(readFileSync(stateFile, 'utf8')) as {
          readonly requests: Record<string, { due_at?: number }>;
          readonly mail: readonly unknown[];
        };
      // Nobody has answered, and the time of all of them is over.
      const late = tool();
      for (const request of Object.values(late.requests)) request.due_at = 1;
      writeFileSync(stateFile, JSON.stringify(late));
      await useWhatIsThere();
      const lookForDue = () => lookForWhatIsDue(its);
      await lookForDue();
      const due = (await letters()).letters;
      expect(due.map(({ kind }) => kind)).toEqual(Array(due.length).fill('reminder'));
      expect(due.length).toBeGreaterThan(1);
      const [left, ...others] = due;
      if (left === undefined) throw new Error('No reminder');

      const asWritten = readFileSync(stateFile);
      const { fingerprint, followUp, ref } = left;
      const aside = { letters: [{ ref, followUp, fingerprint }] };
      expect((await post('set-aside', aside)).statusCode).toBe(200);
      expect((await idle())[0]).toMatchObject({ kind: 'act', state: 'done' });
      for (const _ of [1, 2]) {
        await lookForDue();
        expect(companies((await letters()).letters)).toEqual(companies(others));
        expect(tool().mail).toHaveLength(others.length);
      }

      // As when a job was stopped right after the tool wrote it again.
      writeFileSync(stateFile, asWritten);
      await useWhatIsThere();
      expect(tool().mail).toHaveLength(due.length);
      const now = await letters();
      // The copy has the same details as before.
      await repositories.folderDetails.noteVersion(personId, now.detailsVersion);
      expect(companies(now.letters)).toEqual(companies(others));
      expect((await post('send', approval(now))).statusCode).toBe(200);
      const { ended } = await untilItEnded(its);
      expect([companies(ended.went), ended.stopped]).toEqual([companies(others), undefined]);
      await idle();
      expect(recipients(got().slice(4))).toEqual(recipients(others));

      const page = `/api/people/${personId}/requests/${ref}`;
      const shown = (await ask('GET', page)).json<RequestAnswer>();
      expect(shown.reminderKeptBack).toBe('left-out');
      expect(shown.timeline.filter(({ kind }) => kind === 'reminder-left-out')).toHaveLength(1);
      expect((await ask('DELETE', `${page}/reminder-left-out`)).statusCode).toBe(204);
      await lookForDue();
      expect(companies((await letters()).letters)).toEqual([left.company]);
      expect(got()).toHaveLength(4 + others.length);
    });

    it('are asked about when the line is cut, and the rest goes once after that', async (test) => {
      const its = await world(test);
      const { got, idle, letters, post, sent } = its;
      const shown = await letters();
      its.cutAt(2);
      await post('send', approval(shown));
      const { ended } = await untilItEnded(its);
      await idle();
      expect(ended.stopped).toBeDefined();
      expect(ended.mayHaveGone).not.toBe('none');
      expect([ended.went.length, ended.open.length]).toEqual([1, 1]);
      expect(got()).toHaveLength(2);
      const [asked] = ended.open;
      const at = shown.letters.find((letter) => letter.ref === asked?.ref);
      expect(got().map(({ to }) => to)).toContain(at?.to);
      // Nothing goes before somebody has said what is true.
      expect((await letters()).whyNotSend).toBe('open-question');
      expect((await post('send', approval(await letters()))).json()).toMatchObject({
        reason: 'open-question',
      });
      const names = [{ ref: asked?.ref, followUp: asked?.followUp }];
      const answer = { sendId: ended.id, letters: names, said: 'went' };
      expect((await post('open', answer)).statusCode).toBe(200);
      await idle();
      const now = await letters();
      expect(now.whyNotSend).toBeUndefined();
      expect(now.letters).toHaveLength(2);

      expect((await post('send', approval(now))).statusCode).toBe(200);
      const second = await untilItEnded(its);
      expect(companies(second.ended.went)).toEqual(companies(now.letters));
      await idle();
      expect(recipients(got())).toEqual(recipients(shown.letters));
      const byTheApp = (await sent()).sent.filter(({ how }) => how === 'mail');
      expect(recipients(byTheApp)).toEqual(recipients(shown.letters));
    });

    it('say of one that only counts as sent that nobody knows, and offer no complaint before its reminder went', async (test) => {
      const its = await world(test);
      const { ask, got, home, idle, letters, personId, post, sent, useWhatIsThere } = its;
      its.cutAt(3);
      await post('send', approval(await letters()));
      const { ended } = await untilItEnded(its);
      await idle();
      const went = ended.went.find(({ followUp }) => followUp === undefined);
      const [asked] = ended.open;
      if (went === undefined || asked === undefined)
        throw new Error('Not cut after a first letter');
      for (const said of ['cannot-tell', 'count-as-sent']) {
        const names = [{ ref: asked.ref, followUp: asked.followUp }];
        const answer = { sendId: ended.id, letters: names, said };
        expect((await post('open', answer)).statusCode).toBe(200);
      }
      await idle();
      const mails = got().length;
      const marked = (await sent()).sent.filter(({ how }) => how === 'mail');
      expect(marked).toHaveLength(3);
      const counted = marked.filter(({ countedAsSent }) => countedAsSent);
      expect(counted.map(({ ref }) => ref)).toEqual([asked.ref]);
      const pageOf = async (ref: string) =>
        (await ask('GET', `/api/people/${personId}/requests/${ref}`)).json<RequestAnswer>();
      expect(await pageOf(asked.ref)).toMatchObject({
        status: { label: 'Counted as sent, and waiting' },
        next: { what: 'reminder' },
      });
      expect((await pageOf(went.ref)).status).toMatchObject({ label: 'Sent and waiting' });

      // Nobody has answered, and the time of both is over.
      const stateFile = join(home, 'state.json');
      const change = async (to: (request: Record<string, unknown>) => void) => {
        const record = JSON.parse(readFileSync(stateFile, 'utf8')) as {
          readonly requests: Record<string, Record<string, unknown>>;
        };
        for (const ref of [asked.ref, went.ref]) to(record.requests[ref] ?? {});
        writeFileSync(stateFile, JSON.stringify(record));
        await useWhatIsThere();
      };
      await change((request) => {
        request['due_at'] = 1;
      });
      const says = { note: expect.stringContaining('offers no complaint yet') as string };
      const silent = await pageOf(asked.ref);
      expect([silent.status, silent.toDo]).toEqual([expect.objectContaining(says), undefined]);
      expect((await pageOf(went.ref)).toDo).toBe('complain');

      // The tool reminds both, as it did before. This one goes for certain.
      await lookForWhatIsDue(its);
      const due = (await letters()).letters.filter(({ kind }) => kind === 'reminder');
      expect(due.map(({ ref }) => ref)).toEqual(expect.arrayContaining([asked.ref, went.ref]));
      expect((await pageOf(asked.ref)).toDo).toBe('check-letter');
      expect((await post('send', approval(await letters()))).statusCode).toBe(200);
      await untilItEnded(its);
      await idle();
      expect(got().length).toBeGreaterThan(mails);
      expect((await pageOf(asked.ref)).next).toMatchObject({ what: 'complain' });
      expect(await pageOf(asked.ref)).toMatchObject({ status: { label: 'Sent and waiting' } });
      expect((await sent()).sent.filter(({ countedAsSent }) => countedAsSent)).toHaveLength(1);
    });
  },
);
