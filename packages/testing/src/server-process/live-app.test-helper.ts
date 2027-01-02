import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cpSync, mkdirSync, readFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { join } from 'node:path';
import {
  CONSENT_WORDINGS,
  RecordCheck,
  RequestReadModel,
  RunRecords,
  asAccountId,
  asPersonId,
  type LettersToCheck,
  type PersonId,
  type RunAnswer,
  type SavedPerson,
  type Sending,
  type SentLetters,
} from '@unlisted/core';
import { expect, vi, type TestContext } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { loadConfig } from '../../../../apps/server/src/config.js';
import { SystemClock } from '../../../../apps/server/src/compose.js';
import { origin } from '../../../../apps/server/src/test-support.js';
import { readCountingRecord } from '../../../upstream-adapter/src/gateway/record-copy.js';
import { Person, type Installation } from '../../../upstream-adapter/src/person.test-helper.js';
import { nobodyIsTold } from '../nobody-is-told.js';
import type { StartedProcess } from './sending-across-processes.test-helper.js';
import type { SendingProcess } from './sending-in-own-process.test-helper.js';
import { cleanUp, emptyFolder } from './server-process.test-helper.js';
import { wholeApp } from './whole-app.test-helper.js';

/**
 * The app as `main.ts` puts it together, over HTTP, with the real pinned removal tool and mail servers on
 * this machine. For the live tests. All data is synthetic, and nothing here has a network.
 */
export interface LiveParts {
  readonly upstream: Installation;
  /** Where its package is. */
  readonly upstreamFolder: string;
  /** Starts the process that is killed. Only the tests themselves may start one. */
  readonly start: (given: SendingProcess) => StartedProcess;
}

export const PASSWORD = 'synthetic-app-password';
const DETAILS = {
  name: 'Zoë Example',
  email: 'zoe@example.org',
  city: 'Leeds',
  country: 'United Kingdom',
  place: 'uk',
};
export const COMPANIES = ['Alpha', 'Bravo', 'Charlie', 'Delta'].map((name) => ({
  name: `${name} Synthetic`,
  email: `privacy@${name.toLowerCase()}.example.org`,
  // The tool takes its form to be there, once the company asks for that.
  ...(name === 'Delta' ? { website: 'https://delta.example.org' } : {}),
}));

async function make(
  { start, upstream, upstreamFolder }: LiveParts,
  { onTestFinished }: TestContext,
  which: 'all' | 'people-search' = 'all',
) {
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
    UPSTREAM_FOLDER: upstreamFolder,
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
  const homeOf = (whose: string): string => join(dataRoot, 'people', whose);
  const home = homeOf(id);
  cpSync(zoe.home, home, { recursive: true });
  const { folderDetails, openJobs, requests: repository, sendings } = repositories;
  const gateway = {
    readRecord: async (whose: PersonId = personId) => {
      const { record } = await readCountingRecord(homeOf(whose));
      if (record === undefined) throw new Error('There is no record');
      return record;
    },
  };
  const clock = new SystemClock();
  const readModel = new RequestReadModel({
    ...{ gateway, repository, sendings, jobs: repositories.jobRepository, clock, logger },
  });
  const check = new RecordCheck({
    ...{ gateway, repository, readModel, jobs: openJobs, folderDetails },
    ...{ runs: new RunRecords(), logger, clock, ids: { newId: randomUUID }, holds: nobodyIsTold },
  });
  const admin = {
    accountId: asAccountId('9f0c1b52-7d7e-4a55-9a0e-1c2d3e4f5a6b'),
    role: 'admin',
  } as const;
  const useWhatIsThere = async (whose = personId) => {
    const look = await check.look(admin, whose);
    if (!look.ok || look.problem === undefined) throw new Error(JSON.stringify(look));
    expect(await check.useWhatIsThere(admin, whose, look.fingerprint)).toEqual({ ok: true });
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
  const mailServers = [
    { host: 'localhost', port, use: 'sending' },
    { host: 'localhost', port: reading.port, use: 'reading' },
  ] as const;
  allowed.allow(...mailServers);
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
    expect([200, 202], pressed.body).toContain(pressed.statusCode);
    const notes = join(folder, 'notes');
    const given: SendingProcess = { settings, mailServers, notes, end: { how: 'SIGKILL', at } };
    const child = start(given);
    await once(child, 'exit');
    expect([child.signalCode, readFileSync(notes, 'utf8')]).toEqual([
      'SIGKILL',
      expect.stringContaining(`ends ${at}\n`),
    ]);
    const meanwhile = await of<LettersToCheck>('/letters')();
    const [job] = await repositories.jobRepository.listRunning();
    if (job === undefined) throw new Error('It did not run');
    expect(await repositories.jobRepository.failAbandoned(job, clock.now(), 'cut-off')).toBe(true);
    const left = await repositories.jobRepository.listNewest(personId, 10);
    if (left.some(({ state }) => state === 'queued')) {
      // Those fail by themselves, and nobody can say "use what is there" before.
      await app.startWorker();
      await idle();
      await useWhatIsThere();
      return meanwhile;
    }
    await useWhatIsThere();
    await app.startWorker();
    return meanwhile;
  };

  const post = (path: string, body?: object) =>
    ask('POST', `/api/people/${id}/letters/${path}`, body);
  return {
    ...app,
    zoe,
    /** Where the app keeps everything. */
    folder,
    /** The folder of the person, which the removal tool works with. */
    home,
    homeOf,
    /** An admin has looked at a folder that something else has changed, and says that it is right. */
    useWhatIsThere,
    personId,
    letters: of<LettersToCheck>('/letters'),
    sending: of<Sending>('/letters/sending'),
    sent: of<SentLetters>('/letters/sent'),
    post,
    cutAt: (letters: number) => {
      cutAt = letters;
    },
    killedAt,
    /** What the tool has written down. */
    readRecord: gateway.readRecord,
    /** What the mail server got, in the order in which it came. */
    got: () =>
      zoe.smtp.messages.map(({ envelopeTo, raw }) => ({
        to: envelopeTo[0],
        raw,
      })),
    idle,
  };
}
export type LiveApp = Awaited<ReturnType<typeof make>>;

/** Three first letters and an answer wait, and the mailbox has passed its test. */
export const liveApp = (...given: Parameters<typeof make>): Promise<LiveApp> => make(...given);
