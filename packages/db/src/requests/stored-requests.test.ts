import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import {
  RequestReadModel,
  asRequestRef,
  type StoredRequests,
  type UpstreamRecord,
} from '@unlisted/core';
import { FakeClock, RecordingLogger } from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { SqliteAppDatabase } from '../open-database.js';
import { openSqlite } from '../sqlite.js';
import { APP, START, openTestSqlite, withTempFolder } from '../test-support.js';
import { createRequestRepository } from './index.js';
import {
  CONTRACT_PEOPLE,
  ann,
  ben,
  changes,
  letter,
  request,
  went,
} from './request-repository-contract.js';
import { recordOf, seedPeople, testDatabases } from './test-support.js';

/** Stands for everything personal. */
const MARKER = 'marker-of-something-personal';
const ref = asRequestRef;

const everythingIn = (error: unknown): string =>
  inspect(error, { depth: Infinity, showHidden: true });

async function withPeople(
  open: () => Promise<SqliteAppDatabase>,
  run: (database: SqliteAppDatabase) => Promise<void>,
): Promise<void> {
  const database = await open();
  try {
    await seedPeople(database, CONTRACT_PEOPLE);
    await run(database);
  } finally {
    await database.close();
  }
}

/** Rebuilds from this record, whatever is stored. */
async function rebuild(database: SqliteAppDatabase, record: UpstreamRecord, person = ann) {
  const logger = new RecordingLogger();
  const model = new RequestReadModel({
    gateway: { readRecord: () => Promise.resolve(record) },
    repository: createRequestRepository(database),
    clock: new FakeClock(START),
    logger,
  });
  return { result: await model.rebuild(person), logger };
}

describe.each(testDatabases())('[read-model] requests stored in %s', (_name, open) => {
  it('stay as they were when a save fails halfway, and the error tells nothing about them', async () => {
    await withPeople(open, async (database) => {
      const repository = createRequestRepository(database);
      const some = {
        changed: [request('alpha')],
        waiting: [letter('alpha')],
        sent: [went('alpha')],
      };
      await repository.save(ann, '', changes(some));
      const before = await repository.load(ann);
      // The requests are written by then. No letter can be without a text.
      const broken = { ...went('bravo', { subject: MARKER }), text: null as unknown as string };
      const error: unknown = await repository
        .save(
          ann,
          before.version,
          changes({
            changed: [request('alpha', { brokerName: MARKER }), request('bravo')],
            removed: 'all',
            waiting: [letter('bravo', { text: MARKER })],
            sent: [broken],
          }),
        )
        .catch((thrown: unknown) => thrown);
      expect(error).toBeInstanceOf(Error);
      expect(everythingIn(error)).not.toContain(MARKER);
      await expect(repository.addSent(ann, [went('bravo'), broken])).rejects.toThrow();
      expect(await repository.load(ann)).toStrictEqual(before);
    });
  });

  it('can hold whatever characters a mail has, once they were read', async () => {
    await withPeople(open, async (database) => {
      const odd = `${MARKER} \u0000 \ud800 \u0007 \r\n 😀`;
      const { result } = await rebuild(database, recordOf(['alpha', 'bravo'], odd));
      expect(result).toMatchObject({ ok: true });
      const { result: again } = await rebuild(database, recordOf(['alpha', 'bravo'], odd));
      expect(again).toMatchObject({ ok: true });
      const stored = await createRequestRepository(database).load(ann);
      expect(stored.sent.map(({ text }) => text)).toEqual([
        `${MARKER} \ufffd \ufffd \u0007 \r\n 😀`,
      ]);
    });
  });

  it.each([
    ['a history that is no list', { log: sql`'{"marker": 5}'` }, 'request_view.log'],
    ['a history that is no text', { log: sql`'[5]'` }, 'request_view.log'],
    ['a way that the app does not know', { via: sql`'marker'` }, 'request_view.via'],
    ['an answer that the app does not know', { answer: sql`'toString'` }, 'request_view.answer'],
  ])('say where %s is, and are written again', async (_case, damage, place) => {
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      const repository = createRequestRepository(database);
      const record = recordOf(['alpha', 'bravo']);
      await rebuild(database, record);
      const before = await repository.load(ann);
      await db
        .update(schema.requestView)
        .set(damage)
        .where(sql`request_ref = 'alpha'`);
      expect((await repository.load(ann)).damaged.requests).toEqual([{ ref: 'alpha', place }]);
      const { logger } = await rebuild(database, record);
      expect(logger.entries).toMatchObject([{ fields: { places: [place] } }]);
      expect({ ...(await repository.load(ann)), version: before.version }).toStrictEqual(before);
    });
  });

  it.each(['recipient', 'subject'] as const)(
    'do not show a letter that waits without its %s',
    async (column) => {
      await withPeople(open, async (database) => {
        const { db, schema } = database;
        const repository = createRequestRepository(database);
        await repository.save(ann, '', changes({ waiting: [letter('alpha')] }));
        await db.update(schema.letter).set({ [column]: null });
        await expect(repository.listWaiting(ann)).rejects.toMatchObject({
          damage: { ref: 'alpha', place: `letter.${column}` },
        });
      });
    },
  );
});

describe('[read-model] SQLite rows with a value of another type', () => {
  const bytes = sql.raw(`x'${Buffer.from(MARKER).toString('hex')}'`);
  const text = sql.raw(`'${MARKER}'`);
  const cases: readonly [string, SQL, string][] = [
    ['request_view.broker_name', bytes, 'requests'],
    ['request_view.sent_at', text, 'requests'],
    ['request_view.own_phone_company', text, 'requests'],
    ['request_view.reminder_after_days', text, 'requests'],
    ['request_view.log', text, 'requests'],
    ['request_view.request_ref', bytes, 'requests'],
    ['read_model.read_at', text, 'requests'],
    ['read_model.fingerprint', bytes, 'requests'],
    ['letter.text', bytes, 'waiting'],
    ['letter.by_hand_only', text, 'waiting'],
    ['letter.request_ref', bytes, 'waiting'],
  ];

  it.each(cases)('says that %s is damaged, and writes it again', async (place, value, part) => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      const record = recordOf(['alpha', 'bravo', 'charlie']);
      await rebuild(database, record);
      await rebuild(database, record, ben);
      const [before, ofBen] = [await repository.load(ann), await repository.load(ben)];
      const [table = '', column = ''] = place.split('.');
      const first = sql.raw(table === 'read_model' ? '' : `and request_ref <> 'alpha' limit 1`);
      database.db.run(
        sql`update ${sql.raw(table)} set ${sql.raw(column)} = ${value}
          where rowid = (select rowid from ${sql.raw(table)} where person_id = ${ann} ${first})`,
      );

      const damaged = await repository.load(ann);
      expect(damaged.damaged[part as keyof StoredRequests['damaged']]).toMatchObject([{ place }]);
      expect(JSON.stringify(damaged)).not.toContain(MARKER);
      expect(damaged.requests.length + (part === 'requests' ? 1 : 0)).toBeGreaterThanOrEqual(3);
      const list = await repository.list(ann);
      expect(list.requests.length).toBeGreaterThanOrEqual(2);
      const failure: unknown = await Promise.all([
        repository.listWaiting(ann),
        repository.find(ann, ref('bravo')),
        repository.find(ann, ref('charlie')),
      ]).catch((thrown: unknown) => thrown);
      expect(everythingIn(failure)).not.toContain(MARKER);

      const { result, logger } = await rebuild(database, record);
      expect(result).toMatchObject({ ok: true });
      expect(logger.entries).toMatchObject([{ level: 'warn', fields: { places: [place] } }]);
      expect(logger.contains(MARKER)).toBe(false);
      expect({ ...(await repository.load(ann)), version: before.version }).toStrictEqual(before);
      expect(await repository.load(ben)).toStrictEqual(ofBen);
    });
  });

  it('goes on when the number of changes is damaged', async () => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await rebuild(database, recordOf(['alpha']));
      database.db.run(sql`update read_model set version = ${bytes}`);
      const { version } = await repository.load(ann);
      expect((await rebuild(database, recordOf(['alpha', 'bravo']))).result.ok).toBe(true);
      expect(await repository.save(ann, version, changes({ removed: 'all' }))).toBe(false);
      expect((await repository.list(ann)).requests).toHaveLength(2);
    });
  });

  it('keeps a letter that went, and those after it, when its number is damaged', async () => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await repository.addSent(ann, [went('alpha', { text: '1' }), went('alpha', { text: '2' })]);
      database.db.run(sql`update letter set number = ${text} where number = 1`);
      await repository.addSent(ann, [went('alpha', { text: '3' })]);
      expect((await repository.load(ann)).sent.map((each) => each.text).sort()).toEqual([
        '1',
        '2',
        '3',
      ]);
      const numbers = database.db.all(
        sql`select number from letter where typeof(number) = 'integer'`,
      );
      expect(numbers).toEqual([{ number: 2 }, { number: 3 }]);
    });
  });
});

describe('[read-model] a process of the app that is killed while it rebuilds', () => {
  it('leaves all of the old rows or all of the new ones', { timeout: 60_000 }, async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const open = async (): Promise<SqliteAppDatabase> => openSqlite({ path, ...APP });
      const first = await open();
      await seedPeople(first, CONTRACT_PEOPLE);
      await first.close();
      for (const wait of [0, 5, 11, 23, 41]) {
        const child = fork(
          fileURLToPath(new URL('./rebuild-in-own-process.ts', import.meta.url)),
          [path, ann],
          { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
        );
        try {
          await once(child, 'message');
          // Not the same moment each time. What is checked holds for any.
          await new Promise((resolve) => setTimeout(resolve, wait));
        } finally {
          const gone = once(child, 'exit');
          child.kill('SIGKILL');
          await gone;
        }
        const database = await open();
        const stored = await createRequestRepository(database).load(ann);
        await database.close();
        expect(stored.requests).toHaveLength(500);
        // Each rebuild writes its own number everywhere.
        const numbers = new Set([
          ...stored.requests.map(({ lastEvent }) => lastEvent),
          ...stored.waiting.map(({ text: written }) => written),
          stored.fingerprint,
        ]);
        expect(numbers.size).toBe(1);
      }
    });
  });
});
