import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeNameLookup, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { jobAdaptersFor, openRepositories, RandomUuidGenerator, SystemClock } from './compose.js';
import { loadConfig, type Environment } from './config.js';
import { startServer } from './start-server.js';

/**
 * For the tests of the web app that ask the real server: everything behind it is real as well, with a
 * database of its own. Only the jobs never start by themselves.
 */
export interface ServerForPages {
  /** From the log, for the first admin. Empty when there is none. */
  readonly setupCode: string;
  /** One browser. Its tabs share the cookies. `at` is what stands in its address bar, without the path. */
  readonly browserAt: (at: string) => (url: string, init: RequestInit) => Promise<Response>;
  /** Sets the clock of the server forward. */
  readonly pass: (milliseconds: number) => void;
  /** Everything that was logged, as text. */
  readonly log: () => string;
  /** Ends it, and removes its data. */
  readonly stop: () => Promise<void>;
}

/** `settings` are as in the environment, such as those of a sign-in service on this machine. */
export async function serverForPages(
  baseUrl: string,
  settings: Environment = {},
): Promise<ServerForPages> {
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-pages-'));
  const logger = new RecordingLogger();
  const config = loadConfig({
    BASE_URL: baseUrl,
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: `sqlite:${join(folder, 'unlisted.db')}`,
    LISTEN_ADDRESS: '127.0.0.1',
    ...settings,
  });
  let setupCode = '';
  let passed = 0;
  const server = await startServer(
    { ...config, port: 0 },
    {
      ...jobAdaptersFor(config),
      clock: { now: () => new Date(new SystemClock().now().getTime() + passed) },
      timers: new FakeTimers(),
      logger,
      alwaysLogger: logger,
      ids: new RandomUuidGenerator(),
      names: new FakeNameLookup().set('localhost', ['127.0.0.1']),
      appVersion: '0.0.0-test',
      openDatabase: openRepositories,
      findJobLimits: () => Promise.resolve({ kind: 'full' }),
      checkUpstream: () => Promise.resolve(),
      showSetupCode: (code) => {
        setupCode = code.reveal();
      },
    },
  );
  return {
    setupCode,
    browserAt: (at) => browser(server.address, at),
    pass: (milliseconds) => {
      passed += milliseconds;
    },
    log: () => JSON.stringify(logger.entries),
    stop: async () => {
      await server.stop();
      await rm(folder, { recursive: true, force: true });
    },
  };
}

/** Does what a real browser adds to the requests of a page: the cookies, and where the page is. */
export function browser(server: string, at: string) {
  const cookies = new Map<string, string>();
  return async (
    url: string,
    { method = 'GET', headers, body, redirect = 'follow' }: RequestInit,
  ): Promise<Response> => {
    const sent = new Headers(headers);
    if (method !== 'GET') sent.set('origin', at);
    if (cookies.size > 0) sent.set('cookie', [...cookies.values()].join('; '));
    const response = await fetch(server + url, {
      method,
      headers: sent,
      body: body ?? null,
      redirect,
    });
    for (const line of response.headers.getSetCookie()) {
      const [pair = ''] = line.split(';');
      const name = pair.split('=', 1)[0] ?? '';
      if (/; *Max-Age=0(;|$)/i.test(line)) cookies.delete(name);
      else cookies.set(name, pair);
    }
    return response;
  };
}
