import { readdirSync } from 'node:fs';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { inspect } from 'node:util';
import {
  ReplyKeeper,
  asAccountId,
  asAuditEntryId,
  asPersonId,
  asReplyId,
  asRequestRef,
  type PersonId,
  type ReplyRepository,
} from '@unlisted/core';
import { FakeClock, RecordingLogger, SequentialIdGenerator } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { createRequestRepository } from '../requests/index.js';
import { keptBackRow } from '../requests/kept-back-row.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { createSendingRepository } from '../sendings/index.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  seedPerson,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createReplyRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  START,
  ann,
  ben,
  content,
  daysLater,
  keepFor,
  mail,
  reply,
} from './reply-repository-contract.js';

/** What the shared contract suite cannot check, because it depends on how replies are stored. */

/** Stands for everything personal. */
const MARKER = 'marker-of-something-personal';
const marked = content({ sender: MARKER, subject: MARKER, text: MARKER });
const id = asReplyId;
const databases = testDatabases();
/** What stands for the mail `<r1@example.org>`. */
const FIRST_MARK = 'w3e1lq-ZhOoAf9seH8SS65HjiddcWj_SP7gHjuzwddY';

const everythingIn = (error: unknown): string =>
  inspect(error, { depth: Infinity, showHidden: true });

const failureOf = (work: Promise<unknown>): Promise<unknown> =>
  work.then(
    () => undefined,
    (thrown: unknown) => thrown,
  );

/** A row with a text that came on the first day, as every version since the first reply has it. */
const oldText = (its: string, personId: PersonId) => ({
  ...{ id: its, personId, requestRef: 'alpha', class: 'unclear', receivedAt: START },
  ...{
    storedAt: START,
    sender: 'privacy@broker.example.org',
    subject: 'Re: Request',
    text: 'Text',
  },
});

/** Calls this with each query just before it runs. */
function beforeEachQuery({ db }: SqliteAppDatabase, call: () => void): void {
  const { $client } = db as typeof db & { readonly $client: Database.Database };
  const prepare = $client.prepare.bind($client);
  vi.spyOn($client, 'prepare').mockImplementation((query) => {
    call();
    return prepare(query);
  });
}

async function withPeople(
  open: () => Promise<SqliteAppDatabase>,
  run: (repository: ReplyRepository, database: SqliteAppDatabase) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await seedPeople(database, CONTRACT_PEOPLE);
    await run(createReplyRepository(database), database);
  } finally {
    await database.close();
  }
}

/** Runs a statement that Drizzle's own types would not allow. */
async function run(database: SqliteAppDatabase, statement: SQL): Promise<void> {
  const { db } = database;
  if ((database.dialect as string) === 'sqlite') db.run(statement);
  else await (db as unknown as PostgresDatabase).execute(statement);
}

/** Everything in the two tables. */
async function everythingStored({ db, schema }: SqliteAppDatabase): Promise<string> {
  const { reply: replies, seenMail } = schema;
  return JSON.stringify([await db.select().from(replies), await db.select().from(seenMail)]);
}

describe.each(databases)('[reply-text] replies stored in %s', (_name, open) => {
  it('leave nothing of what the company wrote when that is deleted, or not wanted', async () => {
    await withPeople(open, async (repository, database) => {
      const all = { ...marked, isCut: true, hasAttachments: true };
      await repository.add(ann, [mail(reply('r1', 'alpha', { content: all }))]);
      await repository.add(ben, [mail(reply('r2', 'alpha', { content: all }))]);
      expect(await everythingStored(database)).toContain(MARKER);
      await repository.chooseReplyTexts(ann, 'nothing', 1);
      await repository.add(ann, [mail(reply('r3', 'alpha', { content: all }))]);
      await keepFor(repository, 100);
      await repository.removeOld(daysLater(95));
      await repository.removeOld(daysLater(101));
      expect(await everythingStored(database)).not.toContain(MARKER);
      const { sender, subject, text, isCut, hasAttachments, oldNotedAt } = database.schema.reply;
      const rows = await database.db
        .select({ sender, subject, text, isCut, hasAttachments, oldNotedAt })
        .from(database.schema.reply);
      const nothing = { sender: null, subject: null, text: null, oldNotedAt: null };
      const none = { ...nothing, isCut: false, hasAttachments: false };
      expect(rows).toEqual([none, none, none]);
    });
  });

  it('hold no id of a mail, only what cannot be turned back into it', async () => {
    await withPeople(open, async (repository, database) => {
      await repository.add(ann, [mail(undefined, `<${MARKER}@example.org>`)]);
      expect(await everythingStored(database)).not.toContain(MARKER);
      // Another form would make every mail new to the app, and each reply would be there twice.
      await repository.add(ben, [mail(undefined, '<1@example.org>')]);
      const { seenMail } = database.schema;
      const its = eq(seenMail.personId, ben);
      expect(await database.db.select().from(seenMail).where(its)).toEqual([
        {
          personId: ben,
          mail: 'PXZlq-LfDHbVkili9RzyNOF1ADsdWEwauJR9qDvpyTU',
          tries: 0,
          isDone: true,
        },
      ]);
    });
  });

  it('say nothing of themselves in an error', async () => {
    await withPeople(open, async (repository, database) => {
      await repository.add(ben, [mail(reply('r1', 'alpha', { content: marked }))]);
      const one = mail(reply(MARKER, MARKER, { kind: MARKER, content: marked }), MARKER);
      const taken = mail(reply('r1', MARKER, { content: marked }), `${MARKER}.`);
      const noTime = mail(reply('r4', MARKER, { receivedAt: new Date(NaN), content: marked }));
      for (const broken of [taken, noTime]) {
        const error = await failureOf(repository.add(ann, [one, broken]));
        expect(error).toBeInstanceOf(Error);
        expect(everythingIn(error)).not.toContain(MARKER);
      }
      expect(await repository.list(ann)).toEqual({ replies: [], damaged: [] });
      expect(await repository.notLookedAt(ann, [MARKER])).toEqual([MARKER]);

      await database.db.update(database.schema.reply).set({ noContentBecause: sql`${MARKER}` });
      const error = await failureOf(repository.find(ben, id('r1')));
      expect(error).toMatchObject({ place: 'reply.no_content_because' });
      expect(everythingIn(error)).not.toContain(MARKER);
      expect(JSON.stringify(await repository.list(ben))).not.toContain(MARKER);
    });
  });

  it('can be of any length and hold any character, once `ReplyKeeper` has brought them', async () => {
    await withPeople(open, async (repository) => {
      const keeper = new ReplyKeeper({
        repository,
        clock: new FakeClock(START),
        ids: new SequentialIdGenerator(),
        logger: new RecordingLogger(),
      });
      const textWith = (zero: string, half: string): string =>
        `${zero} ${half} \u0007 \u202e \r\n ' " \\ 😀 `;
      const odd = textWith('\u0000', '\ud800');
      const long = odd.repeat(20_000);
      const its = {
        ref: reply('any').ref,
        kind: odd,
        receivedAt: new Date(-8.64e15),
        letterSentAt: undefined,
        content: content({ sender: long, subject: long, text: long }),
      };
      const mails = [long, `${long}.`].map((mailId) => ({ mailId, reply: its }));
      expect(await keeper.save(ann, mails)).toEqual(['id-1', 'id-2']);
      expect(await keeper.save(ann, mails)).toEqual([]);
      const clean = textWith('\ufffd', '\ufffd').repeat(20_000);
      expect(await repository.find(ann, id('id-2'))).toMatchObject({
        kind: clean.slice(0, odd.length),
        receivedAt: START,
        content: { sender: clean.slice(0, 1_000), text: clean.slice(0, 100_000), isCut: true },
      });
    });
  });
});

interface Broken {
  readonly column: string;
  readonly value: SQL;
  /** A list does not read it, so only the reply itself is refused. */
  readonly onlyWhole?: boolean;
}

const bytes = sql.raw(`x'${Buffer.from(MARKER).toString('hex')}'`);
const words = sql.raw(`'${MARKER}'`);
const old = sql.raw(`'too-old'`);

const DAMAGE: Readonly<Record<string, readonly Broken[]>> = {
  SQLite: [
    { column: 'request_ref', value: bytes },
    { column: 'received_at', value: words },
    { column: 'received_at', value: sql.raw('9e15') },
    { column: 'class', value: bytes },
    { column: 'read_at', value: words },
    { column: 'no_content_because', value: words },
    { column: 'no_content_because', value: old },
    { column: 'sender', value: bytes, onlyWhole: true },
    { column: 'subject', value: bytes, onlyWhole: true },
    { column: 'text', value: bytes, onlyWhole: true },
    { column: 'is_cut', value: words, onlyWhole: true },
    { column: 'has_attachments', value: words, onlyWhole: true },
  ],
  Postgres: [
    { column: 'received_at', value: sql.raw(`'infinity'`) },
    { column: 'received_at', value: sql.raw(`'-infinity'`) },
    { column: 'read_at', value: sql.raw(`'infinity'`) },
    { column: 'no_content_because', value: words },
    { column: 'no_content_because', value: old },
  ],
};

describe.each(databases)('[reply-text] a damaged row in %s', (name, open) => {
  it.each(DAMAGE[name] ?? [])(
    'is refused by its place alone when $column is wrong, and its text can still be deleted',
    async ({ column, value, onlyWhole = false }) => {
      await withPeople(open, async (repository, database) => {
        const { db, schema } = database;
        const its = mail(reply('r2', 'alpha', { content: marked }));
        await repository.add(ann, [mail(reply('r1')), its]);
        await repository.add(ben, [mail(reply('r3'))]);
        const [other, ofBen] = [await repository.find(ann, id('r1')), await repository.list(ben)];
        await run(database, sql`update reply set ${sql.raw(column)} = ${value} where id = 'r2'`);

        const place = `reply.${column}`;
        const list = await repository.list(ann);
        const ref = column === 'request_ref' ? undefined : 'alpha';
        expect(list.damaged).toEqual(onlyWhole ? [] : [{ id: 'r2', ref, place }]);
        expect(list.replies.map((each) => each.id)).toEqual(onlyWhole ? ['r1', 'r2'] : ['r1']);
        const error = await failureOf(repository.find(ann, id('r2')));
        expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', personId: ann, place });
        expect(everythingIn([error, list])).not.toContain(MARKER);
        expect(await repository.find(ann, id('r1'))).toEqual(other);

        expect(await repository.chooseReplyTexts(ann, 'nothing', 2)).toMatchObject({
          chosen: true,
        });
        const { sender, subject, text } = schema.reply;
        const [row] = await db
          .select({ sender, subject, text })
          .from(schema.reply)
          .where(eq(schema.reply.id, 'r2'));
        expect(row).toEqual({ sender: null, subject: null, text: null });
        expect(await repository.list(ben)).toEqual(ofBen);
      });
    },
  );

  it('is there only in part when one of its three texts is missing', async () => {
    await withPeople(open, async (repository, database) => {
      await repository.add(ann, [mail(reply('r1'))]);
      await run(database, sql`update reply set subject = null`);
      await expect(repository.find(ann, id('r1'))).rejects.toMatchObject({
        place: 'reply.no_content_because',
      });
      expect(await repository.chooseReplyTexts(ann, 'nothing', 0)).toEqual({
        chosen: false,
        replies: 1,
      });
      expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toMatchObject({ chosen: true });
      expect((await repository.find(ann, id('r1')))?.content).toBe('switched-off');
    });
  });

  it.each(
    name === 'SQLite' ? [words, bytes] : [`'infinity'`, `'-infinity'`].map((v) => sql.raw(v)),
  )(
    '[retention] loses its text at some point when nobody can tell how old it is (%#)',
    async (value) => {
      await withPeople(open, async (repository, database) => {
        await repository.add(ann, [mail(reply('r1')), mail(reply('r2'))]);
        await run(database, sql`update reply set stored_at = ${value}`);
        await run(database, sql`update reply set old_noted_at = ${value} where id = 'r2'`);
        expect((await repository.find(ann, id('r1')))?.content).toEqual(content());
        // Whoever chooses a time is not asked about a text of which nobody knows how old it is.
        await keepFor(repository, 100, daysLater(1));
        const removed: [day: number, replies: number][] = [];
        for (let day = 1; day <= 200; day += 1) {
          const { replies } = await repository.removeOld(daysLater(day));
          if (replies > 0) removed.push([day, replies]);
        }
        expect(removed).toEqual([[102, 2]]);
      });
    },
  );

  it.each(
    name === 'SQLite'
      ? [words, sql.raw('9e15'), sql.raw('-5'), sql.raw('1.5')]
      : [sql.raw('2147483647'), sql.raw('-5')],
  )(
    'does not keep new replies out, or out of order, when its number is wrong (%#)',
    async (value) => {
      await withPeople(open, async (repository, database) => {
        await repository.add(ann, [mail(reply('r1'))]);
        await run(database, sql`update reply set number = ${value}`);
        await repository.add(ann, [mail(reply('r9')), mail(reply('r8'))]);
        await repository.add(ann, [mail(reply('r7'))]);
        const { replies } = await repository.list(ann);
        const ids = replies.map((each) => each.id);
        expect(ids.filter((each) => each !== id('r1'))).toEqual(['r9', 'r8', 'r7']);
        expect(ids).toHaveLength(4);
      });
    },
  );
});

describe.each(databases)('[reply-text] a damaged choice about the texts in %s', (name, open) => {
  it.each(name === 'SQLite' ? [words, bytes, sql.raw('2')] : [words, sql.raw(`''`)])(
    'keeps no text until somebody chooses again, and says still that a company answered (%#)',
    async (value) => {
      await withPeople(open, async (repository, database) => {
        await repository.add(ann, [mail(reply('r1'))]);
        const damage = (): Promise<void> =>
          run(database, sql`update person set reply_texts = ${value} where id = ${ann}`);
        await damage();
        const more = [mail(reply('r2', 'alpha', { content: marked }))];
        for (const work of [repository.replyTexts(ann), repository.add(ann, more)]) {
          const error = await failureOf(work);
          expect(error).toMatchObject({ personId: ann, place: 'person.reply_texts' });
          expect(everythingIn(error)).not.toContain(MARKER);
        }
        // Nothing of it is known either, so the next look brings it again.
        expect((await repository.list(ann)).replies).toHaveLength(1);
        expect(await repository.notLookedAt(ann, ['<r2@example.org>'])).toHaveLength(1);
        // These need no answer to the question.
        const without = [mail(reply('r4', 'alpha', { content: undefined }))];
        expect(await repository.add(ann, without)).toEqual(['r4']);
        expect((await repository.find(ann, id('r4')))?.content).toBe('not-fetched');
        expect(await repository.add(ann, [mail(undefined, '<3@example.org>')])).toEqual([]);

        const chosen = { chosen: true, before: undefined };
        expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toEqual({
          ...chosen,
          deleted: 1,
        });
        expect(await repository.replyTexts(ann)).toBe('nothing');
        await damage();
        expect(await repository.chooseReplyTexts(ann, 'read-by-the-app', 0)).toEqual({
          ...chosen,
          deleted: 0,
        });
        expect(await repository.add(ann, more)).toEqual(['r2']);
        expect(await repository.replyTexts(ben)).toBe('read-by-the-app');
      });
    },
  );
});

describe.each(databases)('[retention] a damaged time for the texts in %s', (name, open) => {
  const numbers = ['0', '-1', '6', '36501', '2147483647'].map((value) => sql.raw(value));
  const others = [words, bytes, sql.raw('30.5'), sql.raw('9e15'), sql.raw(`''`)];
  it.each(name === 'SQLite' ? [...numbers, ...others] : numbers)(
    'deletes no text, and changes nothing for anybody else, until somebody chooses again (%#)',
    async (value) => {
      await withPeople(open, async (repository, database) => {
        await repository.add(ann, [mail(reply('r1', 'alpha', { content: marked }))]);
        await repository.add(ben, [mail(reply('r2'))]);
        // It was nearly over already, and noted, before the damage.
        await repository.removeOld(daysLater(360));
        await run(
          database,
          sql`update person set reply_texts_kept_for = ${value} where id = ${ann}`,
        );
        const look = await repository.removeOld(daysLater(366));
        expect(look).toEqual({ replies: 1, damaged: [ann] });
        for (const day of [370, 4_000, 4_010]) {
          const again = await repository.removeOld(daysLater(day));
          expect(again).toEqual({ replies: 0, damaged: [ann] });
        }
        expect((await repository.find(ann, id('r1')))?.content).toEqual(marked);
        const error = await failureOf(repository.keptFor(ann));
        const place = 'person.reply_texts_kept_for';
        expect(error).toMatchObject({ code: 'UNREADABLE_VALUE', personId: ann, place });
        expect(everythingIn([error, look])).not.toContain(MARKER);

        expect(await repository.chooseKeptFor(ann, 30, daysLater(400), 0)).toEqual({
          ...{ chosen: false, replies: 1 },
        });
        expect(await failureOf(repository.keptFor(ann))).toBeInstanceOf(Error);
        expect(await repository.chooseKeptFor(ann, 30, daysLater(400), 1)).toEqual({
          ...{ chosen: true, before: undefined, old: 1 },
        });
        expect(await repository.keptFor(ann)).toBe(30);
      });
    },
  );

  it('keeps nobody else waiting when many people have a time of their own', async () => {
    await withPeople(open, async (repository, database) => {
      // More than SQLite takes as parts of one question.
      const many = Array.from({ length: 1_500 }, (_, at) => asPersonId(`person-${String(at)}`));
      const { db, schema } = database;
      for (let from = 0; from < many.length; from += 500) {
        const some = many.slice(from, from + 500);
        await db.insert(schema.person).values(
          some.map((personId, at) => ({
            ...seedPerson(personId, asAccountId('account-owner')),
            replyTextsKeptFor: 100 + from + at,
          })),
        );
        await db
          .insert(schema.reply)
          .values(some.map((personId) => oldText(`of-${personId}`, personId)));
      }
      await repository.add(ann, [mail(reply('r1'))]);
      expect(await repository.removeOld(daysLater(360))).toEqual({ replies: 0, damaged: [] });
      // The times from 100 to 365 are over: 266 of theirs, and the one of 12 months.
      expect(await repository.removeOld(daysLater(366))).toEqual({ replies: 267, damaged: [] });
    });
  });

  it('counts as "until somebody deletes them" when it is missing', async () => {
    await withPeople(open, async (repository, database) => {
      await repository.add(ann, [mail(reply('r1'))]);
      await repository.removeOld(daysLater(360));
      await run(database, sql`update person set reply_texts_kept_for = null where id = ${ann}`);
      expect(await repository.keptFor(ann)).toBe('until-deleted');
      for (const day of [366, 370, 4_000, 4_010]) {
        expect(await repository.removeOld(daysLater(day))).toEqual({ replies: 0, damaged: [] });
      }
      expect((await repository.find(ann, id('r1')))?.content).toEqual(content());
    });
  });
});

describe('[reply-text] SQLite rows with a value of another type', () => {
  it('count as a mail that nobody has looked at when it is the mark of one', async () => {
    await withPeople(openTestSqlite, async (repository, database) => {
      await repository.add(ann, [mail(reply('r1')), mail(reply('r2'))]);
      await run(database, sql`update seen_mail set mail = ${bytes} where mail = ${FIRST_MARK}`);
      const mails = ['<r1@example.org>', '<r2@example.org>'];
      expect(await repository.notLookedAt(ann, mails)).toEqual(['<r1@example.org>']);
      expect(await repository.add(ann, [mail(reply('r3'), mails[0])])).toEqual(['r3']);
    });
  });

  it('does not take a disk that fails for damage', async () => {
    await withPeople(openTestSqlite, async (repository, database) => {
      await repository.add(ann, [mail(reply('r1'))]);
      beforeEachQuery(database, () => {
        throw new Database.SqliteError('disk I/O error', 'SQLITE_IOERR');
      });
      const mails = [mail(reply('r2'))];
      for (const work of [
        () => repository.list(ann),
        () => repository.find(ann, id('r1')),
        () => repository.replyTexts(ann),
        () => repository.add(ann, mails),
        () => repository.notLookedAt(ann, []),
        () => repository.chooseReplyTexts(ann, 'nothing', 9),
        () => repository.keptFor(ann),
        () => repository.chooseKeptFor(ann, 30, START, 9),
        () => repository.removeOld(START),
      ]) {
        await expect(work()).rejects.toMatchObject({ code: 'SQLITE_IOERR' });
      }
    });
  });
});

describe('[reply-text] two processes of the app on one SQLite file', () => {
  it('do not write between what a save reads and what it writes', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      await withPeople(
        () => openSqlite({ path, ...APP }),
        async (repository, database) => {
          // It never waits for the file, because both are in this process.
          const two = new Database(path, { timeout: 0 });
          const others: string[] = [];
          beforeEachQuery(database, () => {
            try {
              two.exec('BEGIN IMMEDIATE; ROLLBACK');
              others.push('wrote');
            } catch (error) {
              others.push(String((error as { code?: unknown }).code));
            }
          });
          try {
            expect(await repository.add(ann, [mail(reply('r1'))])).toEqual(['r1']);
            expect(await repository.chooseKeptFor(ann, 30, daysLater(95), 1)).toMatchObject({
              old: 1,
            });
            await repository.removeOld(daysLater(95));
            expect(await repository.chooseReplyTexts(ann, 'nothing', 1)).toMatchObject({
              chosen: true,
            });
          } finally {
            two.close();
          }
          expect(others.length).toBeGreaterThan(8);
          expect(new Set(others)).toEqual(new Set(['SQLITE_BUSY']));
        },
      );
    });
  });
});

describe('[reply-text] a Postgres connection with a stricter isolation level', () => {
  // The app sets the level for each connection, but a pooler can refuse that (`postgres-isolation.ts`).
  // A change that had to wait for its turn would then not see what was saved meanwhile.
  it('does not change how replies are saved', async () => {
    const postgres = databases.find(([name]) => name === 'Postgres');
    if (postgres === undefined) throw new Error('Expected a test database');
    await withPeople(postgres[1], async (repository, database) => {
      await run(database, sql`set default_transaction_isolation = 'serializable'`);
      await run(database, sql`create table level (name text primary key)`);
      await run(
        database,
        sql`create function note_level() returns trigger language plpgsql as $$ begin
          insert into level values (current_setting('transaction_isolation')) on conflict do nothing;
          return new; end $$`,
      );
      for (const table of ['seen_mail', 'reply', 'person']) {
        const change = sql.raw(`before insert or update on ${table}`);
        await run(
          database,
          sql`create trigger note_level ${change} for each row execute function note_level()`,
        );
      }
      await repository.add(ann, [mail(reply('r1'))]);
      await repository.markRead(ann, id('r1'), START);
      await repository.chooseKeptFor(ann, 100, START, 0);
      await repository.removeOld(daysLater(95));
      await repository.chooseReplyTexts(ann, 'read-by-the-app', 0);
      await repository.chooseReplyTexts(ann, 'nothing', 1);
      const { db } = database as unknown as { readonly db: PostgresDatabase };
      const levels = await db.execute(sql`select name from level`);
      expect(levels).toMatchObject({ rows: [{ name: 'read committed' }] });
    });
  });
});

describe('[reply-text] an older backup of a SQLite database that is put back', () => {
  it('lets the replies that came since be stored again, once each', async () => {
    await withTempFolder(async (folder) => {
      const [path, backup] = ['unlisted.db', 'backup.db'].map((file) => join(folder, file));
      if (path === undefined || backup === undefined) throw new Error('Expected two paths');
      const database = await openSqlite({ path, ...APP });
      await seedPeople(database, CONTRACT_PEOPLE);
      const repository = createReplyRepository(database);
      await repository.add(ann, [mail(reply('r1'))]);
      await run(database, sql`vacuum into ${backup}`);
      await repository.add(ann, [mail(reply('r2'))]);
      await database.close();

      const restored = await openSqlite({ path: backup, ...APP });
      try {
        const again = createReplyRepository(restored);
        const mailIds = ['<r1@example.org>', '<r2@example.org>'];
        expect(await again.notLookedAt(ann, mailIds)).toEqual(['<r2@example.org>']);
        expect(await again.add(ann, [mail(reply('r1')), mail(reply('r2'))])).toEqual(['r2']);
        expect((await again.list(ann)).replies).toHaveLength(2);
      } finally {
        await restored.close();
      }
    });
  });
});

/** The columns that a reply had until version 7 of the database. No app ever wrote one. */
const OLD_REPLY = (dialect: Dialect, kind = 'wants_id', hasStoredAt = false): SQL => {
  const time = dialect === 'sqlite' ? String(START.getTime()) : `'${START.toISOString()}'`;
  const [column, value] = hasStoredAt ? [', stored_at', `, ${time}`] : ['', ''];
  return sql.raw(`insert into reply
    (id, person_id, request_ref, received_at, class, sender, subject, text${column}) values
    ('r1', '${ann}', 'alpha', ${time}, '${kind}', 'privacy@broker.example.org', 'Re: Request', 'Text'${value})`);
};
/** Ann, with the columns that there were in version 1. */
async function seedOldPeople(database: SqliteAppDatabase, dialect: Dialect): Promise<void> {
  const time = dialect === 'sqlite' ? String(START.getTime()) : `'${START.toISOString()}'`;
  await run(
    database,
    sql.raw(`insert into account (id, display_name, email, role, status, created_at, updated_at)
      values ('owner', 'Synthetic', 'owner@example.org', 'user', 'active', ${time}, ${time})`),
  );
  await run(
    database,
    sql.raw(`insert into person (id, owner_account_id, display_name, review_mode, autopilot, status)
      values ('${ann}', 'owner', 'Synthetic', 'every_batch', false, 'active')`),
  );
}
const upgradedPostgres = sharedPostgres();

/** Opens the same database each time, with the migrations of this version of the app or an older one. */
type Open = (migrationsFolder?: string) => Promise<SqliteAppDatabase>;
const sqliteIn = (folder: string): Promise<Open> =>
  Promise.resolve((migrationsFolder = migrationsFolderFor('sqlite')) =>
    openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
  );
async function postgresIn(): Promise<Open> {
  const client = await upgradedPostgres();
  return async (migrationsFolder = migrationsFolderFor('postgres')) => {
    const options = { ...APP, migrationsFolder, backup: () => Promise.resolve() };
    return (await preparePostgres(connectPglite(client), options)) as unknown as SqliteAppDatabase;
  };
}

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)('[migrations] a reply from before this version, on %s', (dialect, databaseIn) => {
  it.each([1, 2, 3, 4, 5, 6, 7])('is kept after an upgrade from version %d', async (version) => {
    await withTempFolder(async (folder) => {
      const older = join(folder, 'older-migrations');
      await cp(migrationsFolderFor(dialect), older, { recursive: true });
      await keepFirstMigrations(older, version);
      const open = await databaseIn(folder);
      const first = await open(older);
      await seedOldPeople(first, dialect);
      await run(first, OLD_REPLY(dialect));
      await first.close();

      const database = await open();
      try {
        const repository = createReplyRepository(database);
        const text = { sender: 'privacy@broker.example.org', subject: 'Re: Request', text: 'Text' };
        expect(await repository.find(ann, id('r1'))).toEqual({
          origin: 'mailbox',
          forOwnerOnly: false,
          ...{ id: 'r1', ref: 'alpha', kind: 'wants_id', receivedAt: START, readAt: undefined },
          content: { ...text, isCut: false, hasAttachments: false },
        });
        expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
        // Its time began when it came.
        const { storedAt } = database.schema.reply;
        const [its] = await database.db.select({ storedAt }).from(database.schema.reply);
        expect(its?.storedAt).toEqual(START);
        expect(await repository.add(ann, [mail(reply('r2'))])).toEqual(['r2']);
        // 12 months, as it was for everybody before somebody could choose.
        expect(await repository.keptFor(ann)).toBe(365);
        for (const [day, replies] of [
          [360, 0],
          [365, 0],
          [366, 2],
        ] as const) {
          expect(await repository.removeOld(daysLater(day))).toEqual({ replies, damaged: [] });
        }
        expect(await repository.chooseReplyTexts(ann, 'nothing', 0)).toMatchObject({
          chosen: true,
        });
      } finally {
        await database.close();
      }
    });
  });

  const all = readdirSync(migrationsFolderFor(dialect)).filter((file) => file.endsWith('.sql'));
  const versions = all
    .slice(
      0,
      all.findIndex((file) => file.includes('reply_texts_kept_for')),
    )
    .map((_file, at) => at + 1);
  it.each(versions)('is kept for 12 months by everybody after version %d', async (version) => {
    await withTempFolder(async (folder) => {
      const older = join(folder, 'older-migrations');
      await cp(migrationsFolderFor(dialect), older, { recursive: true });
      await keepFirstMigrations(older, version);
      const open = await databaseIn(folder);
      const first = await open(older);
      await seedOldPeople(first, dialect);
      await first.close();

      const database = await open();
      try {
        expect(await createReplyRepository(database).keptFor(ann)).toBe(365);
      } finally {
        await database.close();
      }
    });
  });

  it('changes nothing else in a database that has the reminders that somebody set aside', async () => {
    const before = all.findIndex((file) => file.includes('reminders_kept_back')) + 1;
    expect(all[before]).toBe('0022_reply_texts_kept_for.sql');
    await withTempFolder(async (folder) => {
      const older = join(folder, 'older-migrations');
      await cp(migrationsFolderFor(dialect), older, { recursive: true });
      await keepFirstMigrations(older, before);
      const open = await databaseIn(folder);
      const first = await open(older);
      await seedOldPeople(first, dialect);
      const { reminderKeptBack } = first.schema;
      await first.db.insert(reminderKeptBack).values(keptBackRow(ann, 'alpha', 'left-out', START));
      await run(first, OLD_REPLY(dialect, 'unclear', true));
      await first.close();

      const database = await open();
      try {
        const repository = createReplyRepository(database);
        expect(await createRequestRepository(database).listKeptBack(ann)).toEqual({
          requests: new Map([['alpha', { reason: 'left-out', since: START }]]),
          damaged: [],
          answers: new Map([['alpha', { id: 'r1', isClear: false }]]),
        });
        expect((await repository.find(ann, id('r1')))?.content).toMatchObject({ text: 'Text' });
        expect(await repository.keptFor(ann)).toBe(365);
        expect(await repository.chooseKeptFor(ann, 30, daysLater(40), 1)).toMatchObject({
          ...{ chosen: true, old: 1 },
        });
      } finally {
        await database.close();
      }
    });
  });

  const storedAtSince = all.findIndex((file) => file.includes('stored_replies')) + 1;
  const withoutMeaning = all
    .slice(
      0,
      all.findIndex((file) => file.includes('what_an_answer_means')),
    )
    .map((_file, at) => at + 1);
  it.each(withoutMeaning)(
    'has nobody who said what it means after version %d, and somebody can say it',
    async (version) => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, version);
        const open = await databaseIn(folder);
        const first = await open(older);
        await seedOldPeople(first, dialect);
        await run(first, OLD_REPLY(dialect, 'unclear', version >= storedAtSince));
        await first.close();

        const database = await open();
        try {
          const replies = createReplyRepository(database);
          const requests = createRequestRepository(database);
          expect(await replies.find(ann, id('r1'))).not.toHaveProperty('said');
          const nothingSaid = new Map([['alpha', { id: 'r1', isClear: false }]]);
          const before = await requests.listKeptBack(ann);
          expect(before).toEqual({ requests: new Map(), damaged: [], answers: nothingSaid });

          const [ref, by] = [asRequestRef('alpha'), asAccountId('owner')];
          const listVersion = (await requests.load(ann))?.lettersVersion ?? '';
          const said = await createSendingRepository(database, APP.clock).sayMeaning(
            ann,
            {
              ...{ replyId: id('r1'), ref, meaning: 'deleted', by, at: START },
              seen: { meaning: undefined, text: 'Text', listVersion },
            },
            {
              id: asAuditEntryId('00000007-0000-4000-8000-000000000001'),
              ...{ personId: ann, accountId: undefined, action: 'answer-meaning-said' },
              details: { request: 'req-00000001', before: 'nobody-said', now: 'deleted' },
            },
          );
          expect(said).toBe('said');
          const { requests: keptBack } = await requests.listKeptBack(ann);
          expect(keptBack).toEqual(new Map([['alpha', { reason: 'said', since: START }]]));
        } finally {
          await database.close();
        }
      });
    },
  );

  // Until version 15 there was only a switch.
  it.each([8, 9, 10, 11, 12, 13, 14, 15])(
    'leaves the choice about the texts as it was, on or off, after an upgrade from version %d',
    async (version) => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, version);
        const open = await databaseIn(folder);
        const first = await open(older);
        await seedOldPeople(first, dialect);
        const values: readonly (readonly [string, string])[] = [
          ['off', 'false'],
          ['on', 'true'],
          // Only SQLite takes something else there.
          ...(dialect === 'sqlite' ? [['odd', '2'] as const] : []),
        ];
        for (const [name, value] of values) {
          await run(
            first,
            sql.raw(`insert into person
              (id, owner_account_id, display_name, review_mode, autopilot, status, keeps_replies)
              values ('${name}', 'owner', 'Synthetic', 'every_batch', false, 'active', ${value})`),
          );
        }
        await run(first, sql.raw(`insert into seen_mail values ('on', '${FIRST_MARK}')`));
        await first.close();

        const database = await open();
        try {
          const repository = createReplyRepository(database);
          expect(await repository.replyTexts(ann)).toBe('read-by-the-app');
          expect(await repository.replyTexts(asPersonId('on'))).toBe('read-by-the-app');
          expect(await repository.replyTexts(asPersonId('off'))).toBe('nothing');
          if (dialect === 'sqlite') {
            await expect(repository.replyTexts(asPersonId('odd'))).rejects.toMatchObject({
              place: 'person.reply_texts',
            });
          }
          // Nobody asks for a mail again that was looked at.
          expect(await repository.notLookedAt(asPersonId('on'), ['<r1@example.org>'])).toEqual([]);
          const { seenMail } = database.schema;
          expect(await database.db.select().from(seenMail)).toEqual([
            { personId: 'on', mail: FIRST_MARK, tries: 0, isDone: true },
          ]);
        } finally {
          await database.close();
        }
      });
    },
  );
});
