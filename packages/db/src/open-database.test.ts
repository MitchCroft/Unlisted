import dns from 'node:dns';
import { stat } from 'node:fs/promises';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { inspect } from 'node:util';
import { ProblemError } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, parseDatabaseUrl, type AppDatabase } from './open-database.js';
import { connectPostgres } from './postgres.js';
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

  it.each([
    [
      'a part that is not written for an address',
      'made-up@db.example.org:made-up/x',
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
      const file = join(folder, 'made@up');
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

  describe('is refused before anybody is asked', () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** The refusal, once it is certain that neither a name server nor a server was asked. */
    function refusalOf(url: string): unknown {
      const lookup = vi.spyOn(dns, 'lookup').mockReturnValue(undefined);
      const connect = vi.spyOn(Socket.prototype, 'connect').mockReturnThis();
      let refusal: unknown;
      try {
        // As short as this, a timer that the driver left behind would throw before the test file ends.
        const connection = connectPostgres(url, new RecordingLogger(), 1);
        connection.exclusively(() => Promise.resolve()).catch(() => undefined);
      } catch (error) {
        refusal = error;
      }
      expect(lookup).not.toHaveBeenCalled();
      expect(connect).not.toHaveBeenCalled();
      expect(inspect(refusal, { depth: null, showHidden: true })).not.toMatch(/made|piece|example/);
      return refusal;
    }

    // The driver ends the name of the server at the first of these characters.
    it.each([
      'postgres://made-up:made@piece/of-it@db.example.org/x',
      'postgres://made-up:made@piece?of-it@db.example.org/x',
      'postgres://made-up:made@piece#of-it@db.example.org/x',
      'postgresql://made-up:made@piece/of-it@db.example.org:5432/x?sslmode=verify-full',
      'postgres://made-up:made@piece?user=of#it@db.example.org/x',
      'postgres://made-up:made@piece?of=it@db.example.org/x',
      'postgres://made-up:made@piece?of-user=it@db.example.org/x',
      'postgres://made-up:made@piece?user=it&of@db.example.org/x',
      'postgres://made-up:made@/piece@db.example.org/x',
      // Here the user is taken for the server, and the digits for the port.
      'postgres://made-up:12/piece@db.example.org/x',
      'postgres://made-up:12?piece@db.example.org/x',
      'postgres://made-up:12#piece@db.example.org/x',
      'postgres://made-up/piece:made@db.example.org/x',
      // These the driver cannot read either. The reason says more than that.
      'postgres://made-up:made/piece@db.example.org/x',
      'postgres://made-up:made?piece@db.example.org/x',
    ])('with a part of the login where the name of the server ends: %s', (url) => {
      expect(refusalOf(url)).toEqual(
        new ProblemError(
          'START-15',
          'DATABASE_URL has an @ after the first /, ? or #, so a part of the password could be ' +
            'taken for the name of the server. In the user and the password, write %40 for @, %2F ' +
            'for /, %3F for ? and %23 for #',
        ),
      );
    });

    it.each(['99999', '65536', '0', '-1', 'made-up'])('with the port %s', (port) => {
      expect(refusalOf(`postgres://made-up@db.example.org/x?port=${port}`)).toEqual(
        new ProblemError(
          'START-15',
          'DATABASE_URL has a port that is out of range. It has to be a number from 1 to 65535',
        ),
      );
    });
  });

  it.each([
    ['an @ in the password', 'app:made@up@127.0.0.1:1/x'],
    ['more than one @ in the password', 'app:@made@@up@@127.0.0.1:1/x'],
    ['%40 anywhere', 'app%40home:made%40up@127.0.0.1:1/x%40y?application_name=me%40home#%40'],
    ['the other characters written for an address', 'app:%40a%2Fb%3Fc%23d@127.0.0.1:1/x'],
    ['no login', '127.0.0.1:1/x'],
    ['the login after the ?', '127.0.0.1:1/x?user=app@home&password=made@up/and?more'],
    ['an @ in other options', 'app@127.0.0.1:1/x?options=-c%20a.b=c@d&application_name=me@home'],
    // Without a server before it, no part of an address can be taken for one.
    ['an @ in the name of the database', '/x@y?host=127.0.0.1&port=1&user=app&password=made@up'],
    ['the highest port', 'app@127.0.0.1/x?port=65535'],
  ])('leaves an address with %s to the driver', async (_what, rest) => {
    const thrown: unknown = await open(`postgres://${rest}`).catch((reason: unknown) => reason);
    expect(thrown).toHaveProperty('code', 'ECONNREFUSED');
  });

  it('does not look at the port of a socket, which is only a part of the name of a file', async () => {
    const thrown: unknown = await open('postgres://made-up/x?host=/made@up&port=99999').catch(
      (reason: unknown) => reason,
    );
    expect(thrown).toHaveProperty('code', 'ENOENT');
  });
});
