import { copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDatabase, type DatabaseOptions, type SqliteAppDatabase } from '@unlisted/db';
import { FakeClock, FakePasswordHasher, FakeTimers, RecordingLogger } from '@unlisted/testing';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../app.js';
import {
  RandomUuidGenerator,
  compose,
  openRepositories,
  type Container,
  type OpenRepositories,
} from '../../compose.js';
import { loadConfig, type AppConfig } from '../../config.js';
import { AesGcmSecretBox } from '../../infrastructure/aes-gcm-secret-box.js';
import { FakeBrowser, origin } from '../../test-support.js';
import { ANN, BEN, emailOf, type Caller } from './callers.test-helper.js';
import { NOW, PASSWORD, store } from './stored.test-helper.js';

/** For one route. One that changes something needs another server after each change. */
export const MATRIX_TIME_LIMIT_MS = 30_000;

/** The real server on a real database, for one or more requests of the access matrix. */
export interface World {
  /** Ready for requests. */
  readonly app: FastifyInstance;
  /** The same browser each time, signed in as this one. */
  browserOf(caller: Caller): Promise<FakeBrowser>;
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

export interface Worlds {
  /** Another one each time, always with the same contents. */
  readonly open: () => Promise<World>;
  /** When all of them are closed. */
  readonly remove: () => Promise<void>;
}

/** `addRoutes` adds more routes to the server, behind the same access check as those of the app. */
export async function makeWorlds(addRoutes: AddRoutes = () => undefined): Promise<Worlds> {
  const folder = await mkdtemp(join(tmpdir(), 'unlisted-matrix-'));
  let count = 0;
  const hasher = new FakePasswordHasher();
  const first = await openSqlite(folder);
  await store(first, { hasher, secretBox: new AesGcmSecretBox(configFor(folder).masterKey) });
  // This puts everything into the one file.
  await first.close();
  return {
    open: async () => {
      const own = join(folder, `world-${String((count += 1))}`);
      for (const { things, marks } of [ANN, BEN]) {
        const its = join(own, 'people', things.personId);
        await mkdir(its, { recursive: true, mode: 0o700 });
        await writeFile(join(its, 'state.json'), JSON.stringify({ note: marks.person[0] }));
      }
      await copyFile(join(folder, FILE), join(own, FILE));
      return openWorld(own, hasher, addRoutes);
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

async function openWorld(
  folder: string,
  passwordHasher: FakePasswordHasher,
  addRoutes: AddRoutes,
): Promise<World> {
  const options = optionsFor(folder);
  const repositories = await openRepositories(options);
  // Put together as the server does it, with real sessions. Only the hashes of the passwords are fake.
  const container = compose(configFor(folder), {
    ...options,
    ...repositories,
    ids: new RandomUuidGenerator(),
    passwordHasher,
  });
  // A connection of its own, so that it sees everything, whatever the app says.
  const database = await openSqlite(folder);
  const app = buildApp(container);
  addRoutes(app, { container, repositories, database });
  await app.ready();
  const browsers = new Map<Caller, FakeBrowser>();
  return {
    app,
    browserOf: async (caller) => {
      const known = browsers.get(caller);
      if (known !== undefined) return known;
      const browser = new FakeBrowser(app, origin, caller.from);
      browsers.set(caller, browser);
      if (caller.kind === 'nobody') return browser;
      const { statusCode } = await browser.signIn(emailOf(caller.accountId), PASSWORD);
      if (statusCode !== 200) throw new Error(`Signing in failed for ${caller.name}`);
      return browser;
    },
    contents: async () => [...(await rowsOf(database)), ...(await filesIn(join(folder, 'people')))],
    close: async () => {
      await app.close();
      await database.close();
      await repositories.close();
    },
  };
}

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
