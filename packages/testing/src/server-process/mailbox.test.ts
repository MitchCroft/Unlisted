import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import {
  CONSENT_WORDINGS,
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  asPersonId,
  type MailboxAnswer,
  type PersonAnswer,
  type PersonId,
  type SavedPerson,
} from '@unlisted/core';
import { describe, expect, it, vi } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { buildApp } from '../../../../apps/server/src/app.js';
import {
  RandomUuidGenerator,
  SystemClock,
  compose,
  composeWorker,
  jobAdaptersFor,
  openRepositories,
} from '../../../../apps/server/src/compose.js';
import { loadConfig } from '../../../../apps/server/src/config.js';
import { FakeBrowser, origin } from '../../../../apps/server/src/test-support.js';
import { NodeTimers } from '../../../jobs/src/index.js';
import {
  LIVE_TEST_LIMIT_MS,
  liveUpstreamDirectory,
} from '../../../upstream-adapter/src/live-upstream.test-helper.js';
import { sandboxOnThisMachine } from '../../../upstream-adapter/src/sandbox/sandbox-for-tests.test-helper.js';
import {
  installStandIn,
  StandInNotes,
} from '../../../upstream-adapter/src/stand-in-installation.test-helper.js';
import { FakePasswordHasher } from '../auth/index.js';
import { FakeAllowedMailServers } from '../fake-allowed-mail-servers.js';
import { FakeNameLookup } from '../fake-name-lookup.js';
import { FakeImapServer, FakeSmtpServer } from '../mail/index.js';
import { RecordingLogger } from '../recording-logger.js';
import { cleanUp, emptyFolder } from './server-process.test-helper.js';

/**
 * The app as `main.ts` puts it together, with its real queue, worker, launcher and programs. Two servers on
 * this machine stand for the mail provider, and an admin has allowed them here, as nobody can in the app yet.
 * Nothing leaves this machine, and all data is synthetic.
 */
const PASSWORD = 'marker-mailbox-password';
const LOGIN = { username: 'zoe@example.org', password: PASSWORD };
const DETAILS = {
  name: 'Zoe Example',
  email: 'zoe@example.org',
  city: 'Leeds',
  country: 'United Kingdom',
  place: 'uk',
};
const REPLY = {
  receivedAt: new Date('2026-12-30T10:00:00Z'),
  raw: 'From: privacy@broker.example.org\r\nTo: zoe@example.org\r\nSubject: Re: FDB-MADEUP-1\r\n\r\nWe look.\r\n',
};

async function world(upstreamFolder?: string) {
  const undo: (() => Promise<unknown>)[] = [];
  cleanUp.push(() => void Promise.allSettled(undo.reverse().map((step) => step())));
  const smtp = await FakeSmtpServer.start({ security: 'ssl', login: LOGIN });
  const imap = await FakeImapServer.start({ login: LOGIN, inbox: [REPLY] });
  undo.push(() => smtp.stop());
  undo.push(() => imap.stop());

  const folder = emptyFolder();
  const dataRoot = join(folder, 'data');
  mkdirSync(dataRoot);
  const certificates = join(folder, 'certificates.pem');
  writeFileSync(certificates, `${smtp.certificatePem}\n${imap.certificatePem}`);
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: dataRoot,
    DATABASE_URL: `sqlite:${join(folder, 'unlisted.db')}`,
    SECRET_KEY: Buffer.from('made-up-secret-of-32-characters!').toString('base64'),
    UPSTREAM_FOLDER: upstreamFolder ?? installStandIn(join(folder, 'upstream')),
    MAIL_CERTIFICATES: certificates,
    PATH: process.env['PATH'],
    LANG: 'C.UTF-8',
  });
  const [clock, timers, logger] = [new SystemClock(), new NodeTimers(), new RecordingLogger()];
  const url = config.databaseUrl;
  const repositories = await openRepositories({
    ...{ url, clock, timers, logger },
    appVersion: '0.0.0-test',
  });
  undo.push(() => repositories.close());
  const { createFolders, createGateway, createMailboxTester } = jobAdaptersFor(config);
  const folders = createFolders(repositories.knownPeople);
  const allowed = new FakeAllowedMailServers();
  const parts = { clock, timers, logger, ids: new RandomUuidGenerator(), folders };
  const container = compose(config, {
    ...parts,
    ...repositories,
    passwordHasher: new FakePasswordHasher(),
    allowedMailServers: allowed,
    names: new FakeNameLookup().set('localhost', ['127.0.0.1']),
  });
  const { access, mailServers, secretBox } = container;
  const worker = composeWorker({
    ...parts,
    ...{ createGateway, createMailboxTester, access, mailServers, secretBox, repositories },
  });
  await worker.setUp();
  const app = buildApp(container);
  await app.ready();
  worker.start();
  undo.push(async () => {
    await Promise.all([app.close(), worker.stop()]);
  });

  /** Everything that a browser has got. */
  const answers: string[] = [];
  const browser = new FakeBrowser(app);
  const ask = async <T = unknown>(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    address: string,
    body?: object,
  ): Promise<{ readonly status: number; readonly answer: T }> => {
    const response = await browser.ask(method, address, body);
    answers.push(JSON.stringify(response.headers) + response.body);
    const answer = (response.body === '' ? undefined : JSON.parse(response.body)) as T;
    return { status: response.statusCode, answer };
  };
  const code = (await container.firstAdmin.open(undefined))?.reveal() ?? '';
  const email = 'ann@example.org';
  const password = 'marker horse battery staple';
  await ask('GET', DOOR_ADDRESS);
  await ask('POST', FIRST_ADMIN_ADDRESS, { code, displayName: 'Ann Example', email, password });
  expect((await browser.signIn(email, password)).statusCode).toBe(200);

  const server = (use: 'sending' | 'reading', port: number) => {
    allowed.allow({ host: 'localhost', port, use });
    return { host: 'localhost', port, security: 'ssl' };
  };
  const settings = {
    username: LOGIN.username,
    sending: server('sending', smtp.port),
    reading: server('reading', imap.port),
  };
  const mailboxOf = (id: PersonId) => `/api/people/${id}/mailbox`;
  return {
    ...{ smtp, imap, folder, config, logger, answers, ask, server, settings, repositories },
    save: (id: PersonId, more: object = {}) =>
      ask<MailboxAnswer>('PUT', mailboxOf(id), { settings, password: PASSWORD, ...more }),
    /** Until the background job has ended. */
    result: (id: PersonId) =>
      vi.waitFor(
        async () => {
          const { test } = (await ask<MailboxAnswer>('GET', mailboxOf(id))).answer;
          expect(['passed', 'failed']).toContain(test.state);
          return test;
        },
        { timeout: 40_000, interval: 100 },
      ),
    /** As the wizard does it: the person with their details, and the yes. */
    addZoe: async (): Promise<PersonId> => {
      const body = { displayName: 'Zoe', details: DETAILS };
      const added = await ask<SavedPerson>('POST', '/api/people', body);
      expect(added).toMatchObject({ status: 200 });
      const { id, detailsVersion } = added.answer.person;
      const yes = {
        wordingId: CONSENT_WORDINGS.self.id,
        givenFor: 'self',
        basedOn: detailsVersion,
      };
      expect((await ask('POST', `/api/people/${id}/consent`, yes)).status).toBe(200);
      return asPersonId(id);
    },
    finish: (id: PersonId) =>
      ask<PersonAnswer>('POST', `/api/people/${id}/set-up`, { byHand: false }),
    lettersWritten: () =>
      vi.waitFor(
        () => {
          const wrote = logger.entries.find(({ fields }) => fields['letters'] !== undefined);
          expect(wrote).toBeDefined();
          return Number(wrote?.fields['letters']);
        },
        { timeout: 60_000, interval: 100 },
      ),
  };
}

/** Everything in a folder, as text, whatever it is. */
const filesIn = (folder: string): readonly { readonly name: string; readonly text: string }[] =>
  readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map(({ parentPath, name }) => ({
      name: join(parentPath, name),
      text: readFileSync(join(parentPath, name), 'latin1'),
    }));

const sandbox = await sandboxOnThisMachine();
const isSkipped = sandbox === undefined || sandbox.landlock === 0;

describe.skipIf(isSkipped)(
  '[onboarding] [mail-connection] connecting a mailbox and finishing the set-up over HTTP',
  { timeout: 120_000 },
  () => {
    it('works from the first page to the first letters, sends nothing and shows no password', async () => {
      const its = await world();
      const { ask, folder, imap, smtp, config } = its;
      const zoe = await its.addZoe();
      const inbox = imap.contents;

      expect((await its.save(zoe, { password: `${PASSWORD}-wrong` })).answer).toMatchObject({
        state: 'saved',
        test: { state: 'running' },
      });
      expect(await its.result(zoe)).toMatchObject({
        state: 'failed',
        about: 'sending',
        problem: 'wrong-password',
        problemCode: 'MAILBOX-02',
      });
      expect((await its.finish(zoe)).status).toBe(409);

      expect((await its.save(zoe)).status).toBe(200);
      expect(await its.result(zoe)).toMatchObject({ state: 'passed' });
      // It has signed in at both, sent nothing, and left every mail as it was.
      expect(smtp.messages).toEqual([]);
      expect(smtp.talk.filter((line) => /^data/i.test(line))).toEqual([]);
      expect(imap.talk.filter((line) => /^login/i.test(line))).toHaveLength(1);
      expect(imap.talk.filter((line) => /fetch|store|select/i.test(line))).toEqual([]);
      expect(imap.contents).toEqual(inbox);
      const home = join(config.dataRoot, 'people', zoe);
      // Only the details were handed over: no test starts upstream.
      expect(new StandInNotes(home).calls).toEqual(['fdb_setup']);

      const done = await its.finish(zoe);
      expect([done.status, done.answer.setUp]).toEqual([200, 'none']);
      expect(await its.lettersWritten()).toBe(2);
      expect(smtp.messages).toEqual([]);

      // With letters there, another test does not touch them either.
      const [notes, record] = [new StandInNotes(home), new StandInNotes(home).record];
      const { processes } = notes;
      await ask('POST', `/api/people/${zoe}/mailbox/test`);
      expect(await its.result(zoe)).toMatchObject({ state: 'passed' });
      expect([notes.processes, notes.record]).toEqual([processes, record]);
      expect(imap.contents).toEqual(inbox);

      expect(its.answers.length).toBeGreaterThan(10);
      expect(its.answers.join('\n')).not.toContain(PASSWORD);
      expect(its.logger.contains(PASSWORD)).toBe(false);
      const files = filesIn(folder);
      expect(files.some(({ name }) => name.includes('unlisted.db'))).toBe(true);
      expect(files.filter(({ text }) => text.includes(PASSWORD))).toEqual([]);
    });

    it('says of each side what is wrong with it', async () => {
      const its = await world();
      const zoe = await its.addZoe();
      const { settings } = its;

      // Its certificate is not among those that the app trusts.
      const other = await FakeImapServer.start({ login: LOGIN });
      const reading = its.server('reading', other.port);
      expect((await its.save(zoe, { settings: { ...settings, reading } })).status).toBe(200);
      expect(await its.result(zoe)).toMatchObject({
        about: 'reading',
        problem: 'bad-certificate',
      });
      expect(other.talk.filter((line) => line.includes(PASSWORD))).toEqual([]);
      await other.stop();

      await its.ask('POST', `/api/people/${zoe}/mailbox/test`);
      expect(await its.result(zoe)).toMatchObject({
        about: 'reading',
        problem: 'server-unreachable',
      });

      const mailboxes = ['INBOX', 'Not there'];
      expect((await its.save(zoe, { settings: { ...settings, mailboxes } })).status).toBe(200);
      expect(await its.result(zoe)).toMatchObject({
        about: 'reading',
        problem: 'mailbox-not-read',
        mailboxesNotFound: ['Not there'],
      });
      expect((await its.finish(zoe)).status).toBe(409);
    });
  },
);

const upstreamFolder = liveUpstreamDirectory('Connecting a mailbox over HTTP', {
  environment: process.env,
  networkInterfaces: networkInterfaces(),
  warn: console.warn,
});

describe.skipIf(isSkipped || upstreamFolder === undefined)(
  '[onboarding] finishing the set-up with the real upstream',
  { timeout: LIVE_TEST_LIMIT_MS },
  () => {
    it('writes letters that wait, and sends none', async () => {
      const its = await world(upstreamFolder);
      const zoe = await its.addZoe();
      await its.save(zoe);
      expect(await its.result(zoe)).toMatchObject({ state: 'passed' });
      expect((await its.finish(zoe)).status).toBe(200);
      expect(await its.lettersWritten()).toBeGreaterThan(0);
      expect(its.smtp.messages).toEqual([]);
    });
  },
);
