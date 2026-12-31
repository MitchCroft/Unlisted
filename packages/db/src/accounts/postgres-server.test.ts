import { asAccountId } from '@unlisted/core';
import type { AccountId, AccountRepository, SessionRepository } from '@unlisted/core';
import { RecordingLogger } from '@unlisted/testing';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { createSessionRepository } from '../sessions/index.js';
import { APP } from '../test-support.js';
import { createAccountRepository } from './index.js';
import { PASSWORD_ONLY, ann, entry, local, session } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

interface App {
  readonly database: PostgresAppDatabase;
  readonly accounts: AccountRepository;
  readonly sessions: SessionRepository;
}

/** A new database with two processes on it, each with connections of its own. It is gone afterwards. */
async function withProcesses(
  isolation: string,
  run: (one: App, two: App) => Promise<void>,
): Promise<void> {
  const admin = new pg.Client({ connectionString: serverUrl });
  await admin.connect();
  const name = `unlisted_accounts_test_${String(process.pid)}`;
  await admin.query(`CREATE DATABASE ${name}`);
  const url = new URL(serverUrl ?? '');
  url.pathname = name;
  const open = async (): Promise<App> => {
    const connection = connectPostgres(url.href, new RecordingLogger());
    // As behind a pooler that does not let the app set the level of its connections.
    const { $client: pool } = connection.db as typeof connection.db & { readonly $client: pg.Pool };
    pool.on('connect', (client) => {
      void client.query(`SET default_transaction_isolation = '${isolation}'`);
    });
    const database = await preparePostgres(connection, APP);
    return {
      database,
      accounts: createAccountRepository(database, APP.clock),
      sessions: createSessionRepository(database, APP.clock),
    };
  };
  try {
    const [one, two] = [await open(), await open()];
    try {
      await run(one, two);
    } finally {
      await Promise.all([one.database.close(), two.database.close()]);
    }
  } finally {
    await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
    await admin.end();
  }
}

const rounds = Array.from({ length: 40 }, (_, round) => String(round));
const idOf = (name: string): AccountId => asAccountId(`account-${name}`);
const named = (name: string, role: 'admin' | 'user' = 'user') =>
  local(idOf(name), { role, loginName: `${name}@example.org` });

// These take a few seconds. The limit is for a machine that is busy with others. A connection can
// have a stricter level than the first one, so each change asks for the one that it needs itself.
describe
  .skipIf(serverUrl === undefined)
  .each(['read committed', 'repeatable read', 'serializable'])(
  'real Postgres server (%s)',
  { timeout: 60_000 },
  (isolation) => {
    it('[local-accounts] is asked at another level than the usual one', async () => {
      await withProcesses(isolation, async ({ database }) => {
        const answer = (await database.db.execute('show transaction_isolation')) as pg.QueryResult;
        expect(answer.rows).toEqual([{ transaction_isolation: isolation }]);
      });
    });

    it('[local-accounts] keeps an admin when two take the right from each other at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const [a, b] = [`${round}-a`, `${round}-b`];
          for (const name of [a, b]) await one.accounts.addLocal(named(name, 'admin'), entry());
          const answers = await Promise.all([
            one.accounts.setRole(idOf(a), 'user', PASSWORD_ONLY, entry()),
            two.accounts.disable(idOf(b), PASSWORD_ONLY, entry()),
          ]);
          expect(answers.toSorted()).toEqual(['changed', 'last-admin']);
          // The one who is left is no admin in the next round.
          await one.database.db.execute(`update account set role = 'user'`);
        }
      });
    });

    it('[local-accounts] adds one first admin, and one account for each address', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const admins = await Promise.all([
            one.accounts.addFirstAdmin(named(`${round}-a`, 'admin'), entry()),
            two.accounts.addFirstAdmin(named(`${round}-b`, 'admin'), entry()),
          ]);
          expect(admins.toSorted()).toEqual(['added', 'has-admin']);
          await one.database.db.execute(`update account set role = 'user'`);
          const loginName = `${round}@example.org`;
          const same = await Promise.all([
            one.accounts.addLocal({ ...named(`${round}-c`), loginName }, entry()),
            two.accounts.addLocal({ ...named(`${round}-d`), loginName }, entry()),
          ]);
          expect(same.toSorted()).toEqual(['added', 'login-name-taken']);
        }
      });
    });

    it('[sessions] leaves no session of a sign-in while the account is disabled or gets a password', async () => {
      await withProcesses(isolation, async (one, two) => {
        await one.accounts.addLocal(local(ann), entry());
        for (const round of rounds) {
          const signIns = (hash: string): Promise<unknown> =>
            Promise.all(
              ['a', 'b', 'c'].map((each) =>
                one.sessions.add(session(`${hash}-${each}`, ann), entry(), `hash-${hash}`),
              ),
            );
          const stored = async (): Promise<number> =>
            two.sessions.removeOlder({ startedBefore: APP.clock.now(), seenBefore: new Date(0) });
          await one.accounts.setPassword(ann, `hash-${round}`, entry());
          await Promise.all([
            signIns(round),
            two.accounts.setPassword(ann, `hash-${round}-next`, entry()),
          ]);
          expect(await stored()).toBe(0);
          await Promise.all([
            signIns(`${round}-next`),
            two.accounts.disable(ann, PASSWORD_ONLY, entry()),
          ]);
          expect(await stored()).toBe(0);
          await one.accounts.enable(ann, entry());
        }
      });
    });
  },
);
