import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { RecordingLogger } from '@unlisted/testing';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { createAccountRepository } from '../accounts/index.js';
import { PASSWORD_ONLY, entry } from '../accounts/test-support.js';
import { createJobRepository } from '../jobs/index.js';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { seedPeople } from '../requests/test-support.js';
import { createSessionRepository } from '../sessions/index.js';
import { APP } from '../test-support.js';
import { createPracticeSwitch } from './index.js';
import { OTHER_ROUND, ROUND, practiceEntry, signedIn } from './practice-switch-contract.js';
import { aJob, addJob, ann, claimNow, endJob, jobWith, owner } from './test-support.js';
import { switchedOnWhileClaimed } from './two-processes-test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

/** A new database with two processes on it, each with connections of its own. It is gone afterwards. */
async function withProcesses(
  isolation: string,
  run: (one: PostgresAppDatabase, two: PostgresAppDatabase, url: string) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_practice_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = (): Promise<PostgresAppDatabase> => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    // As behind a pooler that does not let the app set the level of its connections.
    const { $client: pool } = connection.db as typeof connection.db & { readonly $client: pg.Pool };
    pool.on('connect', (client) => {
      void client.query(`SET default_transaction_isolation = '${isolation}'`);
    });
    return preparePostgres(connection, APP);
  };
  const databases: [PostgresAppDatabase, PostgresAppDatabase] = [await open(), await open()];
  try {
    await run(...databases, url.href);
  } finally {
    await Promise.all(databases.map((database) => database.close()));
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const turnOn = (database: PostgresAppDatabase, round = ROUND) =>
  createPracticeSwitch(database, APP.clock).switchOn(
    round,
    practiceEntry('practice-mode-on', round),
  );
const signIn = (database: PostgresAppDatabase, tokenHash: string) =>
  createSessionRepository(database, APP.clock).add(
    { tokenHash, accountId: owner, method: 'local' },
    entry(),
  );
/** What a call says within this time. */
const soon = <Result>(call: Promise<Result>): Promise<Result | 'waits'> =>
  Promise.race([call, new Promise<'waits'>((resolve) => setTimeout(resolve, 300, 'waits'))]);

const options = { timeout: 60_000 };
describe.skipIf(serverUrl === undefined)('[practice-mode] real Postgres server', options, () => {
  // The second level is from a pooler or a server that does not let the app choose.
  describe.each(['read committed', 'repeatable read'])('with %s', (isolation) => {
    it('lets a claim wait for a switch that is not finished, and then start nothing', async () => {
      await withProcesses(isolation, async (one, two) => {
        const jobs = createJobRepository(two);
        await seedPeople(one, [[ann, owner]]);
        let claim: Promise<string | undefined> | undefined;
        let added: Promise<void> | undefined;
        await one.db.transaction(
          async (transaction) => {
            expect(await turnOn({ ...one, db: transaction })).toBe('switched-on');
            added = addJob(jobs);
            claim = claimNow(jobs);
            expect(await soon(claim)).toBe('waits');
          },
          { isolationLevel: 'read committed' },
        );
        await added;
        expect(await claim).toBeUndefined();
        expect(await claimNow(jobs)).toBeUndefined();
        expect(await jobs.listRunning()).toEqual([]);
      });
    });

    it('lets a switch wait for a claim that is not finished, and then refuses it', async () => {
      await withProcesses(isolation, async (one, two) => {
        await seedPeople(one, [[ann, owner]]);
        await addJob(createJobRepository(one));
        let answer: ReturnType<typeof turnOn> | undefined;
        await one.db.transaction(async (transaction) => {
          expect(await claimNow(createJobRepository({ ...one, db: transaction }))).toBe(aJob.id);
          answer = turnOn(two);
          expect(await soon(answer)).toBe('waits');
        });
        expect(await answer).toBe('jobs-open');
        await endJob(createJobRepository(one));
        expect(await turnOn(two)).toBe('switched-on');
      });
    });
  });

  it('either starts a job or switches practice mode on, when both happen at the same moment', async () => {
    expect.hasAssertions();
    await withProcesses('read committed', async (database, _two, url) => {
      await switchedOnWhileClaimed(
        database,
        fork(fileURLToPath(new URL('./claim-in-own-process.ts', import.meta.url)), [url], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        }),
      );
    });
  });

  it('starts nothing while there is a row that the app did not write, and goes off with odd times', async () => {
    await withProcesses('read committed', async (one, two) => {
      await seedPeople(one, [[ann, owner]]);
      const jobs = createJobRepository(two);
      const practice = createPracticeSwitch(one, APP.clock);
      expect(await turnOn(one)).toBe('switched-on');
      await addJob(jobs);
      await one.db.execute(
        sql`alter table practice_mode drop constraint practice_mode_one_row_check`,
      );
      await one.db.execute(sql`update practice_mode set id = 2`);
      expect(await claimNow(jobs)).toBeUndefined();
      const signIns = [
        signedIn('in time', { occurredAt: APP.clock.now() }),
        signedIn('the year 10001', { occurredAt: new Date(Date.UTC(10_001, 0, 1)) }),
      ];
      const off = practiceEntry('practice-mode-off');
      expect(await practice.switchOff(ROUND, off, signIns)).toEqual({ leftOut: 1 });
      expect(await claimNow(jobs)).toBe(aJob.id);
    });
  });

  it('switches on once when two admins press at the same moment', async () => {
    await withProcesses('read committed', async (one, two) => {
      const answers = await Promise.all([turnOn(one, ROUND), turnOn(two, OTHER_ROUND)]);
      expect([...answers].sort()).toEqual(['on-already', 'switched-on']);
      const round = answers[0] === 'switched-on' ? ROUND : OTHER_ROUND;
      expect(await createPracticeSwitch(two, APP.clock).read()).toMatchObject({ round });
    });
  });

  it('signs out whoever is just signing in, with each switch', async () => {
    await withProcesses('read committed', async (one, two) => {
      await seedPeople(one, [[ann, owner]]);
      const practice = createPracticeSwitch(two, APP.clock);
      const sessions = async () => (await one.db.select().from(one.schema.session)).length;
      const turnOff = () => practice.switchOff(ROUND, practiceEntry('practice-mode-off'), []);
      for (const change of [() => turnOn(two), turnOff]) {
        let answer: Promise<unknown> | undefined;
        await one.db.transaction(async (transaction) => {
          expect(await signIn({ ...one, db: transaction }, 'not finished')).toBe(true);
          answer = change();
          expect(await soon(answer)).toBe('waits');
        });
        expect(await answer).toBeDefined();
        expect(await sessions()).toBe(0);
      }
    });
  });

  // Switching an account off holds its sessions, and then wants the jobs.
  it('and a change of an account never wait for each other', async () => {
    await withProcesses('read committed', async (one, two) => {
      await seedPeople(one, [[ann, owner]]);
      const accounts = createAccountRepository(one, APP.clock);
      const practice = createPracticeSwitch(two, APP.clock);
      const jobs = createJobRepository(one);
      for (let round = 0; round < 40; round += 1) {
        const job = jobWith(`job-${String(round)}`);
        expect(await signIn(one, `hash ${String(round)}`)).toBe(true);
        await addJob(jobs, job);
        const name = `on ${String(round)}`;
        const [changed, switched] = await Promise.all([
          accounts.disable(owner, PASSWORD_ONLY, entry()),
          practice.switchOn(ROUND, practiceEntry('practice-mode-on', name)),
        ]);
        expect(changed).toBe('changed');
        if (switched === 'switched-on') {
          const off = practiceEntry('practice-mode-off', `off ${String(round)}`);
          expect(await practice.switchOff(ROUND, off, [])).toEqual({ leftOut: 0 });
        } else expect(switched).toBe('jobs-open');
        await accounts.enable(owner, entry());
      }
    });
  });
});
