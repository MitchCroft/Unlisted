import { cpSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  ROUTES,
  type LettersToCheck,
  type SentLine,
  type WaitingLetterAnswer,
} from '@unlisted/core';
import { describe, expect, it, type TestContext } from 'vitest';
// By path: the one place that says when the real removal tool may run.
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../../packages/upstream-adapter/src/live-upstream.test-helper.js';
import { startApp, surroundings, type StartedApp, type Surroundings } from './app.test-helper.js';
import type { Mailbox } from './mailbox.test-helper.js';
import type { Pages, Requests, Visitor } from './visitor.test-helper.js';

/**
 * From the first sign-in to the first answer of a company, over HTTP: the app as `main.ts` starts it, with a
 * pretend sign-in service, mail servers on this machine and the real pinned removal tool with its own list of
 * companies. What the pages say is compared with what the mail servers got. All data is synthetic, and nothing
 * here has a network.
 */
const upstreamFolder = liveUpstreamDirectory('The first journey', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

const BASE_URL = 'http://localhost:3000';
const ZOE = 'zoe@example.org';
const BOB = 'bob@example.org';
const PASSWORD = 'marker horse battery staple';
const DELETED =
  'We have deleted all your personal information from our database. Your request is complete.';
const ID_DEMAND = 'To go on we need a copy of a government-issued photo ID, such as your passport.';

async function world({ onTestFinished }: TestContext, addresses: readonly string[]) {
  const around = await surroundings(upstreamFolder ?? '', BASE_URL, addresses);
  onTestFinished(around.end);
  let app: StartedApp | undefined;
  onTestFinished(() => app?.stop());
  return {
    ...around,
    /** Starts it with its data in this folder, in place of the one before. */
    start: async (folder: string, more: Readonly<Record<string, string>> = {}) => {
      await app?.stop();
      app = undefined;
      app = await startApp({ ...around.settingsFor(folder), ...more });
      return app;
    },
  };
}

/** What the sign-in service says about whoever signs in next. */
function isAtService({ service }: Surroundings, name: string, email: string, group: string): void {
  service.person = { sub: `id-of-${name}`, email, email_verified: true, name, groups: [group] };
}

async function allow(admin: Visitor, { settings }: Mailbox): Promise<void> {
  for (const use of ['sending', 'reading'] as const) {
    const { host, port } = settings[use];
    await admin.ask(ROUTES.allowMailServer, { body: { host, port, use } });
  }
}

const sorted = (words: readonly (string | undefined)[]) => [...words].sort();
const asDelivered = ({ text, to }: WaitingLetterAnswer) => ({ to, text: text.trimEnd() });
const byRecipient = (letters: readonly { readonly to: string | undefined }[]) =>
  letters.toSorted((a, b) => (a.to ?? '').localeCompare(b.to ?? ''));

/** Sends, and compares what the page says with what the companies got. Gives the letters that went. */
async function sendSome(requests: Requests, mailbox: Mailbox, shown: LettersToCheck, many: number) {
  const before = mailbox.delivered().length;
  const ended = await requests.sendAll(shown);
  expect(ended).toMatchObject({ open: [], refused: [], notDelivered: [], mayHaveGone: 'none' });
  const went = shown.letters.filter(({ followUp, ref }) =>
    ended.went.some((each) => each.ref === ref && each.followUp === followUp),
  );
  expect([ended.went.length, went.length]).toEqual([many, many]);
  // Word for word what was on the page, and nothing else.
  expect(byRecipient(mailbox.delivered().slice(before))).toEqual(
    byRecipient(went.map(asDelivered)),
  );
  return went;
}

/** All of it is on the page with the sent letters, word for word, and nothing else is. */
function expectSent({ sent }: Pages, went: readonly WaitingLetterAnswer[]): void {
  const inWords = ({ followUp, ref, text, to }: SentLine | WaitingLetterAnswer) =>
    JSON.stringify([ref, followUp, to, text?.trimEnd()]);
  expect(sorted(sent.sent.map(inWords))).toEqual(sorted(went.map(inWords)));
  expect(sent).toMatchObject({ total: went.length, damaged: 0 });
}

/** Without its name, which is another one for each person. */
const asLine = ({ answeredAt, company, status }: Pages['requests'][number]): string =>
  JSON.stringify([company, status.kind === 'mapped' ? status.label : status, answeredAt]);

/** Everything in a folder, to look for somebody's name in it. */
const filesIn = (folder: string): string =>
  readdirSync(folder, { recursive: true, encoding: 'utf8' })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile())
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');

describe.skipIf(upstreamFolder === undefined)(
  '[phase-1] from the first sign-in to the first answer, with the real removal tool',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('somebody new comes through the sign-in service, and sees nothing of others', async (test) => {
      const its = await world(test, [ZOE, BOB]);
      const [mail, mailOfBob] = its.mailboxes;
      if (mail === undefined || mailOfBob === undefined) throw new Error('No mailbox');
      const data = join(its.folder, 'data');
      mkdirSync(data);
      const app = await its.start(data);

      // The first one of the group for admins is the admin, without a password.
      const ann = app.visitor();
      expect((await ann.ask(ROUTES.door, {})).service).toEqual({ name: 'Our home' });
      isAtService(its, 'Ann Example', 'ann@example.org', 'parents');
      expect(await ann.signInWithService()).toBe('/admin/start-check');
      expect(await ann.ask(ROUTES.whoIsSignedIn, {})).toMatchObject({ role: 'admin' });
      await allow(ann, mail);
      await allow(ann, mailOfBob);

      // Who is in no group gets no further than the door.
      const stranger = app.visitor();
      isAtService(its, 'Eve Example', 'eve@example.org', 'neighbours');
      expect(await stranger.signInWithService()).toBe('/?service=no-access');
      expect((await stranger.send(ROUTES.people, {})).status).toBe(401);

      const zoe = app.visitor();
      isAtService(its, 'Zoë Example', ZOE, 'family');
      expect(await zoe.signInWithService()).toBe('/');
      expect(await zoe.ask(ROUTES.whoIsSignedIn, {})).toMatchObject({
        ...{ displayName: 'Zoë Example', email: ZOE, role: 'user' },
      });
      expect(await zoe.ask(ROUTES.people, {})).toEqual({ people: [], unreadable: [] });

      const hers = await zoe.setUp('Zoë Example', mail);
      const first = await hers.letters();
      expect(first.whyNotSend).toBeUndefined();
      expect(first.letters.length).toBeGreaterThan(20);
      for (const { text } of first.letters) expect(text).toContain('Zoë Example');
      const untouched = (await hers.pages()).requests;
      // Nothing goes before she has said so.
      expect(mail.delivered()).toEqual([]);

      // Nor when one letter is another one than she was shown.
      const [one, two] = first.letters;
      if (one === undefined || two === undefined) throw new Error('No letters');
      const other = { ...one, fingerprint: two.fingerprint };
      const altered = { ...first, letters: [other, ...first.letters.slice(1)] };
      expect(await hers.approve(altered)).toMatchObject({
        ...{ status: 409, error: { reason: 'letters-changed' } },
      });
      expect(mail.delivered()).toEqual([]);

      const went = await sendSome(hers, mail, first, 2);
      // The same page once more, as in another tab.
      expect(await hers.approve(first)).toMatchObject({
        ...{ status: 409, error: { reason: 'letters-changed' } },
      });
      expect(mail.delivered()).toHaveLength(2);

      const [deleted, wantsId] = went;
      if (deleted === undefined || wantsId === undefined) throw new Error('No letter went');
      mail.answer(deleted, DELETED);
      mail.answer(wantsId, ID_DEMAND);
      await hers.look();
      const { toDo } = await zoe.ask(ROUTES.overview, hers);
      expect(toDo.find(({ ref }) => ref === wantsId.ref)).toMatchObject({ toDo: 'check-letter' });
      const cardOf = (ref: string) => zoe.ask(ROUTES.request, { params: { ...hers.params, ref } });
      const card = await cardOf(wantsId.ref);
      expect(card.status).toMatchObject({ bucket: 'needs_you', label: 'Answer drafted' });
      expect(card.timeline.map(({ kind }) => kind)).toEqual(
        expect.arrayContaining(['letter', 'reply']),
      );
      const { replies } = await zoe.ask(ROUTES.replies, hers);
      expect(sorted(replies.map(({ ref }) => ref))).toEqual(sorted([deleted.ref, wantsId.ref]));
      const texts = await Promise.all(
        replies.map(({ id }) => zoe.ask(ROUTES.reply, { params: { ...hers.params, replyId: id } })),
      );
      expect(sorted(texts.map(({ content }) => content?.text.trim()))).toEqual(
        sorted([DELETED, ID_DEMAND]),
      );
      // The app does not say it on its own.
      const settled = (await cardOf(deleted.ref)).status;
      expect(settled).toMatchObject({ bucket: 'they_say_resolved' });
      expect(JSON.stringify(settled)).toMatch(/They say/);

      // Her answer goes, and with it the one first letter that a day has more.
      const second = await hers.letters();
      const answers = second.letters.filter(({ kind }) => kind === 'answer');
      expect(answers.map(({ ref }) => ref)).toEqual([wantsId.ref]);
      const more = await sendSome(hers, mail, second, 2);
      expect(more.map(({ ref }) => ref)).toContain(wantsId.ref);
      const firstLetters = [...went, ...more].filter(({ followUp }) => followUp === undefined);
      expect(new Set(firstLetters.map(({ ref }) => ref)).size).toBe(3);

      // What she has before anybody else is there.
      const herPages = await hers.pages();
      expectSent(herPages, [...went, ...more]);
      expect(herPages.replies).toEqual(replies);

      // Somebody else, who writes to the same companies.
      const bob = app.visitor();
      isAtService(its, 'Bob Example', BOB, 'family');
      await bob.signInWithService();
      expect(await bob.ask(ROUTES.people, {})).toEqual({ people: [], unreadable: [] });
      const his = await bob.setUp('Bob Example', mailOfBob);
      const shown = await his.letters();
      expect(sorted(shown.letters.map(({ to }) => to))).toEqual(
        sorted(first.letters.map(({ to }) => to)),
      );
      expect(JSON.stringify(shown.letters)).not.toMatch(/Zoë|zoe@/);
      const wentForHim = await sendSome(his, mailOfBob, shown, 2);
      expect(wentForHim.map(({ to }) => to)).toContain(deleted.to);

      // He has what he sent and no reply. His other requests are as hers were before she sent anything.
      const hisPages = await his.pages();
      expectSent(hisPages, wentForHim);
      expect(hisPages.replies).toEqual([]);
      const hisWent = wentForHim.map(({ company }) => company);
      expect(sorted(hisPages.requests.map(asLine))).toEqual(
        sorted(
          untouched.map((each) =>
            hisWent.includes(each.company)
              ? JSON.stringify([each.company, 'Sent and waiting', undefined])
              : asLine(each),
          ),
        ),
      );
      expect(await hers.pages()).toEqual(herPages);

      // An answer to her lands in his mailbox. It is none of his requests, and changes nothing of hers.
      mailOfBob.answer(deleted, ID_DEMAND);
      await his.look();
      const after = await bob.ask(ROUTES.replies, his);
      expect(after.unclearMail).toEqual({ count: 1, subjects: expect.anything() as unknown });
      expect(await his.pages()).toEqual(hisPages);
      expect(await hers.pages()).toEqual(herPages);

      // Neither he nor the admin learns that there is anything of hers.
      for (const visitor of [bob, ann]) {
        for (const route of [
          ...[ROUTES.person, ROUTES.mailbox, ROUTES.overview, ROUTES.requests, ROUTES.letters],
          ...[ROUTES.sentLetters, ROUTES.sending, ROUTES.replies, ROUTES.runs],
        ]) {
          const { error, status } = await visitor.send(route, hers);
          expect([status, JSON.stringify(error)], route.url).toEqual([
            404,
            expect.not.stringContaining('Zoë') as string,
          ]);
        }
        // Nor can they send her letters, with all that her page had.
        expect((await visitor.requestsOf(hers.personId).approve(second)).status).toBe(404);
      }
      const people = join(data, 'people');
      expect(filesIn(join(people, his.personId))).not.toMatch(/Zoë|zoe@/);
      expect(filesIn(join(people, hers.personId))).not.toMatch(/Bob|bob@/);
      expect(app.log()).not.toMatch(/Zoë|Bob|example\.org|synthetic-app-password/);
    });

    it('the first admin comes with the code from the log, and goes on from a copy of the data', async (test) => {
      const its = await world(test, [ZOE]);
      const [mail] = its.mailboxes;
      if (mail === undefined) throw new Error('No mailbox');
      const data = join(its.folder, 'data');
      mkdirSync(data);
      const app = await its.start(data);

      const zoe = app.visitor();
      expect(await zoe.ask(ROUTES.door, {})).toMatchObject({ needsFirstAdmin: true });
      const account = { displayName: 'Zoë Example', email: ZOE, password: PASSWORD };
      const wrong = { code: 'not-the-code', ...account };
      expect((await zoe.send(ROUTES.makeFirstAdmin, { body: wrong })).error.reason).toBe(
        'wrong-code',
      );
      const right = { code: app.setupCode(), ...account };
      await zoe.ask(ROUTES.makeFirstAdmin, { body: right });
      // It works once.
      const again = { ...right, email: 'eve@example.org' };
      expect((await app.visitor().send(ROUTES.makeFirstAdmin, { body: again })).status).not.toBe(
        204,
      );
      const signIn = { email: ZOE, password: PASSWORD };
      expect(await zoe.ask(ROUTES.signIn, { body: signIn })).toMatchObject({ role: 'admin' });

      await allow(zoe, mail);
      const before = await zoe.setUp('Zoë Example', mail);
      const went = await sendSome(before, mail, await before.letters(), 2);
      const [deleted] = went;
      if (deleted === undefined) throw new Error('No letter went');
      mail.answer(deleted, DELETED);
      await before.look();
      const pages = await before.pages();
      expect(pages).toMatchObject({ replies: [{ ref: deleted.ref }], sent: { total: 2 } });

      // As in docs/install.md: stop it, copy the folder, and start with the copy and the same key.
      await app.stop();
      const copy = join(its.folder, 'copy');
      cpSync(data, copy, { recursive: true });
      renameSync(data, join(its.folder, 'the disk that is gone'));
      const back = await its.start(copy, { LETTERS_A_DAY: '4' });

      const zoeAgain = back.visitor();
      expect(await zoeAgain.ask(ROUTES.door, {})).toMatchObject({ needsFirstAdmin: false });
      await zoeAgain.ask(ROUTES.signIn, { body: signIn });
      const after = zoeAgain.requestsOf(before.personId);
      expect(await after.pages()).toEqual(pages);
      // The mailbox still opens with the password that was saved, and nothing comes in twice.
      await after.look();
      expect(await after.pages()).toEqual(pages);

      await sendSome(after, mail, await after.letters(), 2);
      const recipients = mail.delivered().map(({ to }) => to);
      expect([recipients.length, new Set(recipients).size]).toEqual([4, 4]);
    });
  },
);
