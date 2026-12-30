import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { RecordingLogger } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { openDatabase, parseDatabaseUrl, type AppDatabase } from './open-database.js';
import { APP, ownWords, withTempFolder } from './test-support.js';

const open = (url: string): Promise<AppDatabase> =>
  openDatabase({ url, ...APP, logger: new RecordingLogger() });

describe('[configuration] DATABASE_URL', () => {
  it.each([
    ['sqlite:./data/unlisted.db', { dialect: 'sqlite', path: './data/unlisted.db' }],
    ['sqlite:/data/unlisted.db', { dialect: 'sqlite', path: '/data/unlisted.db' }],
    ['sqlite:///data/unlisted.db', { dialect: 'sqlite', path: '/data/unlisted.db' }],
    ['sqlite::memory:', { dialect: 'sqlite', path: ':memory:' }],
    [
      'postgres://db.example.org/unlisted',
      { dialect: 'postgres', connectionString: 'postgres://db.example.org/unlisted' },
    ],
    [
      'postgresql://db.example.org/unlisted',
      { dialect: 'postgres', connectionString: 'postgresql://db.example.org/unlisted' },
    ],
  ])('reads %s', (url, expected) => {
    expect(parseDatabaseUrl(url)).toEqual(expected);
  });

  it.each(['', 'sqlite:', 'sqlite://data/unlisted.db', 'mysql://user:synthetic-pass@db/x'])(
    'refuses %j without repeating it, because it may hold a password',
    (url) => {
      let thrown: unknown;
      try {
        parseDatabaseUrl(url);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toMatchObject(ownWords('START-15', 'DATABASE_URL must be'));
      expect(String(thrown)).not.toContain('synthetic-pass');
    },
  );

  it('opens the SQLite file the URL names', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await open(`sqlite:${path}`);
      expect(database.dialect).toBe('sqlite');
      expect((await stat(path)).isFile()).toBe(true);
      await database.close();
    });
  });

  it('records the app version it is given', async () => {
    const database = await open('sqlite::memory:');
    if (database.dialect !== 'sqlite') throw new Error('expected SQLite');
    const { db, schema, close } = database;
    const rows = db.select().from(schema.databaseVersion).all();
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((row) => row.appVersion))).toEqual(new Set([APP.appVersion]));
    await close();
  });

  it('fails when Postgres cannot be reached, without revealing the password', async () => {
    const error: unknown = await open('postgres://user:synthetic-pass@127.0.0.1:1/x').catch(
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(Error);
    // What a console prints, including the cause and every property.
    const printed = inspect(error, { depth: null, showHidden: true });
    expect(printed).toContain('ECONNREFUSED');
    expect(printed).not.toContain('synthetic-pass');
  });

  it('fails when the driver refuses the port, instead of waiting for ever', async () => {
    const outcome = open('postgres://user:synthetic-pass@127.0.0.1/x?port=99999').catch(
      (reason: unknown) => reason,
    );
    const waited = new Promise((resolve) => setTimeout(resolve, 2_000, 'still waiting'));
    expect(await Promise.race([outcome, waited])).toMatchObject({
      ...ownWords('START-15', 'DATABASE_URL has a port that is out of range'),
      origin: { code: 'ERR_SOCKET_BAD_PORT' },
    });
  });

  it.each([
    [
      'a part that is not written for an address',
      'made-up:made/up@db.example.org/x',
      'TypeError',
      'ERR_INVALID_URL',
    ],
    // Without a certificate the driver refuses this pair, in many words of its own.
    [
      'options that do not go together',
      'db.example.org/x?uselibpqcompat=true&sslmode=verify-ca',
      'Error',
      undefined,
    ],
    [
      'an option that the driver does not know',
      'db.example.org/x?sslnegotiation=made-up',
      'Error',
      undefined,
    ],
  ])('refuses %s in the app’s own words', async (_what, rest, error, code) => {
    const thrown: unknown = await open(`postgres://${rest}`).catch((reason: unknown) => reason);
    expect(thrown).toMatchObject(
      ownWords('START-15', 'DATABASE_URL begins as it should, but the rest cannot be used'),
    );
    expect(thrown).toHaveProperty('origin', code === undefined ? { error } : { error, code });
    if (code !== undefined) expect(String(thrown)).toContain(`(${code})`);
    expect(inspect(thrown, { depth: null, showHidden: true })).not.toMatch(/made|example|WARNING/);
  });

  it('refuses a certificate that is not there in the app’s own words', async () => {
    await withTempFolder(async (folder) => {
      const file = join(folder, 'made-up.crt');
      const thrown: unknown = await open(
        `postgres://made-up@db.example.org/x?sslrootcert=${file}`,
      ).catch((reason: unknown) => reason);
      expect(thrown).toMatchObject({
        problemCode: 'START-15',
        message: 'DATABASE_URL begins as it should, but the rest cannot be used (ENOENT)',
        origin: { error: 'Error', code: 'ENOENT' },
      });
      const printed = inspect(thrown, { depth: null, showHidden: true });
      expect(printed).not.toMatch(/made|example/);
      expect(printed).not.toContain(folder);
    });
  });

  // The driver takes any word that it does not know as a wish for TLS, also "false", and fails later.
  it.each(['require', 'prefer', 'false', 'TRUE', 'made-up'])(
    'refuses ssl=%s, and says what to write instead',
    async (word) => {
      const thrown: unknown = await open(
        `postgres://user:synthetic-pass@127.0.0.1:1/x?ssl=${word}`,
      ).catch((reason: unknown) => reason);
      expect(thrown).toMatchObject({
        problemCode: 'START-15',
        message:
          'DATABASE_URL has a value for ssl that cannot be used. Write sslmode=disable instead for a ' +
          'connection without TLS, or sslmode=verify-full for one with TLS',
      });
      expect(inspect(thrown, { depth: null, showHidden: true })).not.toMatch(/synthetic|made-up/);
    },
  );

  it.each([
    'ssl=true',
    'ssl=1',
    'ssl=0',
    'ssl=no-verify',
    'ssl=',
    'sslmode=disable',
    'sslmode=require',
    'sslmode=verify-full',
    // With sslmode, the driver does not look at ssl.
    'ssl=require&sslmode=disable',
    'ssl=require&sslmode=verify-full',
  ])('leaves an address with %s to the driver', async (options) => {
    const thrown: unknown = await open(`postgres://user@127.0.0.1:1/x?${options}`).catch(
      (reason: unknown) => reason,
    );
    expect(thrown).toHaveProperty('code', 'ECONNREFUSED');
  });
});
