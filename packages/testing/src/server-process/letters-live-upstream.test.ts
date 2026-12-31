import { randomUUID } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CONSENT_WORDINGS,
  RecordCheck,
  RequestReadModel,
  RunRecords,
  asAccountId,
  asPersonId,
  type LettersToCheck,
  type RunAnswer,
  type SavedPerson,
  type Sending,
  type SendingEnded,
  type SentLetters,
} from '@unlisted/core';
import { afterAll, beforeAll, describe, expect, it, vi, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { loadConfig } from '../../../../apps/server/src/config.js';
import { SystemClock } from '../../../../apps/server/src/compose.js';
import { origin } from '../../../../apps/server/src/test-support.js';
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import { readCountingRecord } from '../../../upstream-adapter/src/gateway/record-copy.js';
import {
  installUpstream,
  Person,
  type Installation,
} from '../../../upstream-adapter/src/person.test-helper.js';
import { nobodyIsTold } from '../nobody-is-told.js';
import { textOf } from './mail-text.test-helper.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';
import { cleanUp, emptyFolder } from './server-process.test-helper.js';
import { wholeApp } from './whole-app.test-helper.js';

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
const PASSWORD = 'synthetic-app-password';
const DETAILS = {
  name: 'Zoë Example',
  email: 'zoe@example.org',
  city: 'Leeds',
  country: 'United Kingdom',
  place: 'uk',
};
const COMPANIES = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name) => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.org`,
}));

let upstream: Installation;

/** Three first letters and an answer wait, and the mailbox has passed its test. */
async function world({ onTestFinished }: TestContext, which: 'all' | 'people-search' = 'all') {
  const zoe = await Person.create(upstream, onTestFinished, {
    brokers: COMPANIES,
    profile: { city: DETAILS.city, place: DETAILS.place },
  });
  const [answered] = await zoe.writeLetters();
  if (answered === undefined) throw new Error('No letters');
  await zoe.receiveIdDemand(answered);

  /** The line to the mail server is cut once it has so many letters, before it can say so. */
  let cutAt = Infinity;
  const relay = createServer((client) => {
    const server = connect(zoe.smtp.port, zoe.smtp.host);
    client.pipe(server);
    server.on('data', (data) => {
      if (zoe.delivered.length < cutAt) client.write(data);
      else {
        cutAt = Infinity;
        client.destroy();
      }
    });
    for (const [one, other] of [
      [client, server],
      [server, client],
    ] as const) {
      one.on('error', () => other.destroy());
      one.on('close', () => other.destroy());
    }
  });
  await new Promise<void>((resolve) => relay.listen(0, '127.0.0.1', resolve));
  cleanUp.push(() => relay.close());

  const undo: (() => Promise<unknown>)[] = [];
  onTestFinished(async () => {
    for (const step of undo.reverse()) await step();
  });
  const folder = emptyFolder();
  const dataRoot = join(folder, 'data');
  mkdirSync(dataRoot);
  const settings = {
    BASE_URL: origin,
    DATA_ROOT: dataRoot,
    DATABASE_URL: `sqlite:${join(folder, 'unlisted.db')}`,
    SECRET_KEY: Buffer.from('made-up-secret-of-32-characters!').toString('base64'),
    UPSTREAM_FOLDER: upstreamFolder ?? '',
    MAIL_CERTIFICATES: zoe.certificates,
    PATH: process.env['PATH'] ?? '',
    LANG: 'C.UTF-8',
  };
  const config = loadConfig(settings);
  const app = await wholeApp(config, (step) => undo.push(step));
  const { allowed, ask, logger, repositories } = app;

  const added = await ask('POST', '/api/people', { displayName: 'Zoë', details: DETAILS });
  expect(added.statusCode, added.body).toBe(200);
  const { id, detailsVersion: basedOn } = added.json<SavedPerson>().person;
  const yes = { wordingId: CONSENT_WORDINGS.self.id, givenFor: 'self', basedOn };
  expect((await ask('POST', `/api/people/${id}/consent`, yes)).statusCode).toBe(200);

  const of =
    <T>(path: string) =>
    async (): Promise<T> => {
      const response = await ask('GET', `/api/people/${id}${path}`);
      expect(response.statusCode, response.body).toBe(200);
      return response.json<T>();
    };
  const runs = of<{ readonly runs: readonly RunAnswer[] }>('/runs');
  /** Until no job waits or runs. */
  const idle = () =>
    vi.waitFor(
      async () => {
        const all = (await runs()).runs;
        expect(all.filter(({ state }) => state === 'queued' || state === 'running')).toEqual([]);
        return all;
      },
      { timeout: 60_000, interval: 50 },
    );

  // Companies that are made up are not in the list of the tool, so their letters come from outside the app.
  // An admin says that this is right.
  await idle();
  const personId = asPersonId(id);
  const home = join(dataRoot, 'people', id);
  cpSync(zoe.home, home, { recursive: true });
  const { folderDetails, openJobs, requests: repository, sendings } = repositories;
  const gateway = {
    readRecord: async () => {
      const { record } = await readCountingRecord(home);
      if (record === undefined) throw new Error('There is no record');
      return record;
    },
  };
  const clock = new SystemClock();
  const readModel = new RequestReadModel({ gateway, repository, sendings, clock, logger });
  const check = new RecordCheck({
    ...{ gateway, repository, readModel, jobs: openJobs, folderDetails },
    ...{ runs: new RunRecords(), logger, clock, ids: { newId: randomUUID }, holds: nobodyIsTold },
  });
  const admin = {
    accountId: asAccountId('9f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b'),
    role: 'admin',
  } as const;
  const useWhatIsThere = async () => {
    const look = await check.look(admin, personId);
    if (!look.ok || look.problem === undefined) throw new Error(JSON.stringify(look));
    expect(await check.useWhatIsThere(admin, personId, look.fingerprint)).toEqual({ ok: true });
  };
  await useWhatIsThere();
  await folderDetails.noteVersion(personId, basedOn);

  if (which === 'all') {
    const choose = (more = {}) =>
      ask('PUT', `/api/people/${id}/choices`, { startingSet: 'all', workContacts: true, ...more });
    const { details } = (await choose()).json<{ readonly details: object }>();
    expect((await choose({ moreCompanies: details })).statusCode).toBe(200);
  }

  const { port } = relay.address() as AddressInfo;
  const { reading, sending } = zoe.mailbox.settings;
  allowed.allow(
    { host: 'localhost', port, use: 'sending' },
    { host: 'localhost', port: reading.port, use: 'reading' },
  );
  const mailSettings = { username: DETAILS.email, sending: { ...sending, port }, reading };
  const mailbox = `/api/people/${id}/mailbox`;
  expect(
    (await ask('PUT', mailbox, { settings: mailSettings, password: PASSWORD })).statusCode,
  ).toBe(200);
  const passed = { timeout: 40_000, interval: 100 };
  await vi.waitFor(async () => {
    expect((await ask('GET', mailbox)).json()).toMatchObject({ test: { state: 'passed' } });
  }, passed);

  /**
   * The app is killed at this step of what was pressed, and is back. It has noticed that the job was cut off,
   * which takes two minutes, and an admin has looked at the folder and said "use what is there".
   */
  const killedAt = async (at: string, press: () => ReturnType<typeof ask>) => {
    await app.stopWorker();
    const pressed = await press();
    expect(pressed.statusCode, pressed.body).toBe(200);
    const notes = join(folder, 'notes');
    const given: SendingProcess = { settings, notes, end: { how: 'SIGKILL', at } };
    const child = fork(WORKER, [JSON.stringify(given)], {
      execArgv: ['--import', 'tsx'],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { PATH: process.env['PATH'] },
    });
    cleanUp.push(() => child.kill('SIGKILL'));
    await once(child, 'exit');
    expect([child.signalCode, readFileSync(notes, 'utf8')]).toEqual([
      'SIGKILL',
      expect.stringContaining(`ends ${at}\n`),
    ]);
    const meanwhile = await of<LettersToCheck>('/letters')();
    const [job] = await repositories.jobRepository.listRunning();
    if (job === undefined) throw new Error('It did not run');
    expect(await repositories.jobRepository.failAbandoned(job, clock.now(), 'cut-off')).toBe(true);
    await useWhatIsThere();
    await app.startWorker();
    return meanwhile;
  };

  const post = (path: string, body?: object) =>
    ask('POST', `/api/people/${id}/letters/${path}`, body);
  return {
    ...app,
    zoe,
    personId,
    letters: of<LettersToCheck>('/letters'),
    sending: of<Sending>('/letters/sending'),
    sent: of<SentLetters>('/letters/sent'),
    post,
    cutAt: (letters: number) => {
      cutAt = letters;
    },
    killedAt,
    /** What the mail server got, in the order in which it came. */
    got: () =>
      zoe.smtp.messages.map(({ envelopeTo, raw }) => ({
        to: envelopeTo[0],
        raw,
      })),
    idle,
  };
}
type World = Awaited<ReturnType<typeof world>>;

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
  },
);
