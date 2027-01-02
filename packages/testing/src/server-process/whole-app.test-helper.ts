import { DOOR_ADDRESS, FIRST_ADMIN_ADDRESS } from '@unlisted/core';
import { expect } from 'vitest';
// By path, not by name: this package does not depend on the other ones, only these tests do.
import { buildApp } from '../../../../apps/server/src/app.js';
import {
  RandomUuidGenerator,
  SystemClock,
  compose,
  composeWorker,
  jobAdaptersFor,
  openRepositories,
  type OpenRepositories,
} from '../../../../apps/server/src/compose.js';
import type { AppConfig } from '../../../../apps/server/src/config.js';
import { FakeBrowser } from '../../../../apps/server/src/test-support.js';
import { NodeTimers } from '../../../jobs/src/index.js';
import { FakePasswordHasher } from '../auth/index.js';
import { FakeAllowedMailServers } from '../fake-allowed-mail-servers.js';
import { FakeNameLookup } from '../fake-name-lookup.js';
import { RecordingLogger } from '../recording-logger.js';
import { LooksOften } from './looks-often.test-helper.js';

export interface WholeApp {
  readonly allowed: FakeAllowedMailServers;
  readonly ask: FakeBrowser['ask'];
  /** Everything that the browser has got. */
  readonly answers: readonly string[];
  readonly logger: RecordingLogger;
  readonly repositories: OpenRepositories;
  /** From now on it does no jobs. The pages go on. */
  readonly stopWorker: () => Promise<unknown>;
  /** A new one does them, as after a restart. */
  readonly startWorker: () => Promise<void>;
}

/**
 * The app as `main.ts` puts it together, in this process, with its real queue and worker, and somebody who is
 * signed in as its first admin. The mail servers in `allowed` are the only ones on this machine that it uses, or
 * with `listInDatabase` those that the admin allows on the page. One thing differs: it looks for jobs more often.
 */
export async function wholeApp(
  config: AppConfig,
  undo: (step: () => Promise<unknown>) => unknown,
  { listInDatabase = false } = {},
): Promise<WholeApp> {
  const [clock, timers, logger] = [new SystemClock(), new NodeTimers(), new RecordingLogger()];
  const url = config.databaseUrl;
  const repositories = await openRepositories({
    ...{ url, clock, timers, logger },
    appVersion: '0.0.0-test',
  });
  undo(() => repositories.close());
  const { createFolders, ...forWorker } = jobAdaptersFor(config);
  const folders = createFolders(repositories.knownPeople);
  const allowed = new FakeAllowedMailServers();
  const parts = { clock, timers, logger, ids: new RandomUuidGenerator(), folders };
  const container = compose(config, {
    ...parts,
    ...repositories,
    passwordHasher: new FakePasswordHasher(),
    ...(listInDatabase ? {} : { allowedMailServers: allowed }),
    names: new FakeNameLookup().set('localhost', ['127.0.0.1']),
  });
  const { access, largeRecords, lettersSoFar, mailServers, secretBox, unclearMail } = container;
  const { notifyChannels } = container;
  const newWorker = () => {
    const looksOften = new LooksOften(timers);
    const { worker, ...others } = composeWorker({
      ...parts,
      timers: looksOften,
      ...forWorker,
      ...{ access, mailServers, secretBox, repositories, unclearMail },
      ...{ daily: config.daily, largeRecords, lettersSoFar },
      ...{ notifyChannels, baseUrl: config.baseUrl },
    });
    const stop = () => {
      looksOften.appStops();
      return worker.stop();
    };
    return { ...others, worker, stop };
  };
  const { worker, stop, outside: _outside, ...fromJobs } = newWorker();
  let stopWorker = stop;
  await worker.setUp();
  const app = buildApp(container, fromJobs);
  await app.ready();
  worker.start();
  undo(async () => {
    await Promise.all([app.close(), stopWorker()]);
  });

  const answers: string[] = [];
  const browser = new FakeBrowser(app);
  const ask: FakeBrowser['ask'] = async (...given) => {
    const response = await browser.ask(...given);
    answers.push(JSON.stringify(response.headers) + response.body);
    return response;
  };
  const code = (await container.firstAdmin.open(undefined))?.reveal() ?? '';
  const email = 'ann@example.org';
  const password = 'marker horse battery staple';
  await ask('GET', DOOR_ADDRESS);
  await ask('POST', FIRST_ADMIN_ADDRESS, { code, displayName: 'Ann Example', email, password });
  expect((await browser.signIn(email, password)).statusCode).toBe(200);
  return {
    ...{ allowed, answers, ask, logger, repositories },
    stopWorker: () => stopWorker(),
    startWorker: async () => {
      const next = newWorker();
      stopWorker = next.stop;
      await next.worker.setUp();
      next.worker.start();
    },
  };
}
