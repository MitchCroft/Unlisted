import { appendFileSync } from 'node:fs';
import {
  AccessService,
  LargeRecords,
  MailServerCheck,
  UnclearMail,
  type MailServerInUse,
  type Timers,
} from '@unlisted/core';
import {
  composeWorker,
  jobAdaptersFor,
  openRepositories,
  RandomUuidGenerator,
  SystemClock,
  type JobAdapters,
  type Repositories,
} from '../../../../apps/server/src/compose.js';
import { loadConfig } from '../../../../apps/server/src/config.js';
import { AesGcmSecretBox } from '../../../../apps/server/src/infrastructure/aes-gcm-secret-box.js';
import { ConsoleLogger } from '../../../../apps/server/src/infrastructure/console-logger.js';
import type { ServerGateway } from '../../../../apps/server/src/worker/writing-gateway.js';
import { LettersSoFar } from '../../../../apps/server/src/worker/letters-so-far.js';
import { NodeTimers } from '../../../jobs/src/index.js';
import { FakeAllowedMailServers } from '../fake-allowed-mail-servers.js';
import { FakeNameLookup } from '../fake-name-lookup.js';
import { FakeRecordSizes } from '../fake-record-sizes.js';
import { stepsAround } from '../kill-steps.js';
import { LooksOften } from './looks-often.test-helper.js';
import { textsOnDisk, ToolOnDisk } from './tool-on-disk.test-helper.js';

/**
 * Test helper: the part of the server that does the jobs, in a process of its own, put together as the app
 * does it. Three things differ: mail servers on this machine are allowed, it looks for jobs more often, and it
 * can end at any step of sending, of setting letters aside and marking them, or of looking for replies.
 * Without `end` it goes on until it is told to stop.
 */
export interface SendingProcess {
  readonly settings: Readonly<Record<string, string>>;
  /** Where the made-up tool delivers to. Left out, it is the real one, in its sandbox. */
  readonly deliverTo?: string;
  /** Of the mail servers on this machine. */
  readonly mailServers?: readonly MailServerInUse[];
  /** Each step is noted here. The first one is the first look at an approval, or what a job does to a letter. */
  readonly notes: string;
  readonly end?: {
    /** Killed, or told to stop, as the app is when the computer is shut down. */
    readonly how: 'SIGKILL' | 'SIGTERM';
    /** Counted from 0, or the name of the step, the first time that it comes. */
    readonly at: number | string;
  };
}

const {
  settings,
  deliverTo,
  end,
  mailServers = [],
  notes,
} = JSON.parse(process.argv[2] ?? '') as SendingProcess;

let stop: () => Promise<void> = () => Promise.resolve();
let taken = 0;
let hasBegun = false;
let isEnding = false;

/**
 * What only reads. Each look before a letter is one step, at `sendings.findByJob`. The tests in
 * `packages/core/src/sending/send-approved.test.ts` end at each of these too, without a process.
 */
const READS = /\.(accountsNear|find(?!ByJob).*|list.*|load|readRecord|versionIn)$/;

const BEGINS = /^before (looks\.save|sendings\.findByJob|gateway\.(setAside|markSent|reportForm))$/;

async function step(name: string): Promise<void> {
  hasBegun ||= BEGINS.test(name);
  if (!hasBegun || READS.test(name)) return;
  const isIt = end !== undefined && !isEnding && (end.at === taken || end.at === name);
  if (isIt) {
    isEnding = true;
    appendFileSync(notes, `ends ${name}\n`);
    if (end.how === 'SIGKILL') {
      process.kill(process.pid, 'SIGKILL');
      await new Promise<never>(() => undefined);
    }
    void stop();
    return;
  }
  taken += 1;
  appendFileSync(notes, `${name}\n`);
}

/** A test with hundreds of processes has no time for the waits of the app. */
const fourTimesAsFast = (timers: Timers): Timers => ({
  now: () => timers.now() * 4,
  after: (milliseconds, callback) => timers.after(milliseconds / 4, callback),
});

const withSteps = (repositories: Repositories): Repositories => ({
  ...repositories,
  sendings: stepsAround('sendings', repositories.sendings, step),
  requests: stepsAround('requests', repositories.requests, step),
  folderDetails: stepsAround('folderDetails', repositories.folderDetails, step),
  credentialRepository: stepsAround('credentials', repositories.credentialRepository, step),
  events: stepsAround('events', repositories.events, step),
  replies: stepsAround('replies', repositories.replies, step),
  looks: stepsAround('looks', repositories.looks, step),
});

async function main(): Promise<void> {
  const clock = new SystemClock();
  const timers = deliverTo === undefined ? new NodeTimers() : fourTimesAsFast(new NodeTimers());
  const looksOften = new LooksOften(timers);
  const config = loadConfig(settings);
  const logger = new ConsoleLogger('info', clock, (line) => {
    process.stdout.write(`${line}\n`);
  });
  const database = await openRepositories({
    ...{ url: config.databaseUrl, clock, timers, logger, appVersion: '0.0.0-test' },
  });
  const adapters = jobAdaptersFor(config);
  const createGateway: JobAdapters['createGateway'] = (needs) =>
    stepsAround<ServerGateway>(
      'gateway',
      deliverTo === undefined
        ? adapters.createGateway(needs)
        : new ToolOnDisk({ ...needs, delivered: deliverTo, step }),
      step,
    );
  const { worker } = composeWorker({
    folders: adapters.createFolders(database.knownPeople),
    createGateway,
    createMailboxTester: adapters.createMailboxTester,
    createReplyReader:
      deliverTo === undefined ? adapters.createReplyReader : () => textsOnDisk(deliverTo, step),
    unclearMail: new UnclearMail(clock),
    // Nobody has a channel outside the app.
    notifyChannels: [],
    baseUrl: config.baseUrl,
    ...{ clock, timers: looksOften, logger },
    ids: new RandomUuidGenerator(),
    access: new AccessService(database.accessRepository),
    largeRecords: new LargeRecords({
      ...{ people: database.people, timers, logger },
      sizes: new FakeRecordSizes(),
    }),
    mailServers: new MailServerCheck({
      names: new FakeNameLookup().set('localhost', ['127.0.0.1']),
      allowed: new FakeAllowedMailServers().allow(...mailServers),
      timers,
      logger,
    }),
    secretBox: new AesGcmSecretBox(config.masterKey),
    lettersSoFar: new LettersSoFar(),
    daily: config.daily,
    repositories: withSteps(database),
  });
  // The same order as in the server.
  stop = async () => {
    looksOften.appStops();
    await worker.stop();
    await database.close();
    process.exit(0);
  };
  process.on('SIGTERM', () => {
    if (!isEnding) void stop();
  });
  await worker.setUp();
  worker.start();
}

// The test has gone without stopping it, so nobody else would.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));
main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
