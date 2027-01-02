import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  DOOR_ADDRESS,
  FIRST_ADMIN_ADDRESS,
  PAGE_HEADER,
  SESSION_ADDRESS,
  type Secret,
} from '@unlisted/core';
import { openDatabase } from '@unlisted/db';
import { FakeClock, FakeTimers, RecordingLogger } from '@unlisted/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobAdaptersFor, openRepositories, RandomUuidGenerator } from '../compose.js';
import { loadConfig } from '../config.js';
import { startServer, type RunningServer, type ServerParts } from '../start-server.js';
import { origin } from '../test-support.js';

/** The whole server with a real database and real passwords. All data is synthetic. */
const DAY = 24 * 60 * 60_000;
const ANN = {
  displayName: 'Ann Example',
  email: 'ann@example.org',
  password: 'marker horse battery',
};

let folder: string;
let clock: FakeClock;
let logger: RecordingLogger;
let timers: FakeTimers;
let codes: string[];
let running: RunningServer[];

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'unlisted-first-run-'));
  clock = new FakeClock(new Date('2026-12-31T00:00:00Z'));
  codes = [];
  running = [];
});
afterEach(async () => {
  for (const server of running) await server.stop();
  await rm(folder, { recursive: true, force: true });
});

async function start(
  settings: Readonly<Record<string, string>> = {},
  changes: Partial<ServerParts> = {},
): Promise<RunningServer> {
  logger = new RecordingLogger();
  timers = new FakeTimers();
  const config = loadConfig({
    BASE_URL: origin,
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
    DATABASE_URL: `sqlite:${join(folder, 'unlisted.db')}`,
    LISTEN_ADDRESS: '127.0.0.1',
    ...settings,
  });
  const server = await startServer(
    { ...config, port: 0 },
    {
      clock,
      timers,
      logger,
      alwaysLogger: logger,
      ids: new RandomUuidGenerator(),
      ...jobAdaptersFor(config),
      appVersion: '0.0.0-test',
      openDatabase: openRepositories,
      findJobLimits: () => Promise.resolve({ kind: 'full' }),
      checkUpstream: () => Promise.resolve(),
      showSetupCode: (code: Secret) => {
        codes.push(code.reveal());
      },
      ...changes,
    },
  );
  running.push(server);
  return server;
}

async function stop(server: RunningServer): Promise<void> {
  running = running.filter((other) => other !== server);
  await server.stop();
}

const send = (server: RunningServer, address: string, body: object, headers = {}) =>
  fetch(server.address + address, {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
const makeAdmin = async (server: RunningServer, code: string, changes = {}): Promise<number> =>
  (await send(server, FIRST_ADMIN_ADDRESS, { ...ANN, code, ...changes })).status;
const signIn = (server: RunningServer, password = ANN.password) =>
  send(server, SESSION_ADDRESS, { email: ANN.email, password });
const door = async (server: RunningServer): Promise<unknown> =>
  (await fetch(server.address + DOOR_ADDRESS)).json();

/** Runs a question on the file of the database, while no server has it open. */
async function stored(table: 'account' | 'audit_event' | 'session'): Promise<readonly unknown[]> {
  const url = `sqlite:${join(folder, 'unlisted.db')}`;
  const options = { url, clock, timers, appVersion: '0.0.0-test', logger };
  const database = await openDatabase(options);
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  try {
    return database.db.all(`select * from ${table}`);
  } finally {
    await database.close();
  }
}

describe('[first-run] the first admin of a new server', { timeout: 30_000 }, () => {
  it('is made once with the code that the start shows, and signs in from then on', async () => {
    const server = await start();
    expect(codes).toEqual([expect.stringMatching(/^[\w-]{43}$/)]);
    const [code = ''] = codes;
    expect(await door(server)).toEqual({
      needsFirstAdmin: true,
      takesCode: true,
      takesPasswords: true,
      needsHttps: false,
    });
    expect(await makeAdmin(server, 'made-up')).toBe(403);
    // Two at the same moment, with another address each.
    const both = await Promise.all([
      makeAdmin(server, code),
      makeAdmin(server, code, { email: 'eve@example.org' }),
    ]);
    expect(both.sort()).toEqual([204, 409]);
    expect(await makeAdmin(server, code, { email: 'eva@example.org' })).toBe(409);
    expect(await door(server)).toEqual({
      needsFirstAdmin: false,
      takesCode: false,
      takesPasswords: true,
      needsHttps: false,
    });
    await stop(server);
    const accounts = await stored('account');
    expect(accounts).toHaveLength(1);
    expect(accounts).toMatchObject([{ role: 'admin' }]);

    const again = await start();
    expect(codes).toHaveLength(1);
    expect(await makeAdmin(again, code)).toBe(409);
    expect(JSON.stringify(logger.entries)).not.toContain(code);
  });

  it('has another code after a restart, until there is one', async () => {
    await stop(await start());
    const server = await start();
    const [before = '', after = ''] = codes;
    expect(after).not.toBe(before);
    expect(await makeAdmin(server, before)).toBe(403);
    expect(await makeAdmin(server, after)).toBe(204);
    expect((await signIn(server)).status).toBe(200);
  });

  it('is made with the code of the operator when there is one, which nothing shows', async () => {
    const code = 'marker-code-of-the-operator';
    const server = await start({ SETUP_TOKEN: code });
    expect(codes).toEqual([]);
    expect(logger.entries.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('enter the code from SETUP_TOKEN'),
    );
    expect(await makeAdmin(server, code)).toBe(204);
    expect(logger.contains('marker')).toBe(false);
    await stop(server);

    // It stays in the settings, and does nothing any more.
    const again = await start({ SETUP_TOKEN: code });
    expect(await makeAdmin(again, code, { email: 'eve@example.org' })).toBe(409);
    expect(JSON.stringify(logger.entries)).not.toContain('SETUP_TOKEN');
    const answer = await signIn(again);
    expect(answer.headers.get(PAGE_HEADER)).toBeTruthy();
  });

  it('leaves no password, code or token in the files of the app', async () => {
    const server = await start();
    const [code = ''] = codes;
    await makeAdmin(server, code);
    await signIn(server, 'marker wrong password');
    const answer = await signIn(server);
    const secrets = [code, 'marker'];
    for (const cookie of answer.headers.getSetCookie()) {
      secrets.push(/=([^;]+)/.exec(cookie)?.[1] ?? 'no value');
    }
    expect(secrets).toHaveLength(4);
    await stop(server);
    const files = await readdir(folder, { recursive: true, withFileTypes: true });
    const contents = await Promise.all(
      files
        .filter((file) => file.isFile())
        .map((file) => readFile(join(file.parentPath, file.name), 'latin1')),
    );
    // To see that this finds what is stored.
    expect(contents.join('\n')).toContain('ann@example.org');
    for (const secret of secrets) expect(contents.join('\n')).not.toContain(secret);
  });

  it('stops the start when nobody can tell whether there is one, before anybody can connect', async () => {
    let isClosed = false;
    const starting = start(
      {},
      {
        openDatabase: async (options) => {
          const database = await openRepositories(options);
          vi.spyOn(database.accountRepository, 'hasLocalAdmin').mockRejectedValue(
            new Error('marker'),
          );
          return {
            ...database,
            close: async () => {
              isClosed = true;
              await database.close();
            },
          };
        },
      },
    );
    await expect(starting).rejects.toThrow('marker');
    expect(isClosed).toBe(true);
    expect(logger.entries.map(({ message }) => message)).not.toContain('Unlisted server started');
    expect(codes).toEqual([]);
  });
});

describe('[session-cookie] a server that people reach without encryption', () => {
  const settings = { BASE_URL: 'http://unlisted.example.org', ALLOW_HTTP_SIGN_IN: 'true' };
  const warnings = () => logger.entries.filter(({ level }) => level === 'warn');

  it('says so at each start', async () => {
    for (let times = 0; times < 2; times += 1) {
      await stop(await start(settings));
      expect(warnings()).toEqual([
        {
          level: 'warn',
          message: expect.stringContaining('People sign in without encryption') as unknown,
          fields: { problemCode: 'START-26' },
        },
      ]);
    }
  });

  it.each([
    { ALLOW_HTTP_SIGN_IN: 'true' },
    { BASE_URL: 'https://unlisted.example.org', ALLOW_HTTP_SIGN_IN: 'true' },
  ])('and is quiet with %j', async (other) => {
    await start(other);
    expect(warnings()).toEqual([]);
  });
});

// The first one starts the server three times, which took GitHub up to 21 seconds.
describe('[sessions] what the server does by itself', { timeout: 60_000 }, () => {
  it('deletes sessions that are over at the start and once a day', async () => {
    const server = await start();
    await makeAdmin(server, codes[0] ?? '');
    await signIn(server);
    await stop(server);
    expect(await stored('session')).toHaveLength(1);
    clock.advanceMs(8 * DAY);

    const second = await start();
    await signIn(second);
    await stop(second);
    expect(await stored('session')).toHaveLength(1);

    const third = await start();
    clock.advanceMs(8 * DAY);
    await timers.advance(DAY);
    await stop(third);
    expect(await stored('session')).toEqual([]);
  });

  it('writes down the failed sign-ins of the last hour before it closes the database', async () => {
    const server = await start();
    await makeAdmin(server, codes[0] ?? '');
    for (let tries = 0; tries < 3; tries += 1) await signIn(server, 'marker wrong password');
    await stop(server);
    expect(logger.entries.filter(({ level }) => level === 'error')).toEqual([]);
    const entries = JSON.stringify(await stored('audit_event'));
    expect(entries).toContain('login-refused-to-account');
    expect(entries).toMatch(/times\W+3/);
    // Nothing is left that would go on without a database.
    expect(timers.count).toBe(0);
  });
});
