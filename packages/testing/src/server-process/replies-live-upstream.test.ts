import { fork } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RepliesAnswer, ReplyAnswer, RequestAnswer, RequestsAnswer } from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import {
  installUpstream,
  type Installation,
} from '../../../upstream-adapter/src/person.test-helper.js';
import { liveApp, PASSWORD, type LiveApp } from './live-app.test-helper.js';
import { cleanUp } from './server-process.test-helper.js';

/**
 * "Check now" over HTTP, in the app as `main.ts` puts it together, with the real pinned removal tool and mail
 * servers on this machine. All data is synthetic, and nothing here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('Replies over HTTP', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});
const WORKER = fileURLToPath(new URL('./sending-in-own-process.test-helper.ts', import.meta.url));
const DONE = 'We have deleted all personal information that we held about you.';
/** Is in the record from before the app was there, and no mail of it is in the mailbox. */
const EARLIER = 'Alpha Synthetic wants_id: not-fetched';
const RECEIPT = 'We have received your request and will reply within 30 days.';

let upstream: Installation;

/** The letters to four companies have gone, and the set-up is finished. */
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
  const { ask, idle, letters, personId, post, repositories, sending, zoe } = its;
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
  const hasEnded = async (): Promise<void> => {
    expect((await sending()).state).toBe('ended');
  };
  await vi.waitFor(hasEnded, { timeout: 60_000, interval: 100 });
  await idle();
  // Without the letters that a job would write now to companies of the real list.
  await repositories.people.noteSetUpFinished(personId);

  const url = `/api/people/${personId}`;
  const get = async <T>(path: string): Promise<T> => {
    const response = await ask('GET', `${url}${path}`);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<T>();
  };
  const press = () => ask('POST', `${url}/replies/look`);
  /** How often somebody signed in at the mailbox since the last time this was asked. */
  let before = 0;
  const signIns = () => {
    const all = zoe.imap.talk.filter((line) => /^(LOGIN|AUTHENTICATE)/i.test(line)).length;
    const since = all - before;
    before = all;
    return since;
  };
  signIns();
  return {
    ...its,
    url,
    press,
    signIns,
    /** "Check now", until the look is over. */
    look: async () => {
      const pressed = await press();
      expect(pressed.statusCode, pressed.body).toBe(202);
      await idle();
      return (await replies()).look;
    },
    replies,
    texts: async () =>
      Promise.all(
        (await replies()).replies.map(async ({ id }) => {
          const { company, content, kind, text } = await get<ReplyAnswer>(`/replies/${id}`);
          return `${company} ${kind}: ${content?.text.trim() ?? text}`;
        }),
      ),
    request: (ref: string) => get<RequestAnswer>(`/requests/${ref}`),
    refOf: async (company: string) => {
      const { requests } = await get<RequestsAnswer>('/requests');
      const found = requests.find((line) => line.company.startsWith(company));
      if (found === undefined) throw new Error(`No request to ${company}`);
      return found.ref;
    },
    messages: async () => {
      const [owner] = await repositories.events.accountsNear(personId);
      if (owner === undefined) throw new Error('No owner');
      const wanted = { onlyUnread: false, after: undefined, atMost: 50 };
      const page = await repositories.events.list(owner.accountId, [personId], wanted);
      return (page?.messages ?? [])
        .filter(({ kind }) => kind === 'reply_received' || kind === 'action_needed')
        .map(({ kind, payload }) => `${kind} ${JSON.stringify(payload)}`)
        .sort();
    },
  };
  function replies() {
    return get<RepliesAnswer>('/replies');
  }
}
type World = Awaited<ReturnType<typeof world>>;

const mail = (company: string, ref: string, body: string) => ({
  from: `Privacy team <privacy@${company}.example.org>`,
  subject: `Re: Privacy request [${ref}]`,
  body,
});

/** Every file of the app: the database, the log and the folders of people. */
const filesBelow = (folder: string): readonly string[] =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile());

const everywhere = (its: LiveApp & Pick<World, 'answers'>): string =>
  [
    ...filesBelow(its.folder).map((path) => readFileSync(path, 'latin1')),
    JSON.stringify(its.logger.entries),
  ].join('\n');

describe.skipIf(upstreamFolder === undefined)(
  '[replies] "Check now" over HTTP with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    beforeAll(() => {
      upstream = installUpstream(upstreamFolder ?? '');
    });
    afterAll(() => {
      upstream.remove();
    });

    it('shows each answer once, at the request that it belongs to, and changes nothing in the mailbox', async (test) => {
      const its = await world(test);
      const { look, messages, refOf, replies, request, signIns, texts, zoe } = its;
      const [bravo, charlie, delta] = [
        await refOf('Bravo'),
        await refOf('Charlie'),
        await refOf('Delta'),
      ];
      // A receipt and then the answer, in two folders.
      zoe.receive(mail('bravo', bravo, RECEIPT));
      zoe.receive(mail('bravo', bravo, DONE), '[Gmail]/Spam');
      zoe.receive(mail('charlie', charlie, 'Hello. What is this about? We sell shoes.'));
      // Somebody else names a request, and a company writes about something else.
      const marker = 'marker: your order of 12 December';
      zoe.receive({ ...mail('stranger', delta, DONE), from: 'x@stranger.example.com' });
      zoe.receive({ ...mail('delta', delta, 'marker: one pair of shoes'), subject: marker });
      const [contents, unread, sent] = [
        zoe.imap.contents,
        await zoe.unread(),
        zoe.delivered.length,
      ];
      signIns();

      expect(await look()).toMatchObject({ kind: 'read_replies', state: 'done' });
      // Once for the tool, and once for the texts.
      expect(signIns()).toBe(2);
      const expected = [
        EARLIER,
        `Bravo Synthetic done: ${DONE}`,
        `Bravo Synthetic received: ${RECEIPT}`,
        'Charlie Synthetic unclear: Hello. What is this about? We sell shoes.',
      ];
      expect((await texts()).sort()).toEqual(expected);
      expect(zoe.imap.contents).toEqual(contents);
      expect(await zoe.unread()).toBe(unread);
      expect(zoe.delivered).toHaveLength(sent);

      const answer = await request(bravo);
      expect(answer.timeline.filter(({ kind }) => kind === 'reply')).toHaveLength(2);
      expect((await request(delta)).timeline.filter(({ kind }) => kind === 'reply')).toEqual([]);
      const told = await messages();
      expect(told).toHaveLength(2);
      expect(told.join()).toContain(bravo);
      expect(told.join()).toContain(charlie);

      // Both others changed nothing, and only their number is kept. The tool names no subject of the mail from
      // somebody who is not the company.
      const { unclearMail } = await replies();
      expect(unclearMail).toEqual({ count: 2, subjects: [marker] });
      expect(everywhere(its)).not.toContain('marker');
      expect(everywhere(its)).not.toContain(PASSWORD);
      expect(its.answers.join('\n')).not.toContain(PASSWORD);

      // The same mailbox again tells nothing new, and nobody signs in for texts.
      signIns();
      expect(await look()).toMatchObject({ state: 'done' });
      expect(signIns()).toBe(1);
      expect((await texts()).sort()).toEqual(expected);
      expect(await messages()).toEqual(told);
      expect(its.logger.contains('deleted all personal')).toBe(false);
    });

    it('[reply-text] gets no text for somebody who wants none, or pastes them', async (test) => {
      const its = await world(test);
      const { ask, look, refOf, replies, signIns, texts, url, zoe } = its;
      const [bravo, charlie, delta] = [
        await refOf('Bravo'),
        await refOf('Charlie'),
        await refOf('Delta'),
      ];
      const choose = async (replyTexts: string, deletes?: number) => {
        const response = await ask('PUT', `${url}/reply-texts`, {
          replyTexts,
          ...(deletes === undefined ? {} : { deletes }),
        });
        expect(response.statusCode, response.body).toBe(200);
      };
      await choose('pasted');
      zoe.receive(mail('bravo', bravo, `marker ${DONE}`));
      await look();
      expect(signIns()).toBe(1);
      expect((await texts()).sort()).toEqual([EARLIER, 'Bravo Synthetic done: not-fetched']);

      await choose('nothing');
      zoe.receive(mail('charlie', charlie, `marker ${DONE}`));
      await look();
      expect(signIns()).toBe(1);
      expect(await texts()).toContain('Charlie Synthetic done: switched-off');
      expect(everywhere(its)).not.toContain('marker');
      // The app still knows who has answered.
      expect((await replies()).replies).toHaveLength(3);

      await choose('read-by-the-app');
      zoe.receive(mail('delta', delta, DONE));
      await look();
      expect(signIns()).toBe(2);
      expect(await texts()).toContain(`Delta Synthetic done: ${DONE}`);
      expect(everywhere(its)).not.toContain('marker');
    });

    it('[failure-contract] loses nothing when the app is killed after the tool has read a mail', async (test) => {
      const its = await world(test);
      const { killedAt, look, messages, press, readRecord, refOf, signIns, texts, zoe } = its;
      const [bravo, charlie] = [await refOf('Bravo'), await refOf('Charlie')];
      const messageId = '<answer-of-bravo@bravo.example.org>';
      zoe.receive({ ...mail('bravo', bravo, DONE), messageId });
      expect((await readRecord()).mailRead).not.toContain(messageId);
      const before = await killedAt('after gateway.readReplies', press);
      // The tool really had read it, so it gives it to nobody a second time.
      expect(signIns()).toBe(1);
      expect((await readRecord()).mailRead).toContain(messageId);
      // The look was cut off, so a reminder would wait.
      expect(before.remindersWait).toBe(true);
      zoe.receive(mail('charlie', charlie, RECEIPT));
      expect(await look()).toMatchObject({ state: 'done' });
      expect((await texts()).sort()).toEqual([
        EARLIER,
        // Nobody knows any more whether the tool had a doubt about this mail.
        'Bravo Synthetic done: not-fetched',
        `Charlie Synthetic received: ${RECEIPT}`,
      ]);
      const told = (await messages()).join();
      for (const ref of [bravo, charlie]) expect(told.split(ref)).toHaveLength(2);
      expect((await its.letters()).remindersWait).toBe(false);
    });

    it('[mail-connection] tries a password that is refused once, and says what to do', async (test) => {
      const its = await world(test);
      const { ask, look, press, refOf, replies, signIns, url, zoe } = its;
      zoe.receive(mail('bravo', await refOf('Bravo'), DONE));
      zoe.imap.changePassword('another-synthetic-password');
      const ended = await look();
      expect(ended).toMatchObject({ state: 'failed' });
      expect(ended?.outcome).toContain('did not accept the password');
      expect(signIns()).toBe(1);
      expect((await replies()).replies).toMatchObject([{ company: 'Alpha Synthetic' }]);
      expect((await its.letters()).remindersWait).toBe(true);
      // Nothing tries it again, whoever presses.
      expect((await press()).json()).toMatchObject({ reason: 'mailbox-not-ready' });
      expect(signIns()).toBe(0);
      expect((await ask('GET', url)).statusCode).toBe(200);
    });
  },
);
