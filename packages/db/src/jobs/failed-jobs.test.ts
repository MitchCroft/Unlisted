import { cp } from 'node:fs/promises';
import { join } from 'node:path';
import {
  AccessService,
  Messages,
  asAccountId,
  asJobId,
  type Actor,
  type EventsParts,
  type JobFailure,
  type JobHandler,
  type JobRepository,
} from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { migrationsFolderFor, type Dialect } from '../migrations.js';
import { createEventRepository } from '../notifications/index.js';
import type { SqliteAppDatabase } from '../open-database.js';
import { preparePostgres, type PostgresDatabase } from '../postgres.js';
import { openSqlite } from '../sqlite.js';
import {
  APP,
  START,
  connectPglite,
  keepFirstMigrations,
  openTestSqlite,
  seedAccounts,
  sharedPostgres,
  withTempFolder,
} from '../test-support.js';
import { createJobRepository } from './index.js';
import {
  ann,
  ben,
  claimAs,
  eventsOf,
  owner,
  runnerOn,
  seedPeople,
  stateOf,
  waitingJob,
} from './test-support.js';

/** What becomes of a failed job in a real database, from its record to the message in the app. */

const emptyPostgres = sharedPostgres();
const helper = asAccountId('account-helper');
const as = (accountId: Actor['accountId']): Actor => ({ accountId, role: 'user' });

/** Opens the same database each time, with the migrations of this version of the app or an older one. */
type Open = (migrationsFolder?: string) => Promise<SqliteAppDatabase>;
const DIALECTS: readonly (readonly [Dialect, (folder: string) => Promise<Open>])[] = [
  [
    'sqlite',
    (folder) =>
      Promise.resolve((migrationsFolder = migrationsFolderFor('sqlite')) =>
        openSqlite({ path: join(folder, 'unlisted.db'), ...APP, migrationsFolder }),
      ),
  ],
  [
    'postgres',
    async () => {
      const client = await emptyPostgres();
      return async (migrationsFolder = migrationsFolderFor('postgres')) => {
        const options = { ...APP, migrationsFolder, backup: () => Promise.resolve() };
        // The two databases have the same tables, so the SQLite types describe the Postgres ones too.
        return (await preparePostgres(
          connectPglite(client),
          options,
        )) as unknown as SqliteAppDatabase;
      };
    },
  ],
];

const messagesOf = async (database: SqliteAppDatabase, accountId = owner) => {
  const page = await new Messages({
    repository: createEventRepository(database),
    access: new AccessService(database.accessRepository),
    clock: APP.clock,
    logger: new RecordingLogger(),
  }).list(as(accountId));
  return (page?.messages ?? []).map(({ personId, kind, payload }) => ({ personId, kind, payload }));
};
const failedFor = (personId: typeof ann, reason: string) => ({
  personId,
  kind: 'job_failed',
  payload: { reason },
});

const saysThatItFailed: JobHandler = {
  run: () => Promise.resolve({ outcome: 'failed', failure: 'upstream' }),
};
const LIMITS = { pollEveryMs: 5, beatEveryMs: 20 };

describe.each(DIALECTS)('[notify-dedup] a job that failed, on %s', (_name, databaseIn) => {
  async function withTwo(
    use: (one: SqliteAppDatabase, two: SqliteAppDatabase, jobs: JobRepository) => Promise<void>,
  ): Promise<void> {
    await withTempFolder(async (folder) => {
      const open = await databaseIn(folder);
      const [one, two] = [await open(), await open()];
      try {
        await seedPeople(one);
        await one.db.insert(one.schema.account).values(seedAccounts([helper]));
        await use(one, two, createJobRepository(one));
      } finally {
        await one.close();
        await two.close();
      }
    });
  }
  /** Until nobody has to be told any more. */
  const allTold = (jobs: JobRepository) =>
    expect.poll(() => jobs.listUntold(), { timeout: 20_000 }).toEqual([]);

  it('gives one message inside and one outside, with two processes on one database', async () => {
    await withTwo(async (one, two, jobs) => {
      const sent: string[] = [];
      const outside: EventsParts['outside'] = {
        send: ({ kind, personId }) => {
          sent.push(`${kind} ${personId}`);
        },
      };
      for (let round = 0; round < 6; round += 1) {
        await jobs.add(waitingJob(`ann-${String(round)}`, ann));
      }
      await jobs.add(waitingJob('ben-1', ben));
      const runners = [one, two].map((database) => {
        const events = eventsOf(database, new RecordingLogger(), outside);
        return runnerOn(database, saysThatItFailed, LIMITS, new RecordingLogger(), { events });
      });
      for (const runner of runners) runner.start();
      await expect.poll(() => sent.length, { timeout: 20_000 }).toBe(7);
      await allTold(jobs);
      for (const runner of runners) expect(await runner.stop()).toBe(true);
      const messages = await messagesOf(two);
      expect(messages.filter(({ personId }) => personId === ann)).toEqual(
        Array.from({ length: 6 }, () => failedFor(ann, 'upstream')),
      );
      expect(messages).toHaveLength(7);
      expect(sent).toHaveLength(7);
    });
  });

  it('[isolation-rule-6] leaves nothing of what a handler said in the database but a word from the list', async () => {
    await withTwo(async (one, _two, jobs) => {
      const text = 'marker: Dear Ann, ann@example.org';
      await jobs.add(waitingJob('job-1', ann));
      await jobs.add(waitingJob('job-2', ben));
      const logger = new RecordingLogger();
      const saysTooMuch: JobHandler = {
        run: ({ personId }) =>
          personId === ann
            ? Promise.resolve({ outcome: 'failed', failure: text as JobFailure })
            : Promise.reject(Object.assign(new Error(text), { failure: text })),
      };
      const runner = runnerOn(one, saysTooMuch, LIMITS, logger);
      runner.start();
      await expect.poll(async () => (await messagesOf(one)).length, { timeout: 20_000 }).toBe(2);
      await allTold(jobs);
      expect(await runner.stop()).toBe(true);
      // The columns as they are: what reads them would hide a wrong word.
      const { job, event } = one.schema;
      const stored = {
        jobs: await one.db.select().from(job),
        events: await one.db.select().from(event),
      };
      expect(stored.jobs.map(({ failure }) => failure)).toEqual(['other', 'other']);
      expect(stored.events.map(({ payload }) => payload)).toEqual([
        { reason: 'other' },
        { reason: 'other' },
      ]);
      expect(JSON.stringify(stored)).not.toContain('marker');
      expect(logger.contains('marker')).toBe(false);
    });
  });

  it('gives one message when two processes tell people at the same moment', async () => {
    await withTwo(async (one, two, jobs) => {
      await jobs.add(waitingJob('job-1', ann));
      await jobs.claimNext(claimAs('mark'));
      const [running] = await jobs.listRunning();
      if (running === undefined) throw new Error('not running');
      expect(await jobs.failAbandoned(running, START, 'not-started')).toBe(true);
      const sent: string[] = [];
      const outside = { send: () => void sent.push('sent') };
      const raise = async (database: SqliteAppDatabase): Promise<void> => {
        const queue = createJobRepository(database);
        for (const { id, personId, failure } of await queue.listUntold()) {
          const happened = { kind: 'job_failed', payload: { reason: failure } } as const;
          await eventsOf(database, new RecordingLogger(), outside).raise(personId, id, [happened]);
          await queue.markTold(id, START);
        }
      };
      await Promise.all([raise(one), raise(two), raise(one)]);
      expect(await messagesOf(one)).toEqual([failedFor(ann, 'not-started')]);
      expect(sent).toEqual(['sent']);
    });
  });

  it('stays read when it is told again because the answer was lost', async () => {
    await withTwo(async (one, _two, jobs) => {
      const events = createEventRepository(one);
      const list = () =>
        events.list(owner, [ann], { onlyUnread: false, after: undefined, atMost: 5 });
      let lost = 0;
      const markTold: JobRepository['markTold'] = async (id, at) => {
        if (lost === 2) return jobs.markTold(id, at);
        lost += 1;
        // It is read before it is told again.
        for (const message of (await list())?.messages ?? []) {
          await events.mark(owner, message.id, START);
        }
        throw new Error('the connection was lost');
      };
      const repository = new Proxy(jobs, {
        get: (target, name: keyof JobRepository) =>
          name === 'markTold' ? markTold : target[name].bind(target),
      });
      await jobs.add(waitingJob('job-1', ann));
      const runner = runnerOn(one, saysThatItFailed, LIMITS, new RecordingLogger(), { repository });
      runner.start();
      await expect.poll(() => lost, { timeout: 20_000 }).toBe(2);
      await allTold(jobs);
      expect(await runner.stop()).toBe(true);
      expect(await list()).toMatchObject({ messages: [{ kind: 'job_failed' }], unread: 0 });
    });
  });

  it('[isolation-rule-2] is no news for somebody who may no longer see the person', async () => {
    await withTwo(async (one, _two, jobs) => {
      const { db, schema } = one;
      const share = (personId: typeof ann) => ({
        personId,
        accountId: helper,
        rights: 'manage' as const,
      });
      await db.insert(schema.personAccess).values([share(ann), share(ben)]);
      await jobs.add({ ...waitingJob('job-1', ann), requestedBy: helper });
      await jobs.add({ ...waitingJob('job-2', ben), requestedBy: helper });
      await db.delete(schema.personAccess).where(eq(schema.personAccess.personId, ann));
      const runner = runnerOn(one, saysThatItFailed, LIMITS);
      runner.start();
      await expect.poll(() => stateOf(jobs, ann, 'job-1')).toBe('failed');
      await expect.poll(() => stateOf(jobs, ben, 'job-2')).toBe('failed');
      await allTold(jobs);
      expect(await runner.stop()).toBe(true);
      expect(await messagesOf(one, helper)).toEqual([failedFor(ben, 'upstream')]);
      expect(await messagesOf(one)).toHaveLength(2);
      expect(await messagesOf(one)).toContainEqual(failedFor(ann, 'not-allowed'));
      // Not even hidden: nothing about Ann was saved for that account.
      const stored = await db
        .select()
        .from(schema.notification)
        .where(eq(schema.notification.accountId, helper));
      expect(stored).toHaveLength(1);
    });
  });

  it('[isolation-rule-2] does not run what an account left waiting that is disabled now, and runs that of others', async () => {
    await withTwo(async (one, _two, jobs) => {
      const { db, schema } = one;
      const setStatus = (status: string) =>
        db.update(schema.account).set({ status }).where(eq(schema.account.id, owner));
      await db
        .insert(schema.personAccess)
        .values({ personId: ben, accountId: helper, rights: 'manage' });
      await jobs.add(waitingJob('job-1', ann));
      // Ben belongs to the disabled account too. The helper keeps their own right.
      await jobs.add({ ...waitingJob('job-2', ben), requestedBy: helper });
      await setStatus('disabled');
      const ran: string[] = [];
      const handler: JobHandler = {
        run: ({ id }) => {
          ran.push(id);
          return Promise.resolve({ outcome: 'done' });
        },
      };
      const runner = runnerOn(one, handler, LIMITS);
      runner.start();
      await expect.poll(() => stateOf(jobs, ann, 'job-1')).toBe('failed');
      await expect.poll(() => stateOf(jobs, ben, 'job-2')).toBe('done');
      await allTold(jobs);
      expect((await jobs.find(ann, asJobId('job-1')))?.failure).toBe('not-allowed');
      expect(await messagesOf(one)).toEqual([]);

      await setStatus('active');
      // What it left waiting does not start by itself. Somebody has to ask for it again.
      await jobs.add(waitingJob('job-3', ann));
      await expect.poll(() => stateOf(jobs, ann, 'job-3')).toBe('done');
      expect(await runner.stop()).toBe(true);
      expect(ran).toEqual(['job-2', 'job-3']);
      // It was told all the same, and finds it now.
      expect(await messagesOf(one)).toEqual([failedFor(ann, 'not-allowed')]);
    });
  });
});

describe.each(DIALECTS)(
  '[migrations] jobs from before the app noted why one failed, on %s',
  (dialect, databaseIn) => {
    it.each([1, 5, 12])(
      'can be read and go on after an upgrade from version %d',
      async (version) => {
        await withTempFolder(async (folder) => {
          const older = join(folder, 'older-migrations');
          await cp(migrationsFolderFor(dialect), older, { recursive: true });
          await keepFirstMigrations(older, version);
          const open = await databaseIn(folder);
          const first = await open(older);
          const run = async (statement: string): Promise<void> => {
            if (dialect === 'sqlite') first.db.run(sql.raw(statement));
            else await (first.db as unknown as PostgresDatabase).execute(sql.raw(statement));
          };
          const time = dialect === 'sqlite' ? String(START.getTime()) : `'${START.toISOString()}'`;
          await run(`insert into account (id, display_name, email, role, status, created_at, updated_at)
          values ('${owner}', 'Synthetic', 'owner@example.org', 'user', 'active', ${time}, ${time})`);
          await run(`insert into person (id, owner_account_id, display_name, review_mode, autopilot, status)
          values ('${ann}', '${owner}', 'Synthetic', 'every_batch', false, 'active')`);
          const job = (id: string, state: string, end = 'null', code = 'null') =>
            `('${id}', '${ann}', 'prepare', '${state}', '${owner}', ${time}, ${time}, ${end}, ${code})`;
          await run(`insert into job (id, person_id, kind, state, requested_by, created_at,
          started_at, finished_at, exit_code) values ${[
            job('was-done', 'done', time, '0'),
            job('had-failed', 'failed', time, '3'),
            job('was-running', 'running'),
            job('waited', 'queued'),
          ].join(', ')}`);
          await run(`insert into event (id, person_id, kind, severity, payload, occurred_at)
          values ('old', '${ann}', 'job_failed', 'warning', '{}', ${time})`);
          await run(`insert into notification (account_id, event_id) values ('${owner}', 'old')`);
          await first.close();

          const database = await open();
          try {
            const jobs = createJobRepository(database);
            const old = {
              personId: ann,
              kind: 'prepare',
              arguments: {},
              requestedBy: owner,
              createdAt: START,
              startedAt: START,
              failure: undefined,
            };
            const find = (id: string) => jobs.find(ann, asJobId(id));
            const [state, finishedAt] = ['failed', START];
            expect(await find('had-failed')).toEqual({
              id: 'had-failed',
              ...old,
              state,
              finishedAt,
              exitCode: 3,
            });
            expect(await find('was-done')).toMatchObject({ ...old, state: 'done', exitCode: 0 });
            expect(await find('was-running')).toMatchObject({ ...old, state: 'running' });
            expect(await find('waited')).toMatchObject({ ...old, state: 'queued' });
            // Nobody gets a message now about what failed long ago.
            expect(await jobs.listUntold()).toEqual([]);
            expect(await messagesOf(database)).toEqual([
              { personId: ann, kind: 'job_failed', payload: {} },
            ]);

            const runner = runnerOn(database, saysThatItFailed, LIMITS);
            runner.start();
            await expect
              .poll(() => stateOf(jobs, ann, 'waited'), { timeout: 20_000 })
              .toBe('failed');
            await expect.poll(() => jobs.listUntold(), { timeout: 20_000 }).toEqual([]);
            expect(await runner.stop()).toBe(true);
            expect(await find('was-running')).toMatchObject({
              state: 'failed',
              failure: 'not-started',
            });
            expect(await find('waited')).toMatchObject({ failure: 'upstream' });
            expect(await messagesOf(database)).toHaveLength(3);
          } finally {
            await database.close();
          }
        });
      },
    );
  },
);

describe('[job-cycle] a damaged reason in SQLite', () => {
  it('is one that nobody knows, and keeps no other job from being told about', async () => {
    const database = await openTestSqlite();
    await seedPeople(database);
    const jobs = createJobRepository(database);
    const failure = 'folder';
    for (const [id, person] of [
      ['job-1', ann],
      ['job-2', ben],
    ] as const) {
      await jobs.add(waitingJob(id, person));
      await jobs.claimNext(claimAs('mark'));
      const end = { state: 'failed', exitCode: undefined, finishedAt: START, failure } as const;
      await jobs.finish({ id: asJobId(id), mark: 'mark' }, end);
    }
    for (const value of [sql`'marker'`, sql`x'6d61726b6572'`, sql`5`]) {
      database.db.run(sql`update job set failure = ${value} where id = 'job-1'`);
      expect(await jobs.listUntold()).toEqual([
        { id: 'job-1', personId: ann, failure: 'other' },
        { id: 'job-2', personId: ben, failure },
      ]);
    }
    // With an id that is no text, it can still be marked.
    database.db.run(sql`update job set id = x'6a00ff' where id = 'job-1'`);
    const [first] = await jobs.listUntold();
    expect(typeof first?.id).toBe('string');
    if (first !== undefined) await jobs.markTold(first.id, START);
    expect(await jobs.listUntold()).toEqual([{ id: 'job-2', personId: ben, failure }]);
    await database.close();
  });

  it('is looked for without reading what is told already', async () => {
    const { db, close } = await openTestSqlite();
    const plan = db.all<{ detail: string }>(
      sql`explain query plan select id from job where failure is not null and told_at is null order by finished_at`,
    );
    expect(plan.map(({ detail }) => detail)).toEqual([
      expect.stringMatching(/USING INDEX job_untold_idx/),
    ]);
    await close();
  });
});
