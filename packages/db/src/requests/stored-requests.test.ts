import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import {
  RequestReadModel,
  asRequestRef,
  isKeptBack,
  type StoredRequests,
  type UpstreamRecord,
} from '@unlisted/core';
import { FakeClock, RecordingLogger, nothingInDoubt, noJobsKnown } from '@unlisted/testing';
import Database from 'better-sqlite3';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import type { SqliteAppDatabase } from '../open-database.js';
import { openSqlite } from '../sqlite.js';
import { APP, START, openTestSqlite, withTempFolder } from '../test-support.js';
import { createRequestRepository } from './index.js';
import { keptBackRow } from './kept-back-row.js';
import {
  CONTRACT_PEOPLE,
  ann,
  ben,
  changes,
  letter,
  request,
  storedOf,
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
    jobs: noJobsKnown,
    sendings: nothingInDoubt,
    gateway: { readRecord: () => Promise.resolve(record) },
    repository: createRequestRepository(database),
    clock: new FakeClock(START),
    logger,
  });
  return { result: await model.rebuild(person), logger };
}

/** What `recordOf` says of its first request, by which an older copy is told. */
const SAVED = { sentAt: new Date(0), log: ['Letter written.', 'Please delete my data.'] };

/** Calls this with each query just before it runs. */
function beforeEachQuery({ db }: SqliteAppDatabase, call: (query: string) => void): void {
  const { $client } = db as typeof db & { readonly $client: Database.Database };
  const prepare = $client.prepare.bind($client);
  vi.spyOn($client, 'prepare').mockImplementation((query) => {
    call(query);
    return prepare(query);
  });
}

const PRINTS = { name: 'a', addresses: 'b', where: 'c', place: 'd', law: 'e' };

describe.each(testDatabases())('[read-model] requests stored in %s', (name, open) => {
  it('stay as they were when a save fails halfway, and the error tells nothing about them', async () => {
    await withPeople(open, async (database) => {
      const repository = createRequestRepository(database);
      const some = {
        changed: [request('alpha')],
        waiting: [letter('alpha')],
        sent: [went('alpha')],
      };
      await repository.save(ann, '', changes(some));
      const before = await storedOf(repository, ann);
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
      expect(await storedOf(repository, ann)).toStrictEqual(before);
    });
  });

  it('can hold whatever characters a mail has, once they were read', async () => {
    await withPeople(open, async (database) => {
      const odd = `${MARKER} \u0000 \ud800 \u0007 \r\n 😀`;
      const { result } = await rebuild(database, recordOf(['alpha', 'bravo'], odd));
      expect(result).toMatchObject({ ok: true });
      const { result: again } = await rebuild(database, recordOf(['alpha', 'bravo'], odd));
      expect(again).toMatchObject({ ok: true });
      const stored = await storedOf(createRequestRepository(database), ann);
      expect(stored.sent.map(({ text }) => text)).toEqual([
        `${MARKER} \ufffd \ufffd \u0007 \r\n 😀`,
      ]);
    });
  });

  it.each([
    ['no object', 5],
    ['without the details of now', { texts: [] }],
    ['without one of the details of now', { now: { ...PRINTS, place: undefined }, texts: [] }],
    ['with a text that is none', { now: PRINTS, texts: [5] }],
    [
      'with odd details of a text',
      { now: PRINTS, texts: [{ what: 'form', text: 'b', with: { name: 5 } }] },
    ],
    ['with a subject that is none', { now: PRINTS, texts: [], subject: 5 }],
    [
      'with odd details of the subject',
      { now: PRINTS, texts: [], subject: { text: 'b', with: { name: 5 } } },
    ],
    [
      'with something odd that was set aside',
      { now: PRINTS, texts: [], setAside: { line: 1, what: 'made-up', at: '2026-12-20' } },
    ],
  ])(
    'say as much as nothing of the details of their texts when these are %s',
    async (_case, details) => {
      await withPeople(open, async (database) => {
        const { db, schema } = database;
        await rebuild(database, recordOf(['alpha']));
        const set = async (stored: unknown) => {
          await db
            .update(schema.requestView)
            .set({ details: sql.raw(`'${JSON.stringify(stored)}'`) });
          return await storedOf(createRequestRepository(database), ann);
        };
        expect((await set({ now: PRINTS, texts: [] })).requests[0]).toHaveProperty('details');
        const stored = await set(details);
        expect(stored.damaged.requests).toEqual([]);
        expect(stored.requests).toHaveLength(1);
        expect(stored.requests[0]).not.toHaveProperty('details');
      });
    },
  );

  it.each([
    ['a history that is no list', { log: sql`'{"marker": 5}'` }, 'request_view.log'],
    ['a history that is no text', { log: sql`'[5]'` }, 'request_view.log'],
    [
      'a letter that did not go, without a time',
      { notSent: sql`'{"line": 1, "at": "marker"}'` },
      'request_view.not_sent',
    ],
    [
      'a letter that did not go, without its text',
      { notSent: sql`'{"line": 1, "at": "2026-12-20T09:00:00.000Z", "letter": {"to": "marker"}}'` },
      'request_view.not_sent',
    ],
    ['a way that the app does not know', { via: sql`'marker'` }, 'request_view.via'],
    ['an answer that the app does not know', { answer: sql`'toString'` }, 'request_view.answer'],
  ])('say where %s is, and are written again', async (_case, damage, place) => {
    // The history is one of the values that an older copy is told by.
    const saved = 'log' in damage ? {} : { saved: SAVED };
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      const repository = createRequestRepository(database);
      const record = recordOf(['alpha', 'bravo']);
      await rebuild(database, record);
      const before = await storedOf(repository, ann);
      await db
        .update(schema.requestView)
        .set(damage)
        .where(sql`request_ref = 'alpha'`);
      expect((await storedOf(repository, ann)).damaged.requests).toEqual([
        { ref: 'alpha', place, went: true, ...saved },
      ]);
      const { logger } = await rebuild(database, record);
      expect(logger.entries).toMatchObject([{ fields: { places: [place] } }]);
      expect({ ...(await storedOf(repository, ann)), version: before.version }).toStrictEqual(
        before,
      );
    });
  });

  it.each([
    ['reference', { requestRef: 'alhpa' }],
    ['time', { sentAt: new Date(1_000) }],
    ['line of history', { log: ['Letter written.', 'Please delete my dada.'] }],
    ['number that shows damage', { checksum: 'other' }],
  ])(
    'are written again when a %s is another one but looks right, also after a job',
    async (_case, damage) => {
      await withPeople(open, async (database) => {
        const { db, schema } = database;
        const repository = createRequestRepository(database);
        const record = recordOf(['alpha', 'bravo']);
        await rebuild(database, record);
        await db
          .update(schema.requestView)
          .set(damage)
          .where(sql`request_ref = 'alpha'`);
        const place = 'request_view.checksum';
        expect((await storedOf(repository, ann)).damaged.requests).toEqual([
          { ref: 'requestRef' in damage ? damage.requestRef : 'alpha', place, went: true },
        ]);

        const requests = record.requests.map((each) => ({
          ...each,
          log: [...each.log, 'A reply.'],
        }));
        const { result, logger } = await rebuild(database, { ...record, requests });
        expect(result).toMatchObject({ ok: true });
        expect(logger.entries).toMatchObject([{ level: 'warn', fields: { places: [place] } }]);
        expect(await storedOf(repository, ann)).toMatchObject({
          requests: requests.map(({ ref: name, log }) => ({ ref: name, log })),
          damaged: { requests: [] },
        });
      });
    },
  );

  it('are not all taken for damaged after an update, because the number that shows damage has a fixed form', async () => {
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      await rebuild(database, recordOf(['alpha', 'bravo']));
      const { requestRef, checksum } = schema.requestView;
      // The SHA-256 hash of ["alpha","1970-01-01T00:00:00.000Z",["Letter written.","Please delete my
      // data."]], and of the same with "bravo" and null. Do not write new ones here: `checksumOf` says why.
      expect(
        await db.select({ requestRef, checksum }).from(schema.requestView).orderBy(requestRef),
      ).toEqual([
        { requestRef: 'alpha', checksum: '4x6opBidQ_70U8hNa_oCelOQ1CdInMaiiBQNEmvKEXg' },
        { requestRef: 'bravo', checksum: 'vN1GLfhybhkwoL8jgVPhbS38TATfVVjfvRmD8MGhl6M' },
      ]);
    });
  });

  it.runIf(name === 'Postgres')(
    'are written again when a time is infinite, also of a request that did not go',
    async () => {
      await withPeople(open, async (database) => {
        const { db, schema } = database;
        const repository = createRequestRepository(database);
        const record = recordOf(['alpha', 'bravo']);
        for (const [damaged, column, place] of [
          ['bravo', 'sentAt', 'request_view.sent_at'],
          ['alpha', 'sentAt', 'request_view.sent_at'],
          ['bravo', 'dueAt', 'request_view.due_at'],
          ['bravo', 'remindedAt', 'request_view.reminded_at'],
          ['bravo', 'noticeDueAt', 'request_view.notice_due_at'],
        ] as const) {
          await rebuild(database, record);
          await db
            .update(schema.requestView)
            .set({ [column]: sql`'infinity'` })
            .where(eq(schema.requestView.requestRef, damaged));
          expect((await repository.list(ann)).damaged).toEqual([{ ref: damaged, place }]);
          const { result, logger } = await rebuild(database, record);
          expect(result).toMatchObject({ ok: true });
          expect(logger.entries).toMatchObject([{ level: 'warn', fields: { places: [place] } }]);
          expect(await repository.list(ann)).toMatchObject({ requests: [{}, {}], damaged: [] });
        }
        await db.update(schema.readModel).set({ readAt: sql`'infinity'` });
        expect(await repository.list(ann)).toMatchObject({
          readAt: undefined,
          damaged: [{ ref: undefined, place: 'read_model.read_at' }],
        });
        expect((await rebuild(database, record)).result).toMatchObject({ ok: true });
        await db.update(schema.letter).set({ sentAt: sql`'infinity'` });
        expect((await storedOf(repository, ann)).damaged.sent).toEqual([
          { ref: 'alpha', place: 'letter.sent_at' },
        ]);
      });
    },
  );

  it('do not let an older copy, or none, take their place when all are damaged', async () => {
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      const repository = createRequestRepository(database);
      const record = recordOf(['alpha', 'bravo']);
      await rebuild(database, record);
      await db.update(schema.requestView).set({ via: sql`'marker'` });
      const before = await storedOf(repository, ann);
      expect(before.damaged.requests).toHaveLength(2);

      const none = { fingerprint: undefined, requests: [], waiting: [], mailRead: [] };
      expect((await rebuild(database, none)).result).toEqual({ ok: false, problem: 'lost' });
      const older = recordOf(['bravo'], undefined, 'draft');
      expect((await rebuild(database, older)).result).toEqual({ ok: false, problem: 'older' });
      expect(await storedOf(repository, ann)).toStrictEqual(before);
      expect((await rebuild(database, record)).result).toMatchObject({ ok: true });
      expect(await repository.list(ann)).toMatchObject({ requests: [{}, {}], damaged: [] });
    });
  });

  it('are the subject of a problem of its own when the person is gone', async () => {
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      await db.delete(schema.person).where(eq(schema.person.id, ann));
      const { result, logger } = await rebuild(database, recordOf(['alpha']));
      expect(result).toEqual({ ok: false, problem: 'gone' });
      expect(logger.entries).toMatchObject([{ level: 'warn', fields: { personId: ann } }]);
    });
  });

  it('[dashboard] leave a complaint that was put away out when it cannot be read, and no other one', async () => {
    await withPeople(open, async (database) => {
      const { db, schema } = database;
      const repository = createRequestRepository(database);
      await repository.putAway(ann, asRequestRef('alpha'), 'the first');
      await repository.putAway(ann, asRequestRef('bravo'), 'another');
      // Postgres takes nothing but a text here. What the text says is for whoever asks.
      const damage = name === 'SQLite' ? sql`x'00'` : sql`''`;
      await db
        .update(schema.complaintPutAway)
        .set({ about: damage })
        .where(eq(schema.complaintPutAway.requestRef, 'alpha'));
      const left = await repository.listPutAway(ann);
      expect(left.get(asRequestRef('bravo'))).toBe('another');
      expect(left.get(asRequestRef('alpha'))).toBe(name === 'SQLite' ? undefined : '');
      await repository.putAway(ann, asRequestRef('alpha'), 'the second');
      expect((await repository.listPutAway(ann)).get(asRequestRef('alpha'))).toBe('the second');
    });
  });

  it('refuse every late save, whatever stands for the number of changes', async () => {
    await withPeople(open, async (database) => {
      const repository = createRequestRepository(database);
      await repository.save(ann, '', changes());
      // The largest one that Postgres takes. SQLite takes anything.
      const values =
        name === 'SQLite'
          ? ['2147483647', '9223372036854775807', '1e300', '9e999', '-9e999', '-7', `x'00'`, `'1'`]
          : ['2147483647', '-2147483648', '-7'];
      for (const value of values) {
        await database.db.update(database.schema.readModel).set({ version: sql.raw(value) });
        const damaged = await storedOf(repository, ann);
        const versions = [damaged.version];
        for (let times = 0; times < 3; times += 1) {
          const { version } = await storedOf(repository, ann);
          expect(await repository.save(ann, version, changes())).toBe(true);
          expect(await repository.save(ann, version, changes())).toBe(false);
          versions.push((await storedOf(repository, ann)).version);
        }
        expect(new Set(versions).size, value).toBe(4);
      }
    });
  });

  it.each([3, 4, 5, 1_999_999_999, 2_000_000_000, 2_147_483_647, -1])(
    '[sent-log] take every new letter, in order, also when one has the number %i',
    async (number) => {
      await withPeople(open, async (database) => {
        const { db, schema } = database;
        const repository = createRequestRepository(database);
        await repository.addSent(ann, [went('alpha', { text: '1' }), went('alpha', { text: '2' })]);
        await db.update(schema.letter).set({ number }).where(eq(schema.letter.text, '1'));
        const texts = ['3', '4', '5', '6', '7', '8'];
        for (const text of texts.slice(0, 4))
          await repository.addSent(ann, [went('alpha', { text })]);
        await repository.addSent(
          ann,
          texts.slice(4).map((text) => went('alpha', { text })),
        );
        const kept = (await storedOf(repository, ann)).sent.map(({ text }) => text);
        expect(kept).toHaveLength(8);
        expect(kept.filter((text) => text !== '1')).toEqual(['2', ...texts]);
      });
    },
  );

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
    ['read_model.read_at', text, 'record'],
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
      const [before, ofBen] = [await storedOf(repository, ann), await storedOf(repository, ben)];
      const [table = '', column = ''] = place.split('.');
      const first = sql.raw(table === 'read_model' ? '' : `and request_ref <> 'alpha' limit 1`);
      database.db.run(
        sql`update ${sql.raw(table)} set ${sql.raw(column)} = ${value}
          where rowid = (select rowid from ${sql.raw(table)} where person_id = ${ann} ${first})`,
      );

      const damaged = await storedOf(repository, ann);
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
      const after = await storedOf(repository, ann);
      const { version, lettersVersion } = before;
      expect({ ...after, version, lettersVersion }).toStrictEqual(before);
      // Letters that were written again are another list, and any other row is not.
      expect(after.lettersVersion === lettersVersion).toBe(part !== 'waiting');
      expect(await storedOf(repository, ben)).toStrictEqual(ofBen);
    });
  });

  it.each([
    ['broker_name', bytes],
    ['own_phone_company', text],
  ])('do not let an older copy take their place when %s is damaged', async (column, value) => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await rebuild(database, recordOf(['alpha', 'bravo']));
      database.db.run(
        sql`update request_view set ${sql.raw(column)} = ${value} where request_ref = 'alpha'`,
      );
      expect((await storedOf(repository, ann)).damaged.requests).toEqual([
        { ref: 'alpha', place: `request_view.${column}`, went: true, saved: SAVED },
      ]);
      const older = recordOf(['alpha', 'bravo'], undefined, 'draft');
      expect((await rebuild(database, older)).result).toEqual({ ok: false, problem: 'older' });
    });
  });

  it.each([
    ['went', 'alpha', bytes],
    ['went', 'alpha', sql.raw(`cast(x'616cff' as text)`)],
    ['did not go', 'bravo', sql.raw(`cast(x'616cff' as text)`)],
  ])('replaces a request that %s when its reference cannot be read', async (_what, name, value) => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      const record = recordOf(['alpha', 'bravo']);
      await rebuild(database, record);
      const before = await storedOf(repository, ann);
      database.db.run(
        sql`update request_view set request_ref = ${value} where request_ref = ${name}`,
      );
      const { result, logger } = await rebuild(database, record);
      expect(result).toMatchObject({ ok: true });
      expect(logger.entries).toMatchObject([{ level: 'warn' }]);
      expect({ ...(await storedOf(repository, ann)), version: before.version }).toStrictEqual(
        before,
      );
    });
  });

  it('is an older copy when it lacks what went and has a reference that cannot be read', async () => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await rebuild(database, recordOf(['alpha', 'bravo']));
      database.db.run(
        sql`update request_view set request_ref = ${bytes} where request_ref = 'alpha'`,
      );
      expect((await storedOf(repository, ann)).damaged.requests).toMatchObject([
        { ref: undefined, went: true },
      ]);
      const older = recordOf(['bravo'], undefined, 'draft');
      expect((await rebuild(database, older)).result).toEqual({ ok: false, problem: 'older' });
    });
  });

  it.each([
    ['whole list', /from "request_view" where .*person_id/],
    ['row beside a damaged one', /from "request_view" where rowid/],
  ])('does not take a disk that fails for damage while it reads the %s', async (_what, failing) => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await rebuild(database, recordOf(['alpha', 'bravo']));
      database.db.run(
        sql`update request_view set broker_name = ${bytes} where request_ref = 'alpha'`,
      );
      let failures = 0;
      beforeEachQuery(database, (query) => {
        if (failures > 0 || !failing.test(query)) return;
        failures += 1;
        throw new Database.SqliteError('disk I/O error', 'SQLITE_IOERR');
      });
      await expect(repository.load(ann)).rejects.toMatchObject({ code: 'SQLITE_IOERR' });
      expect(failures).toBe(1);
      expect((await repository.list(ann)).damaged).toHaveLength(1);
    });
  });

  it('goes on when the number of changes is damaged', async () => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await rebuild(database, recordOf(['alpha']));
      database.db.run(sql`update read_model set version = ${bytes}`);
      const { version } = await storedOf(repository, ann);
      expect((await rebuild(database, recordOf(['alpha', 'bravo']))).result.ok).toBe(true);
      expect(await repository.save(ann, version, changes({ removed: 'all' }))).toBe(false);
      expect((await repository.list(ann)).requests).toHaveLength(2);
    });
  });

  it.each(['request_ref', 'reason', 'since', 'checksum'])(
    '[review-approve] keeps a reminder back whose %s has a type that it cannot have',
    async (column) => {
      await withPeople(openTestSqlite, async (database) => {
        const repository = createRequestRepository(database);
        const alpha = ref('alpha');
        database.db
          .insert(database.schema.reminderKeptBack)
          .values(keptBackRow(ann, alpha, 'left-out', new Date(0)))
          .run();
        for (const value of [bytes, text]) {
          database.db.run(sql`update reminder_kept_back set ${sql.identifier(column)} = ${value}`);
          const kept = await repository.listKeptBack(ann);
          expect(isKeptBack(kept, { ref: alpha, followUp: 'reminder' })).toBe(true);
        }
      });
    },
  );

  it('keeps a letter that went, and those after it, when its number is damaged', async () => {
    await withPeople(openTestSqlite, async (database) => {
      const repository = createRequestRepository(database);
      await repository.addSent(ann, [went('alpha', { text: '1' }), went('alpha', { text: '2' })]);
      database.db.run(sql`update letter set number = ${text} where number = 1`);
      await repository.addSent(ann, [went('alpha', { text: '3' })]);
      expect((await storedOf(repository, ann)).sent.map((each) => each.text).sort()).toEqual([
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

describe('[read-model] two processes of the app on one SQLite file', () => {
  /** A connection for each. The second one never waits for the file, because both are in this process. */
  async function withTwo(
    run: (one: SqliteAppDatabase, two: Database.Database) => Promise<void>,
  ): Promise<void> {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const one = await openSqlite({ path, ...APP });
      const two = new Database(path, { timeout: 0 });
      try {
        await seedPeople(one, CONTRACT_PEOPLE);
        await run(one, two);
      } finally {
        two.close();
        await one.close();
      }
    });
  }

  it('do not write between what a save reads and what it writes', async () => {
    await withTwo(async (one, two) => {
      const repository = createRequestRepository(one);
      const others: string[] = [];
      beforeEachQuery(one, () => {
        try {
          two.exec('BEGIN IMMEDIATE; ROLLBACK');
          others.push('wrote');
        } catch (error) {
          others.push(String((error as { code?: unknown }).code));
        }
      });
      expect(await repository.save(ann, '', changes({ sent: [went('alpha')] }))).toBe(true);
      expect(await repository.addSent(ann, [went('alpha')])).toBe(true);
      expect(others.length).toBeGreaterThan(4);
      expect(new Set(others)).toEqual(new Set(['SQLITE_BUSY']));
    });
  });

  it('do not change what a read has not reached yet', async () => {
    await withTwo(async (one, two) => {
      const repository = createRequestRepository(one);
      await rebuild(one, recordOf(['alpha', 'bravo']));
      const change = two.transaction((mark: number) => {
        two.prepare('update request_view set last_event = ?').run(String(mark));
        two.prepare('update letter set text = ?').run(String(mark));
        two
          .prepare('update read_model set fingerprint = ?, read_at = ?')
          .run(`left:${String(mark)}`, mark);
      });
      change(0);
      let mark = 0;
      beforeEachQuery(one, () => {
        mark += 1;
        change(mark);
      });
      const stored = await storedOf(repository, ann);
      expect(mark).toBeGreaterThan(3);
      const marks = [
        stored.mark.kind === 'left' ? stored.mark.fingerprint : stored.mark.kind,
        String(stored.readAt?.getTime()),
        ...stored.requests.map(({ lastEvent }) => lastEvent),
        ...[...stored.waiting, ...stored.sent].map(({ text }) => text),
      ];
      expect(new Set(marks).size).toBe(1);

      const list = await repository.list(ann);
      expect(list.requests.map(({ lastEvent }) => lastEvent)).toEqual(
        list.requests.map(() => String(list.readAt?.getTime())),
      );
      const found = await repository.find(ann, ref('alpha'));
      expect(found?.sent).toMatchObject([{ text: found?.request.lastEvent }]);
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
        const stored = await storedOf(createRequestRepository(database), ann);
        await database.close();
        expect(stored.requests).toHaveLength(500);
        // Each rebuild writes its own number everywhere.
        const numbers = new Set([
          ...stored.requests.map(({ lastEvent }) => lastEvent),
          ...stored.waiting.map(({ text: written }) => written),
          String((stored.readAt?.getTime() ?? 0) - START.getTime()),
        ]);
        expect(numbers.size).toBe(1);
      }
    });
  });
});
