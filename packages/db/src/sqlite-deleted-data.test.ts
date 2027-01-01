import { existsSync } from 'node:fs';
import { cp, readFile, readdir, readlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import type { ReplyContent } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { migrationsFolderFor } from './migrations.js';
import { createReplyRepository } from './replies/index.js';
import {
  CONTRACT_PEOPLE,
  ann,
  ben,
  content,
  daysLater,
  mail,
  reply,
} from './replies/reply-repository-contract.js';
import { seedPeople } from './requests/test-support.js';
import { person, reply as replies } from './schema/sqlite.js';
import { openSqlite, type SqliteAppDatabase } from './sqlite.js';
import { APP, addMigration, ownWords, withTempFolder } from './test-support.js';

/** Stand for what is deleted, and for what belongs to somebody else and stays. */
const GONE = 'marker-of-something-deleted';
const KEPT = 'marker-of-something-kept';

/** SQLite puts a long text on pages of its own, so this one has the marker on the first, a middle and the last. */
const long = (marker: string): string => [marker, marker, marker].join(' and so on'.repeat(900));
const SHORT = (marker: string): string => `Dear Ann, ${marker}`;

const contentWith = (marker: string, text: string): ReplyContent =>
  content({ sender: marker, subject: marker, text });

interface Setup {
  readonly path: string;
  readonly migrationsFolder: string;
  readonly logger: RecordingLogger;
  readonly open: () => Promise<SqliteAppDatabase>;
  /** The files in the folder of the database, and in the folders below, that have this in their bytes. */
  readonly filesWith: (marker: string) => Promise<string[]>;
}

async function withDatabaseFile(run: (setup: Setup) => Promise<void>): Promise<void> {
  await withTempFolder(async (folder) => {
    const data = join(folder, 'data');
    const path = join(data, 'unlisted.db');
    const migrationsFolder = join(folder, 'migrations');
    await cp(migrationsFolderFor('sqlite'), migrationsFolder, { recursive: true });
    const logger = new RecordingLogger();
    await run({
      path,
      migrationsFolder,
      logger,
      open: () => openSqlite({ path, ...APP, migrationsFolder, logger }),
      filesWith: async (marker) => {
        const entries = await readdir(data, { recursive: true, withFileTypes: true });
        const files = entries
          .filter((entry) => entry.isFile())
          .map((entry) => join(entry.parentPath, entry.name));
        const found = await Promise.all(
          files.map(async (file) => (await readFile(file)).includes(marker)),
        );
        return files.filter((_, index) => found[index]).map((file) => relative(data, file));
      },
    });
  });
}

/** Ann has the replies that a test deletes, Ben has as many between them. */
async function createWithReplies({ open }: Setup): Promise<void> {
  const database = await open();
  await seedPeople(database, CONTRACT_PEOPLE);
  const repository = createReplyRepository(database);
  for (let number = 0; number < 20; number += 1) {
    const text = number % 2 === 0 ? long : SHORT;
    const [hers, his] = [GONE, KEPT].map((marker) => contentWith(marker, text(marker)));
    await repository.add(ann, [mail(reply(`a${String(number)}`, 'alpha', { content: hers }))]);
    await repository.add(ben, [mail(reply(`b${String(number)}`, 'alpha', { content: his }))]);
  }
  await database.close();
}

/** The files that this process has open for as long as it needs them. SQLite gives them no name. */
async function temporaryFilesWith(marker: string): Promise<string[]> {
  const found: string[] = [];
  for (const number of await readdir('/proc/self/fd')) {
    const file = join('/proc/self/fd', number);
    // The one that reads the folder is gone by now.
    const name = await readlink(file).catch(() => '');
    // A test that fails leaves its database open, whose files have a name.
    if (!name.endsWith(' (deleted)') || name.includes('unlisted.db')) continue;
    if ((await readFile(file)).includes(marker)) found.push(name);
  }
  return found;
}

type Pragma = (
  this: Database.Database,
  source: string,
  options?: Database.PragmaOptions,
) => unknown;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('[retention] deleted data in the files of a SQLite database', () => {
  it.each<[string, (database: SqliteAppDatabase) => unknown]>([
    [
      'texts of replies that nobody wants to keep',
      (database) => createReplyRepository(database).chooseReplyTexts(ann, 'nothing', 100),
    ],
    [
      'texts that were replaced',
      ({ db }) =>
        db
          .update(replies)
          .set(contentWith('changed', 'changed'))
          .where(eq(replies.personId, ann))
          .run(),
    ],
    ['a person', ({ db }) => db.delete(person).where(eq(person.id, ann)).run()],
  ])('has nothing left after a clean stop of %s', async (_what, remove) => {
    await withDatabaseFile(async (setup) => {
      await createWithReplies(setup);
      expect(await setup.filesWith(GONE)).toEqual(['unlisted.db']);
      const database = await setup.open();
      await remove(database);
      await database.close();
      expect(await setup.filesWith(GONE)).toEqual([]);
      expect(await setup.filesWith(KEPT)).toEqual(['unlisted.db']);
    });
  });

  it('has nothing left while the app goes on, once SQLite has moved the change into the file', async () => {
    await withDatabaseFile(async ({ open, filesWith }) => {
      const database = await open();
      await seedPeople(database, CONTRACT_PEOPLE);
      // One change that is much longer than the ones after it. The marker is behind what those write over,
      // and still in the first 4 MB, which SQLite would keep with another limit for its log.
      const texts = Array.from({ length: 300 }, (_, number) => long(number === 60 ? GONE : KEPT));
      await createReplyRepository(database).add(
        ann,
        texts.map((text, number) =>
          mail(reply(`r${String(number)}`, 'alpha', { content: content({ text }) })),
        ),
      );
      const { db } = database;
      db.update(replies).set({ text: null }).where(eq(replies.id, 'r60')).run();
      // Until then the text is still there, and only the app does not find it any more.
      expect(await filesWith(GONE)).not.toEqual([]);

      // SQLite does the first by itself after about 4 MB of changes. The next change begins the log again.
      db.all('PRAGMA wal_checkpoint(PASSIVE)');
      db.update(person).set({ displayName: 'Ann' }).where(eq(person.id, ann)).run();
      expect(await filesWith(GONE)).toEqual([]);
      expect(await filesWith(KEPT)).toContain('unlisted.db');
      await database.close();
    });
  });

  it.runIf(existsSync('/proc/self/fd'))(
    'is not written to a temporary file while it is deleted',
    async () => {
      await withDatabaseFile(async (setup) => {
        await createWithReplies(setup);
        const { db, close } = await setup.open();
        // What `chooseReplyTexts` does, but this looks before the end, when SQLite closes such a file.
        db.run('BEGIN IMMEDIATE');
        db.update(replies)
          .set({ sender: null, subject: null, text: null, isCut: false })
          .where(eq(replies.personId, ann))
          .run();
        expect(await temporaryFilesWith(GONE)).toEqual([]);
        db.run('COMMIT');
        await close();
      });
    },
  );

  it('has nothing left of what an upgrade deletes, except in the copy made before it', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithReplies(setup);
      await addMigration(setup.migrationsFolder, '0001_later', [
        `DELETE FROM reply WHERE person_id = '${ann}'`,
      ]);
      const database = await setup.open();
      await database.close();
      expect(await setup.filesWith(GONE)).toEqual([
        relative(join(setup.path, '..'), database.backupFile ?? ''),
      ]);
    });
  });

  it('has what was deleted before the app overwrote it, until somebody rebuilds the file', async () => {
    await withDatabaseFile(async (setup) => {
      await createWithReplies(setup);
      const run = (statement: string): void => {
        const client = new Database(setup.path);
        client.exec(statement);
        client.close();
      };
      run(`DELETE FROM reply WHERE person_id = '${ann}'`);
      await (await setup.open()).close();
      expect(await setup.filesWith(GONE)).toEqual(['unlisted.db']);
      run('VACUUM');
      expect(await setup.filesWith(GONE)).toEqual([]);
      expect(await setup.filesWith(KEPT)).toEqual(['unlisted.db']);
    });
  });

  it.each(['secure_delete', 'journal_size_limit', 'temp_store'])(
    'stops the start before it changes anything if SQLite does not take the setting %s',
    async (setting) => {
      await withDatabaseFile(async (setup) => {
        await createWithReplies(setup);
        await addMigration(setup.migrationsFolder, '0001_later', ['DELETE FROM reply']);
        const before = await readFile(setup.path);
        const pragma: Pragma = Reflect.get(Database.prototype, 'pragma');
        vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (
          this: Database.Database,
          source,
          options,
        ) {
          return source.startsWith(`${setting} =`) ? [] : pragma.call(this, source, options);
        });
        const start = setup.open().then(({ close }) => close());
        await expect(start).rejects.toMatchObject(ownWords('APP-01', setting));
        vi.restoreAllMocks();
        expect((await readFile(setup.path)).equals(before)).toBe(true);
        expect(await setup.filesWith(KEPT)).toEqual(['unlisted.db']);
      });
    },
  );
});

/** Ann's replies are stored right before they are deleted, so that they are in the log of SQLite too. */
async function withFreshReplies(
  setup: Setup,
  run: (database: SqliteAppDatabase) => Promise<void>,
): Promise<void> {
  await createWithReplies(setup);
  const database = await setup.open();
  try {
    const added = Array.from({ length: 20 }, (_, number) =>
      mail(reply(`new${String(number)}`, 'alpha', { content: contentWith(GONE, long(GONE)) })),
    );
    await createReplyRepository(database).add(ann, added);
    expect(await setup.filesWith(GONE)).toEqual(['unlisted.db', 'unlisted.db-wal']);
    setup.logger.entries.length = 0;
    await run(database);
  } finally {
    await database.close();
  }
}

const waitsFor = ({ db }: SqliteAppDatabase): unknown => db.get('PRAGMA busy_timeout');
/** What the app sets when it opens the database. */
const AS_BEFORE = { timeout: 5000 };

describe('[retention] deleted texts while the app goes on', () => {
  it.each<[string, (database: SqliteAppDatabase) => Promise<unknown>, unknown]>([
    [
      'nobody wants to keep them',
      (database) => createReplyRepository(database).chooseReplyTexts(ann, 'nothing', 100),
      expect.objectContaining({ chosen: true, deleted: 40 }),
    ],
    [
      'they are too old',
      async (database) => {
        const repository = createReplyRepository(database);
        // Ben's are newer.
        database.db
          .update(replies)
          .set({ storedAt: daysLater(200) })
          .where(eq(replies.personId, ben))
          .run();
        await repository.chooseKeptFor(ann, 100, daysLater(0), 0);
        // The first look only notes that they are old.
        expect(await repository.removeOld(daysLater(200))).toMatchObject({ replies: 0 });
        return repository.removeOld(daysLater(210));
      },
      { replies: 40, damaged: [] },
    ],
  ])(
    'are in no file any more as soon as they are deleted because %s',
    async (_, remove, result) => {
      await withDatabaseFile(async (setup) => {
        await withFreshReplies(setup, async (database) => {
          expect(await remove(database)).toEqual(result);
          expect(await setup.filesWith(GONE)).toEqual([]);
          expect(await setup.filesWith(KEPT)).toEqual(['unlisted.db']);
          expect(waitsFor(database)).toEqual(AS_BEFORE);
          expect(setup.logger.entries).toEqual([]);
        });
      });
    },
  );

  it('are deleted without a wait while another program reads, and leave the files with the next deletion', async () => {
    await withDatabaseFile(async (setup) => {
      await withFreshReplies(setup, async (database) => {
        const repository = createReplyRepository(database);
        const reader = new Database(setup.path);
        try {
          reader.exec('BEGIN');
          reader.prepare('SELECT count(*) FROM reply').get();
          const startedAt = performance.now();
          expect(await repository.chooseReplyTexts(ann, 'nothing', 100)).toMatchObject({
            chosen: true,
          });
          // Far less than the 5 seconds that a query waits for another program.
          expect(performance.now() - startedAt).toBeLessThan(2500);
        } finally {
          reader.close();
        }
        expect(await setup.filesWith(GONE)).not.toEqual([]);
        const { replies: hers } = await repository.list(ann);
        expect(new Set(hers.map((each) => each.content))).toEqual(new Set(['switched-off']));
        expect(waitsFor(database)).toEqual(AS_BEFORE);
        expect(setup.logger.entries).toEqual([
          {
            level: 'warn',
            message: expect.stringContaining('Another program is using the database') as string,
            fields: {},
          },
        ]);

        await repository.chooseReplyTexts(ben, 'nothing', 100);
        expect(await setup.filesWith(GONE)).toEqual([]);
      });
    });
  });

  it.each([
    ['SQLITE_FULL', 'DISK-01'],
    ['SQLITE_IOERR_WRITE', 'DISK-01'],
    ['SQLITE_CORRUPT', 'APP-01'],
  ])(
    'count as deleted if they cannot be taken out of the files (%s), and the log says so',
    async (code, problemCode) => {
      await withDatabaseFile(async (setup) => {
        await withFreshReplies(setup, async (database) => {
          const pragma: Pragma = Reflect.get(Database.prototype, 'pragma');
          vi.spyOn(Database.prototype, 'pragma').mockImplementation(function (
            this: Database.Database,
            source,
            options,
          ) {
            if (source.startsWith('wal_checkpoint')) throw new Database.SqliteError(GONE, code);
            return pragma.call(this, source, options);
          });
          const repository = createReplyRepository(database);
          expect(await repository.chooseReplyTexts(ann, 'nothing', 100)).toMatchObject({
            chosen: true,
          });
          expect(await repository.replyTexts(ann)).toBe('nothing');
          expect(waitsFor(database)).toEqual(AS_BEFORE);
          expect(setup.logger.entries).toEqual([
            {
              level: 'warn',
              message: expect.stringContaining('could not be taken out') as string,
              fields: { problemCode, error: 'SqliteError', code },
            },
          ]);
          expect(setup.logger.contains(GONE)).toBe(false);
        });
      });
    },
  );

  it('count as deleted even if the log fails as well', async () => {
    await withDatabaseFile(async (setup) => {
      await withFreshReplies(setup, async (database) => {
        const reader = new Database(setup.path);
        vi.spyOn(setup.logger, 'warn').mockImplementation(() => {
          throw new Error('The log is gone');
        });
        try {
          reader.exec('BEGIN');
          reader.prepare('SELECT count(*) FROM reply').get();
          const stopped = createReplyRepository(database).chooseReplyTexts(ann, 'nothing', 100);
          expect(await stopped).toMatchObject({ chosen: true });
        } finally {
          reader.close();
        }
        expect(waitsFor(database)).toEqual(AS_BEFORE);
      });
    });
  });

  it('are the only reason to do it', async () => {
    await withDatabaseFile(async (setup) => {
      await withFreshReplies(setup, async (database) => {
        const pragma = vi.spyOn(Database.prototype, 'pragma');
        const repository = createReplyRepository(database);
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toEqual({
          chosen: false,
          replies: 40,
        });
        expect(await repository.chooseKeptFor(ann, 7, daysLater(40), 1)).toEqual({
          ...{ chosen: false, replies: 40 },
        });
        expect(await repository.removeOld(daysLater(1))).toMatchObject({ replies: 0 });
        expect(pragma).not.toHaveBeenCalled();
      });
    });
  });
});
