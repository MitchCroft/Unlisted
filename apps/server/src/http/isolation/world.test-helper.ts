import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NtfyChannel } from '@unlisted/notify-ntfy';
import { openDatabase, type DatabaseOptions, type SqliteAppDatabase } from '@unlisted/db';
import {
  FakeClock,
  FakeMailCheck,
  FakeNameLookup,
  FakePasswordHasher,
  FakeReplyTextReader,
  FakeTimers,
  FakeTokenGenerator,
  FakeUpstreamGateway,
  RecordingLogger,
} from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../app.js';
import {
  RandomUuidGenerator,
  compose,
  composeStartCheck,
  composeWorker,
  jobAdaptersFor,
  openRepositories,
  type Container,
  type OpenRepositories,
} from '../../compose.js';
import { loadConfig, type AppConfig } from '../../config.js';
import { AesGcmSecretBox } from '../../infrastructure/aes-gcm-secret-box.js';
import { FakeBrowser, origin } from '../../test-support.js';
import { CALLERS, HOUSEHOLDS, NOW, emailOf, type Caller } from './callers.test-helper.js';
import { PASSWORD, store } from './stored.test-helper.js';

/** For one route. One that changes something needs another server after each change. */
export const MATRIX_TIME_LIMIT_MS = 30_000;

/** The real server on a real database, for one or more requests of the access matrix. */
export interface World {
  /** Ready for requests. */
  readonly app: FastifyInstance;
  /** The same browser each time, signed in as this one. All of them are, before the first request. */
  browserOf(caller: Caller): FakeBrowser;
  /** Every row of the database and every file of the people, each with where it is. */
  contents(): Promise<readonly string[]>;
  close(): Promise<void>;
}

/** What a route that only a test adds can use. */
export interface ForRoutes {
  readonly container: Container;
  readonly repositories: OpenRepositories;
  /** For what the server does not open yet. */
  readonly database: SqliteAppDatabase;
}
export type AddRoutes = (app: FastifyInstance, parts: ForRoutes) => void;

/** Changes what the database holds before the first request comes. */
export type Before = (database: SqliteAppDatabase) => Promise<void>;

export interface Worlds {
  /** Another one each time, always with the same contents, or with what `before` changes in them. */
  readonly open: (before?: Before) => Promise<World>;
  /** When all of them are closed. */
  readonly remove: () => Promise<void>;
}

/** What every world begins with. */
interface Beginning {
  /** The database, with everybody in it and signed in. */
  readonly file: Buffer;
  readonly hasher: FakePasswordHasher;
  /** With what they got when they signed in. */
  readonly browserOf: (caller: Caller, app: FastifyInstance) => FakeBrowser;
}

/** Made once for each test file, because it takes much longer than a copy of it. */
let beginning: Promise<Beginning> | undefined;

async function begin(): Promise<Beginning> {
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-matrix-'));
  try {
    const hasher = new FakePasswordHasher();
    const first = await openSqlite(folder);
    await store(first, { hasher, secretBox: new AesGcmSecretBox(configFor(folder).masterKey) });
    await first.close();

    const { app, close } = await openServer(folder, hasher);
    const browsers = new Map<Caller, FakeBrowser>();
    for (const caller of CALLERS) {
      const browser = new FakeBrowser(app, origin, caller.from);
      browsers.set(caller, browser);
      if (caller.kind === 'nobody') continue;
      const { statusCode } = await browser.signIn(emailOf(caller.accountId), PASSWORD);
      if (statusCode !== 200) throw new Error(`Signing in failed for ${caller.name}`);
    }
    // This puts everything into the one file.
    await close();
    return {
      file: await readFile(join(folder, FILE)),
      hasher,
      browserOf: (caller, of) => {
        const known = browsers.get(caller);
        if (known === undefined) throw new Error(`${caller.name} is not there`);
        const browser = new FakeBrowser(of, origin, caller.from);
        for (const [name, kept] of known.cookies) browser.cookies.set(name, kept);
        browser.pageToken = known.pageToken;
        return browser;
      },
    };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** `addRoutes` adds more routes to the server, behind the same access check as those of the app. */
export async function makeWorlds(addRoutes: AddRoutes = () => undefined): Promise<Worlds> {
  const { file, hasher, browserOf } = await (beginning ??= begin());
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-matrix-'));
  let count = 0;
  return {
    open: async (before) => {
      const own = join(folder, `world-${String((count += 1))}`);
      for (const { things, marks } of HOUSEHOLDS) {
        const its = join(own, 'people', things.personId);
        await mkdir(its, { recursive: true, mode: 0o700 });
        await writeFile(join(its, 'state.json'), JSON.stringify({ note: marks.person[0] }));
      }
      await writeFile(join(own, FILE), file);
      const { app, database, close } = await openServer(own, hasher, addRoutes);
      await before?.(database);
      const browsers = new Map(CALLERS.map((caller) => [caller, browserOf(caller, app)]));
      return {
        app,
        browserOf: (caller) => {
          const browser = browsers.get(caller);
          if (browser === undefined) throw new Error(`${caller.name} is not there`);
          return browser;
        },
        contents: async () => [
          ...(await rowsOf(database)),
          ...(await filesIn(join(own, 'people'))),
        ],
        close,
      };
    },
    remove: () => rm(folder, { recursive: true, force: true }),
  };
}

const FILE = 'unlisted.db';

const configFor = (folder: string): AppConfig =>
  loadConfig({
    BASE_URL: origin,
    DATA_ROOT: folder,
    SECRET_KEY: Buffer.alloc(32, 1).toString('base64'),
  });

const optionsFor = (folder: string): DatabaseOptions => ({
  url: `sqlite:${join(folder, FILE)}`,
  clock: new FakeClock(NOW),
  timers: new FakeTimers(),
  appVersion: '0.0.0-test',
  logger: new RecordingLogger(),
});

async function openSqlite(folder: string): Promise<SqliteAppDatabase> {
  const database = await openDatabase(optionsFor(folder));
  if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
  return database;
}

interface Server {
  readonly app: FastifyInstance;
  readonly database: SqliteAppDatabase;
  readonly close: () => Promise<void>;
}

async function openServer(
  folder: string,
  passwordHasher: FakePasswordHasher,
  addRoutes: AddRoutes = () => undefined,
): Promise<Server> {
  const options = optionsFor(folder);
  const repositories = await openRepositories(options);
  // Put together as the server does it, with real sessions. Only the hashes of the passwords are fake.
  const config = configFor(folder);
  const folders = jobAdaptersFor(config).createFolders(repositories.knownPeople);
  // A mailbox that somebody saves is looked up, and no test asks a real name server.
  const names = new FakeNameLookup()
    .set('smtp.example.org', ['198.17.0.1'])
    .set('imap.example.org', ['198.17.0.2']);
  const container = compose(config, {
    ...options,
    ...repositories,
    folders,
    ids: new RandomUuidGenerator(),
    passwordHasher,
    names,
    notifyChannels: [withoutSending(names)],
  });
  // A connection of its own, so that it sees everything, whatever the app says.
  const database = await openSqlite(folder);
  const { onHold, outside, worker } = composeWorker({
    ...options,
    access: container.access,
    largeRecords: container.largeRecords,
    lettersSoFar: container.lettersSoFar,
    secretBox: container.secretBox,
    daily: config.daily,
    mailServers: container.mailServers,
    ids: new RandomUuidGenerator(),
    repositories,
    folders,
    // No job runs, and nobody has anything in their folder.
    createGateway: () => new FakeUpstreamGateway(),
    unclearMail: container.unclearMail,
    notifyChannels: container.notifyChannels,
    baseUrl: config.baseUrl,
    createReplyReader: () => new FakeReplyTextReader(),
    createMailboxTester: () => ({
      mailCheck: new FakeMailCheck(),
      reader: new FakeReplyTextReader(),
    }),
  });
  const startCheck = composeStartCheck(container, {
    ...{ folders, worker, repositories },
    findJobLimits: () => Promise.resolve({ kind: 'full' }),
    checkUpstream: () => Promise.resolve(),
  });
  const app = buildApp(container, { onHold, outside, startCheck });
  addRoutes(app, { container, repositories, database });
  await app.ready();
  return {
    app,
    database,
    close: async () => {
      await app.close();
      await database.close();
      await repositories.close();
    },
  };
}

/** The real channel, except that each message arrives without going anywhere. */
const withoutSending = (names: FakeNameLookup): NtfyChannel =>
  Object.assign(
    new NtfyChannel({
      ...{ names, timers: new FakeTimers(), tokens: new FakeTokenGenerator() },
      ...{ appServer: undefined, allowed: [] },
    }),
    { send: () => Promise.resolve() },
  );

async function rowsOf({ db, schema }: SqliteAppDatabase): Promise<readonly string[]> {
  const rows: string[] = [];
  for (const [name, table] of Object.entries(schema)) {
    // Each table can be asked like this, but the compiler sees that only for one at a time.
    const found: readonly unknown[] = await db.select().from(table as typeof schema.person);
    rows.push(...found.map((row) => `${name} ${JSON.stringify(row)}`).sort());
  }
  return rows;
}

async function filesIn(folder: string): Promise<readonly string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  const found = entries.map(async (entry) => {
    const path = join(entry.parentPath, entry.name);
    return `${path} ${entry.isFile() ? await readFile(path, 'utf8') : ''}`;
  });
  return (await Promise.all(found)).sort();
}
