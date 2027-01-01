import { fork, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { UnreadableSendingError } from '@unlisted/core';
import { eq, sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { createJobRepository } from '../jobs/index.js';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { changes, letter, storedOf, went } from '../requests/request-repository-contract.js';
import { createRequestRepository } from '../requests/index.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  readJournal,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createSendingRepository } from './index.js';
import {
  FIRST,
  SENDING_PEOPLE,
  TO_SEND,
  VERSION,
  WAITING,
  ann,
  approvalOf,
  approvedEntry,
  beginOf,
  endedWith,
  jobOf,
  send,
} from './sending-repository-contract.js';

/** What a process says next. Fails when it ends without a word, so that nothing waits for it for good. */
async function saidBy(child: ChildProcess): Promise<unknown> {
  const done = new AbortController();
  const { signal } = done;
  const ended = async (): Promise<never> => {
    // Not 'exit', which can come before the last message does.
    if (child.connected) await once(child, 'disconnect', { signal });
    throw new Error('A process ended without a word');
  };
  try {
    return await Promise.race([
      once(child, 'message', { signal }).then(([message]: unknown[]) => message),
      ended(),
    ]);
  } finally {
    done.abort();
  }
}

/** What the shared contract suite cannot check, because it depends on how sends are stored. */

/** Two people with letters that wait. */
async function withLetters(database: SqliteAppDatabase): Promise<string> {
  await seedPeople(database, SENDING_PEOPLE);
  await database.db.update(database.schema.person).set({ profileVersion: VERSION });
  const requests = createRequestRepository(database);
  await requests.save(ann, '', changes({ waiting: WAITING }));
  return (await storedOf(requests, ann)).lettersVersion;
}

describe('[review-approve] several processes on one SQLite file', () => {
  it('approve once at the same moment, and a send that is killed leaves its letters open', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const first = await openSqlite({ path, ...APP });
      const version = await withLetters(first);
      await first.close();

      const numbers = [1, 2, 3, 4];
      const children = numbers.map((number) =>
        fork(
          fileURLToPath(new URL('./send-in-own-process.ts', import.meta.url)),
          [path, String(number), version],
          { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
        ),
      );
      try {
        expect(await Promise.all(children.map(saidBy))).toEqual(numbers.map(() => 'ready'));
        const said = children.map(saidBy);
        for (const child of children) child.send('go');
        const results = await Promise.all(said);
        const counted = results.filter((each) => JSON.stringify(each).includes('"approved"'));
        expect(counted).toEqual([{ result: 'approved', entries: 1 }]);
        expect(JSON.stringify(results).match(/on-their-way/g)).toHaveLength(3);
      } finally {
        await Promise.all(
          children.map(async (child) => {
            if (child.exitCode !== null || child.signalCode !== null) return;
            const gone = once(child, 'exit');
            child.kill('SIGKILL');
            await gone;
          }),
        );
      }

      const database = await openSqlite({ path, ...APP });
      try {
        const sendings = createSendingRepository(database, APP.clock);
        expect(await sendings.listInDoubt(ann)).toHaveLength(TO_SEND.length);
        const { lettersVersion } = await storedOf(createRequestRepository(database), ann);
        const again = async (): Promise<string> =>
          (await sendings.approve(approvalOf(9, lettersVersion), jobOf(9), approvedEntry())).result;
        // Nobody has said yet that the job is gone.
        expect(await again()).toBe('on-their-way');
        const jobs = createJobRepository(database);
        const [running] = await jobs.listRunning();
        if (running === undefined) throw new Error('No job was running');
        expect(await jobs.failAbandoned(running, APP.clock.now(), 'cut-off')).toBe(true);
        expect(await again()).toBe('open-question');
      } finally {
        await database.close();
      }
    });
  }, 60_000);
});

describe('[review-approve] waiting for a process', () => {
  const start = (code: string): ChildProcess =>
    spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });

  it('fails when that process fails, whether it says something first or not', async () => {
    const silent = start('process.exit(3)');
    await expect(saidBy(silent)).rejects.toThrow('without a word');
    await expect(saidBy(silent)).rejects.toThrow('without a word');
    const talks = start("process.on('message', () => process.exit(4)); process.send('ready')");
    expect(await saidBy(talks)).toBe('ready');
    const next = saidBy(talks);
    talks.send('go');
    await expect(next).rejects.toThrow('without a word');
  });
});

describe.each(testDatabases())('[review-approve] sends stored in %s', (name, open) => {
  it('are unfinished once for a person, whatever writes to the database', async () => {
    const database = await open();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      await sendings.approve(approvalOf(1, version), jobOf(1), approvedEntry());
      const { db, schema } = database;
      const [row] = await db.select().from(schema.sending);
      if (row === undefined) throw new Error('Nothing was saved');
      const second = async (): Promise<unknown> =>
        db.insert(schema.sending).values({ ...row, id: send(2), number: 2 });
      await expect(second()).rejects.toThrow();
    } finally {
      await database.close();
    }
  });

  it('need a yes for every letter when nobody can read which one was marked as sent by hand', async () => {
    const database = await open();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      const jobs = createJobRepository(database);
      const about = { action: 'mark-sent', letters: [FIRST.ref] } as const;
      expect(await sendings.act(ann, about, jobOf(1))).toBe('queued');
      const { db, schema } = database;
      // Postgres keeps only what is JSON, and that can still be something else.
      const damaged = name === 'SQLite' ? sql`'marker'` : sql`'"marker"'`;
      await db.update(schema.job).set({ arguments: damaged });
      const press = async (said?: Parameters<typeof sendings.approve>[3]) =>
        sendings.approve(approvalOf(2, version), jobOf(2), approvedEntry(), said);
      expect(await press()).toEqual({ result: 'still-telling' });
      await jobs.claimNext({ mark: 'mark', startedAt: APP.clock.now(), except: [] }).catch(() => 0);
      const [running] = await jobs.listRunning();
      if (running === undefined) throw new Error('No job was running');
      expect(await jobs.failAbandoned(running, APP.clock.now(), 'cut-off')).toBe(true);
      expect(await sendings.listUndone(ann)).toEqual([
        { jobId: jobOf(1).id, action: 'mark-sent', letter: undefined },
      ]);
      expect(await press()).toEqual({ result: 'look-again' });
      expect(await press({ undoneShown: [jobOf(1).id] })).toMatchObject({
        result: 'may-arrive-twice',
        letters: TO_SEND.map(({ ref }) => ({ ref })),
      });
    } finally {
      await database.close();
    }
  });

  it('keep the text of a letter only as long as nobody knows what became of it', async () => {
    const database = await open();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      const jobs = createJobRepository(database);
      await sendings.approve(approvalOf(1, version), jobOf(1), approvedEntry());
      const { db, schema } = database;
      const texts = async (): Promise<(string | null)[]> =>
        (await db.select().from(schema.sendingLetter).orderBy(schema.sendingLetter.number)).map(
          ({ text }) => text,
        );
      expect(await texts()).toEqual([null, null, null, null, null]);
      await jobs.claimNext({ mark: 'mark', startedAt: APP.clock.now(), except: [] });
      await sendings.begin(ann, send(1), await beginOf(sendings, 1));
      expect(await texts()).toEqual([...TO_SEND.map(({ text }) => text), null, null]);
      const end = endedWith([
        [FIRST, 'open'],
        [TO_SEND[1] ?? FIRST, 'went'],
      ]);
      await sendings.end(ann, send(1), end, []);
      expect(await texts()).toEqual([FIRST.text, null, null, null, null]);
    } finally {
      await database.close();
    }
  });

  it('do not begin when a letter was replaced after somebody looked', async () => {
    const database = await open();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      await sendings.approve(approvalOf(1, version), jobOf(1), approvedEntry());
      const claim = { mark: 'mark', startedAt: APP.clock.now(), except: [] };
      await createJobRepository(database).claimNext(claim);
      const begin = await beginOf(sendings, 1);
      const { db, schema } = database;
      const { fingerprint, number } = schema.sendingLetter;
      const set = async (value: string): Promise<void> => {
        await db.update(schema.sendingLetter).set({ fingerprint: value }).where(eq(number, 2));
      };
      const [second] = await db
        .select({ fingerprint })
        .from(schema.sendingLetter)
        .where(eq(number, 2));
      await set('another');
      expect(await sendings.begin(ann, send(1), begin)).toBe(false);
      expect(await sendings.listInDoubt(ann)).toEqual([]);
      await set(second?.fingerprint ?? '');
      expect(await sendings.begin(ann, send(1), begin)).toBe(true);
    } finally {
      await database.close();
    }
  });

  it('cannot be begun, or seem ended, without everything that belongs to it', async () => {
    const database = await open();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      await sendings.approve(approvalOf(1, version), jobOf(1), approvedEntry());
      const { db, schema } = database;
      await db.update(schema.sending).set({ endedAt: APP.clock.now() });
      const error: unknown = await sendings.findLast(ann).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(UnreadableSendingError);
      expect(error).toMatchObject({ place: 'sending.may_have_gone' });
    } finally {
      await database.close();
    }
  });
});

describe('[review-approve] a damaged SQLite file', () => {
  it('names the place and never the value, and lets nobody count what was tried', async () => {
    const database = await openTestSqlite();
    try {
      const version = await withLetters(database);
      const sendings = createSendingRepository(database, APP.clock);
      await sendings.approve(approvalOf(1, version), jobOf(1), approvedEntry());
      const { db, schema } = database;
      const MARKER = 'marker-of-something-personal';
      await db
        .update(schema.sending)
        .set({ beganAt: APP.clock.now(), tries: sql`${MARKER}` })
        .where(eq(schema.sending.id, send(1)));
      for (const read of [
        () => sendings.findLast(ann),
        () => sendings.listTries(ann, new Date(0)),
      ]) {
        const error: unknown = await read().catch((reason: unknown) => reason);
        expect(error).toMatchObject({ place: 'sending.tries' });
        expect(inspect(error, { depth: Infinity, showHidden: true })).not.toContain(MARKER);
      }
    } finally {
      await database.close();
    }
  });
});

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

async function run(database: SqliteAppDatabase, dialect: Dialect, statement: SQL): Promise<void> {
  if (dialect === 'sqlite') database.db.run(statement);
  else await (database.db as unknown as PostgresDatabase).execute(statement);
}

/** The migration that adds what this file is about. */
const { entries } = await readJournal(migrationsFolderFor('sqlite'));
const ADDED = entries.findIndex(({ tag }) => tag.endsWith('_approvals_and_sends'));

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)(
  '[migrations] stored letters from before this version, on %s',
  (dialect, databaseIn) => {
    it('are kept after an upgrade, and can be approved without another look at the record', async () => {
      await withTempFolder(async (folder) => {
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(older, ADDED);
        const openIt = await databaseIn(folder);
        const first = await openIt(older);
        // With the columns that there were then.
        const { db, schema } = first;
        await db
          .insert(schema.account)
          .values(seedAccounts([...new Set(SENDING_PEOPLE.map(([, id]) => id))]));
        for (const [id, owner] of SENDING_PEOPLE) {
          await run(
            first,
            dialect,
            sql`insert into person (id, owner_account_id, display_name, review_mode, status, profile_version)
            values (${id}, ${owner}, ${id}, 'every_batch', 'active', ${VERSION})`,
          );
        }
        const [waiting, sent] = [letter('req-00000001'), went('req-00000002')];
        await run(
          first,
          dialect,
          sql`insert into letter (person_id, status, number, request_ref, kind, broker_name, recipient, subject, text)
          values (${ann}, 'waiting', 1, ${waiting.ref}, ${waiting.kind}, ${waiting.brokerName}, ${waiting.to}, ${waiting.subject}, ${waiting.text}),
            (${ann}, 'sent', 1, ${sent.ref}, ${sent.kind}, ${sent.brokerName}, null, null, ${sent.text})`,
        );
        await run(
          first,
          dialect,
          sql`insert into read_model (person_id, version, fingerprint) values (${ann}, 7, 'left:abc')`,
        );
        await first.close();

        const database = await openIt();
        try {
          const stored = await storedOf(createRequestRepository(database), ann);
          expect(stored).toMatchObject({
            waiting: [waiting],
            sent: [sent],
            mark: { kind: 'left', fingerprint: 'abc' },
          });
          const letters = approvalOf(1, '').letters.slice(0, 1);
          const approval = approvalOf(1, stored.lettersVersion, { letters });
          const sendings = createSendingRepository(database, APP.clock);
          expect(await sendings.approve(approval, jobOf(1), approvedEntry())).toEqual({
            result: 'approved',
          });
        } finally {
          await database.close();
        }
      });
    });
  },
);
