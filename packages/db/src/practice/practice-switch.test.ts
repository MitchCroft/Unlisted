import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { inspect } from 'node:util';
import { asAccountId, asAuditEntryId, asPersonId, type AuditEntry } from '@unlisted/core';
import {
  FakeAccountData,
  FakeClock,
  FakeJobRepository,
  FakePracticeSwitch,
  RecordingLogger,
} from '@unlisted/testing';
import { sql, type SQL } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import * as everythingOfThePackage from '../index.js';
import { createJobRepository } from '../jobs/index.js';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import { openDatabase, type SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { seedPeople, testDatabases } from '../requests/test-support.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  START,
  connectPglite,
  keepFirstMigrations,
  ownWords,
  readJournal,
  seedOldAccounts,
  seedOldPeople,
  seedPerson,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createPracticeSwitch } from './index.js';
import { switchedOnWhileClaimed } from './two-processes-test-support.js';
import {
  ROUND,
  describePracticeSwitchContract,
  practiceEntry,
  signedIn,
  type PracticeHarness,
} from './practice-switch-contract.js';
import { aJob, addJob, ann, claimNow, owner } from './test-support.js';

const clock = new FakeClock(START);

const withSession = async (harness: PracticeHarness): Promise<PracticeHarness> => {
  await harness.signIn('somebody');
  return harness;
};

describePracticeSwitchContract('FakePracticeSwitch', () => {
  const clock = new FakeClock(START);
  const data = new FakeAccountData(clock);
  const jobs = new FakeJobRepository();
  return withSession({
    practice: new FakePracticeSwitch(data, jobs),
    jobs,
    clock,
    signIn: (tokenHash) => {
      const at = clock.now();
      data.sessions.set(tokenHash, {
        ...{ tokenHash, accountId: owner, method: 'local', startedAt: at, lastSeenAt: at },
      });
      return Promise.resolve();
    },
    countSessions: () => Promise.resolve(data.sessions.size),
    entries: () =>
      Promise.resolve(data.entries.map((entry) => ({ occurredAt: clock.now(), ...entry }))),
    close: () => Promise.resolve(),
  });
});

/** Everything that the two databases have in common, so the SQLite types describe the Postgres ones too. */
type TestDatabase = SqliteAppDatabase;

async function harnessOn(open: () => Promise<TestDatabase>): Promise<PracticeHarness> {
  const database = await open();
  const { db, schema } = database;
  await seedPeople(database, [[ann, owner]]);
  const clock = new FakeClock(START);
  return withSession({
    clock,
    practice: createPracticeSwitch(database, clock),
    jobs: createJobRepository(database),
    signIn: async (tokenHash) => {
      await db.insert(schema.session).values({
        ...{ tokenHash, accountId: owner, method: 'local', startedAt: START, lastSeenAt: START },
      });
    },
    countSessions: async () => (await db.select().from(schema.session)).length,
    entries: async () =>
      (await db.select().from(schema.auditEvent)).map(
        ({ id, personId, accountId, ...row }): AuditEntry => ({
          ...row,
          id: asAuditEntryId(id),
          personId: personId === null ? undefined : asPersonId(personId),
          accountId: accountId === null ? undefined : asAccountId(accountId),
        }),
      ),
    close: database.close,
  });
}

const databases = testDatabases();
for (const [name, open] of databases) {
  describePracticeSwitchContract(name, () => harnessOn(open));
}

const run = async (database: TestDatabase, statement: SQL): Promise<void> => {
  if ((database.dialect as Dialect) === 'sqlite') database.db.run(statement);
  else await (database.db as unknown as PostgresDatabase).execute(statement);
};
const timeOf = ({ dialect }: TestDatabase, at: Date): SQL =>
  (dialect as Dialect) === 'sqlite' ? sql`${at.getTime()}` : sql`${at.toISOString()}::timestamptz`;
type Values = Readonly<Record<string, unknown>>;
const put = (database: TestDatabase, side: string, more: Values = {}) => {
  const { id = 1, round = ROUND, since = timeOf(database, START) } = more;
  return run(
    database,
    sql`insert into practice_mode (id, round, since, side) values (${id}, ${round}, ${since}, ${side})`,
  );
};

/** As in a damaged database, or after another program changed it. */
const allowAnyRow = async (database: TestDatabase): Promise<void> => {
  if ((database.dialect as Dialect) === 'sqlite') {
    await run(database, sql`pragma ignore_check_constraints = on`);
    return;
  }
  for (const name of ['one_row', 'side']) {
    const check = sql.identifier(`practice_mode_${name}_check`);
    await run(database, sql`alter table practice_mode drop constraint ${check}`);
  }
};

describe.each(databases)('[practice-mode] what the database says, on %s', (_name, open) => {
  const withDatabase = async (work: (database: TestDatabase) => Promise<void>): Promise<void> => {
    const database = await open();
    try {
      await seedPeople(database, [[ann, owner]]);
      await work(database);
    } finally {
      await database.close();
    }
  };

  it('tells a copy from the real database, and lets no job of the real one start there', async () => {
    await withDatabase(async (database) => {
      const practice = createPracticeSwitch(database, clock);
      await addJob(createJobRepository(database));
      await put(database, 'copy');
      expect(await practice.read()).toEqual({ is: 'copy', round: ROUND, since: START });
      expect(await claimNow(createJobRepository(database))).toBeUndefined();
      expect(await practice.switchOn(ROUND, practiceEntry('practice-mode-on'))).toBe('on-already');
      // It would look like the real one without its row.
      const off = practiceEntry('practice-mode-off');
      expect(await practice.switchOff(ROUND, off, [])).toBeUndefined();
      expect(await practice.read()).toMatchObject({ is: 'copy' });
    });
  });

  it('has one row at most, and no other word in it', async () => {
    await withDatabase(async (database) => {
      await put(database, 'real');
      const practice = createPracticeSwitch(database, clock);
      expect(await practice.read()).toMatchObject({ is: 'on' });
      await expect(put(database, 'real', { id: 2 })).rejects.toThrow();
      await expect(put(database, 'copy')).rejects.toThrow();
      await run(database, sql`delete from practice_mode`);
      await expect(put(database, 'off')).rejects.toThrow();
    });
  });

  it('lets no job start while there is any row, whatever its number and whatever is in it', async () => {
    await withDatabase(async (database) => {
      const jobs = createJobRepository(database);
      const practice = createPracticeSwitch(database, clock);
      await addJob(jobs);
      await allowAnyRow(database);
      const rows: readonly [string, readonly (readonly [string, Values])[]][] = [
        ['another number', [['real', { id: 2 }]]],
        ['no number that the app gives', [['copy', { id: -7 }]]],
        // The first one alone would look as it should.
        [
          'two rows',
          [
            ['real', {}],
            ['real', { id: 2 }],
          ],
        ],
        [
          'two rows with other numbers',
          [
            ['copy', { id: 2 }],
            ['real', { id: 3 }],
          ],
        ],
        ['a damaged row', [['marker-5f1c', { round: '' }]]],
        ['a damaged row with another number', [['marker-5f1c', { id: 2, round: '' }]]],
      ];
      for (const [what, together] of rows) {
        for (const [side, more] of together) await put(database, side, more);
        expect(await jobs.tryToSave([]), what).toBe(false);
        expect(await claimNow(jobs), what).toBeUndefined();
        const answer = await practice.read().catch((thrown: unknown) => thrown);
        expect(answer, what).not.toMatchObject({ is: 'off' });
        if (together.length > 1) {
          expect(answer, what).toMatchObject(ownWords('PRACTICE-02', 'more than one row'));
        }
        await run(database, sql`delete from practice_mode`);
      }
      expect(await claimNow(jobs)).toBe(aJob.id);
    });
  });

  it('goes off without any sign-in when nobody can tell since when it was on', async () => {
    await withDatabase(async (database) => {
      const isSqlite = (database.dialect as Dialect) === 'sqlite';
      const since = isSqlite ? 'marker-5f1c' : sql`'infinity'::timestamptz`;
      await put(database, 'real', { since });
      const practice = createPracticeSwitch(database, clock);
      const off = practiceEntry('practice-mode-off');
      const signIns = [signedIn('own', { occurredAt: START })];
      expect(await practice.switchOff(ROUND, off, signIns)).toEqual({ leftOut: 1 });
      expect(await practice.read()).toEqual({ is: 'off' });
    });
  });

  it('does not guess when the row is damaged or the table is gone, and repeats nothing of it', async () => {
    await withDatabase(async (database) => {
      const isSqlite = (database.dialect as Dialect) === 'sqlite';
      const jobs = createJobRepository(database);
      const practice = createPracticeSwitch(database, clock);
      await addJob(jobs);
      await allowAnyRow(database);
      const damaged: readonly [string, string, Values][] = [
        ['practice_mode.round', 'real', { round: 'marker-5f1c' }],
        ['practice_mode.round', 'copy', { round: '' }],
        ['practice_mode.side', 'marker-5f1c', {}],
        [
          'practice_mode.since',
          'real',
          { since: isSqlite ? 'marker-5f1c' : sql`'infinity'::timestamptz` },
        ],
      ];
      for (const [place, side, more] of damaged) {
        await put(database, side, more);
        const error: unknown = await practice.read().catch((thrown: unknown) => thrown);
        expect(error, place).toMatchObject(ownWords('PRACTICE-02', place));
        expect(inspect(error, { depth: 5 })).not.toContain('marker-5f1c');
        expect(await claimNow(jobs), place).toBeUndefined();
        await run(database, sql`delete from practice_mode`);
      }
      await run(database, sql`drop table practice_mode`);
      await expect(practice.read()).rejects.toThrow();
      await expect(claimNow(jobs)).rejects.toThrow();
      expect(await jobs.find(ann, aJob.id)).toMatchObject({ state: 'queued' });
    });
  });
});

const server = sharedPostgres();
type Open = (migrationsFolder?: string) => Promise<TestDatabase>;
const sqliteIn = (folder: string): Promise<Open> =>
  Promise.resolve((migrationsFolder = migrationsFolderFor('sqlite')) =>
    openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
  );
const postgresIn = async (): Promise<Open> => {
  const client = await server();
  return async (migrationsFolder = migrationsFolderFor('postgres')) => {
    const options = { ...APP, migrationsFolder, backup: () => Promise.resolve() };
    return (await preparePostgres(connectPglite(client), options)) as unknown as TestDatabase;
  };
};

describe.each([
  ['sqlite', sqliteIn],
  ['postgres', postgresIn],
] as const)(
  '[practice-mode] [migrations] a database from before practice mode, on %s',
  (dialect, databaseIn) => {
    it('is off after the upgrade, and its jobs go on. The older app does not take it back', async () => {
      await withTempFolder(async (folder) => {
        const { entries } = await readJournal(migrationsFolderFor(dialect));
        const older = join(folder, 'older-migrations');
        await cp(migrationsFolderFor(dialect), older, { recursive: true });
        await keepFirstMigrations(
          older,
          entries.findIndex(({ tag }) => tag.endsWith('_practice_mode')),
        );
        const openIt = await databaseIn(folder);
        const first = await openIt(older);
        await run(first, seedOldAccounts([owner], dialect));
        await run(first, seedOldPeople([seedPerson(ann, owner)]));
        await run(
          first,
          sql`insert into job (id, person_id, kind, state, requested_by, created_at)
        values (${aJob.id}, ${ann}, 'prepare', 'queued', ${owner}, ${timeOf(first, START)})`,
        );
        await first.close();

        const second = await openIt();
        expect(await createPracticeSwitch(second, clock).read()).toEqual({ is: 'off' });
        expect(await claimNow(createJobRepository(second))).toBe(aJob.id);
        const { backupFile } = second;
        await second.close();

        // So an older app, which does not know the switch, sends nothing while it is on.
        await expect(openIt(older)).rejects.toMatchObject({ problemCode: 'START-16' });
        if (backupFile === undefined) return;
        const copy = join(folder, 'put-back.db');
        await cp(backupFile, copy);
        await (await openSqlite({ path: copy, ...APP, migrationsFolder: older })).close();
      });
    });
  },
);

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('[practice-mode] two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('either start a job or switch practice mode on, when both happen at the same moment', async () => {
    expect.hasAssertions();
    await withTempFolder(async (folder) => {
      const url = `sqlite:${join(folder, 'unlisted.db')}`;
      const database = await openDatabase({ ...APP, url, logger: new RecordingLogger() });
      try {
        await switchedOnWhileClaimed(
          database,
          fork(fileURLToPath(new URL('./claim-in-own-process.ts', import.meta.url)), [url], {
            execArgv: ['--import', 'tsx'],
            stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
          }),
        );
      } finally {
        await database.close();
      }
    });
  });
});

describe('[practice-mode] the package of the database', () => {
  it('gives away only the look at the switch, and not the switch', () => {
    const names = Object.keys(everythingOfThePackage).filter((name) => /practice/i.test(name));
    expect(names).toEqual(['createPracticeLook']);
  });

  it('cannot switch with what it gives away', async () => {
    for (const [, open] of databases) {
      const database = await open();
      const look = everythingOfThePackage.createPracticeLook(database);
      expect(await look.read()).toEqual({ is: 'off' });
      expect(look).not.toHaveProperty('switchOn');
      expect(look).not.toHaveProperty('switchOff');
      await database.close();
    }
  });
});
