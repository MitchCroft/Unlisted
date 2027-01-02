import {
  chmod,
  chown,
  cp,
  mkdir,
  readFile,
  readdir,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { RecordingLogger } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { openDatabase, openExistingDatabase } from './open-database.js';
import { openExistingPostgres, preparePostgres } from './postgres.js';
import { openExistingSqlite, openSqlite } from './sqlite.js';
import {
  APP,
  addMigration,
  connectPglite,
  keepFirstMigrations,
  ownWords,
  readJournal,
  sharedPostgres,
  wholeDatabase,
  withTempFolder,
} from './test-support.js';

const me = process.geteuid?.();
const logger = new RecordingLogger();
const openIt = (path: string, userId = me) =>
  openExistingDatabase({ url: `sqlite:${path}`, logger, userId });

/** Every file in a folder, with its owner and its rights. */
async function everythingIn(folder: string): Promise<readonly unknown[]> {
  const files = (await readdir(folder, { withFileTypes: true })).filter((each) => each.isFile());
  return Promise.all(
    files.map(async ({ name }) => {
      const { uid, gid, mode } = await stat(join(folder, name));
      return {
        name,
        uid,
        gid,
        mode,
        text: (await readFile(join(folder, name))).toString('latin1'),
      };
    }),
  );
}

describe('[way-back] an SQLite database that is there', () => {
  it('is opened beside the app, which goes on with it', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const app = await openDatabase({ url: `sqlite:${path}`, ...APP, logger });
      const filesOfApp = (await readdir(folder)).sort();
      const other = await openIt(path);
      if (app.dialect !== 'sqlite' || other.dialect !== 'sqlite') throw new Error('Not SQLite');
      const count = () => other.db.$count(other.schema.account);
      expect(await count()).toBe(0);
      const settings = ['foreign_keys', 'synchronous', 'secure_delete', 'journal_size_limit'];
      for (const setting of settings) {
        // As for the app, so that nothing counts for less because this program did it.
        expect([setting, other.db.get(`PRAGMA ${setting}`)]).toEqual([
          setting,
          app.db.get(`PRAGMA ${setting}`),
        ]);
      }
      await other.close();
      expect((await readdir(folder)).sort()).toEqual(filesOfApp);
      await app.close();
    });
  });

  it('is opened when the app is stopped, and is as before after that', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      await (await openDatabase({ url: `sqlite:${path}`, ...APP, logger })).close();
      const before = await everythingIn(folder);
      await (await openIt(path)).close();
      expect(await everythingIn(folder)).toEqual(before);
    });
  });

  it.each(['unlisted.db', 'not/there/unlisted.db'])('is never made: %s', async (name) => {
    await withTempFolder(async (folder) => {
      await expect(openIt(join(folder, name))).rejects.toMatchObject(
        ownWords('START-09', 'There is no database at the place that DATABASE_URL names'),
      );
      expect(await readdir(folder)).toEqual([]);
    });
  });

  it('cannot be one in memory, which only its own program has', async () => {
    const opened = openExistingDatabase({ url: 'sqlite::memory:', logger, userId: me });
    await expect(opened).rejects.toMatchObject(ownWords('START-09', 'only in memory'));
  });

  it('gets no files of another user, who could lock the app out', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      await (await openDatabase({ url: `sqlite:${path}`, ...APP, logger })).close();
      const before = await everythingIn(folder);
      await symlink(path, join(folder, 'link.db'));
      const other = (me ?? 0) + 1;
      for (const name of ['unlisted.db', 'link.db']) {
        await expect(openIt(join(folder, name), other)).rejects.toMatchObject(
          ownWords('START-09', `belongs to the user with the number ${String(me)}`),
        );
      }
      expect(await everythingIn(folder)).toEqual(before);
    });
  });

  // Only root can give a file away, as in a container that runs as root.
  it.runIf(me === 0)('says whose it is when it is of another user', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      await (await openDatabase({ url: `sqlite:${path}`, ...APP, logger })).close();
      await chown(path, 1000, 1000);
      await expect(openIt(path)).rejects.toMatchObject(ownWords('START-09', 'number 1000'));
      // Windows has no such numbers.
      await (
        await openExistingDatabase({ url: `sqlite:${path}`, logger, userId: undefined })
      ).close();
    });
  });

  it('is left as it is when it is no database, or is that of another program', async () => {
    await withTempFolder(async (folder) => {
      await writeFile(join(folder, 'text.db'), 'This is only a text. '.repeat(100));
      await mkdir(join(folder, 'folder.db'));
      await writeFile(join(folder, 'empty.db'), '');
      const other = new Database(join(folder, 'other.db'));
      other.exec('CREATE TABLE theirs (id INTEGER)');
      other.close();
      const before = await everythingIn(folder);
      await expect(openIt(join(folder, 'text.db'))).rejects.toMatchObject({
        code: 'SQLITE_NOTADB',
      });
      await expect(openIt(join(folder, 'folder.db'))).rejects.toThrow();
      for (const name of ['empty.db', 'other.db']) {
        await expect(openIt(join(folder, name))).rejects.toMatchObject(
          ownWords('START-10', 'no tables of Unlisted'),
        );
      }
      expect(await everythingIn(folder)).toEqual(before);
    });
  });

  it('is refused and left as it is when it has another version', async () => {
    await withTempFolder(async (folder) => {
      const migrationsFolder = join(folder, 'migrations');
      await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
      const count = (await readJournal(migrationsFolder)).entries.length;
      const open = (path: string) =>
        openExistingSqlite({ path, migrationsFolder, logger, userId: me });
      const data = join(folder, 'data');
      const path = join(data, 'unlisted.db');
      await (await openSqlite({ path, ...APP, migrationsFolder })).close();
      const before = await everythingIn(data);
      await addMigration(migrationsFolder, '9999_later', ['CREATE TABLE `later` (`id` integer)']);
      await expect(open(path)).rejects.toMatchObject(
        ownWords(
          'START-10',
          `is version ${String(count)}, and this version of Unlisted uses version ${String(count + 1)}`,
        ),
      );
      await keepFirstMigrations(migrationsFolder, count - 1);
      await expect(open(path)).rejects.toMatchObject(
        ownWords('START-16', `supports up to version ${String(count - 1)}`),
      );
      expect(await everythingIn(data)).toEqual(before);
    });
  });

  it.skipIf(me === 0)('says that this user may not look into its folder', async () => {
    await withTempFolder(async (folder) => {
      const closed = join(folder, 'closed');
      await mkdir(closed);
      await chmod(closed, 0o000);
      await expect(openIt(join(closed, 'unlisted.db'))).rejects.toMatchObject({ code: 'EACCES' });
      await chmod(closed, 0o700);
    });
  });
});

const emptyPostgres = sharedPostgres();

describe('[way-back] a Postgres database that is there', () => {
  it('is opened without the lock for a start, and without being changed', async () => {
    const client = await emptyPostgres();
    const connection = connectPglite(client);
    await preparePostgres(connection, APP);
    const before = await wholeDatabase(client);
    const locked = (): never => {
      throw new Error('Only a start takes the lock');
    };
    const database = await openExistingPostgres({
      ...connection,
      ...{ exclusively: locked, checkSessions: locked },
    });
    expect(await database.db.$count(database.schema.account)).toBe(0);
    expect(await wholeDatabase(client)).toEqual(before);
  });

  it('never gets its tables', async () => {
    const client = await emptyPostgres();
    const before = await wholeDatabase(client);
    await expect(openExistingPostgres(connectPglite(client))).rejects.toMatchObject(
      ownWords('START-10', 'no tables of Unlisted'),
    );
    expect(await wholeDatabase(client)).toEqual(before);
  });

  it('is refused and left as it is when it has another version', async () => {
    await withTempFolder(async (migrationsFolder) => {
      await cp(migrationsFolderFor('postgres'), migrationsFolder, { recursive: true });
      const count = (await readJournal(migrationsFolder)).entries.length;
      const client = await emptyPostgres();
      const connection = connectPglite(client);
      await preparePostgres(connection, APP);
      const before = await wholeDatabase(client);
      await addMigration(migrationsFolder, '9999_later', ['CREATE TABLE "later" ("id" integer)']);
      const opened = () => openExistingPostgres(connection, migrationsFolder);
      await expect(opened()).rejects.toMatchObject(
        ownWords('START-10', `is version ${String(count)}, and this version of Unlisted uses`),
      );
      await keepFirstMigrations(migrationsFolder, count - 1);
      await expect(opened()).rejects.toMatchObject(ownWords('START-16', 'supports up to version'));
      expect(await wholeDatabase(client)).toEqual(before);
    });
  });

  it('says in words that no server answers', async () => {
    const url = 'postgres://made-up@127.0.0.1:1/unlisted';
    const opened = openExistingDatabase({ url, logger, userId: me });
    await expect(opened).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
