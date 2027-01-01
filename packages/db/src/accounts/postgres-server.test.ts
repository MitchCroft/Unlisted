import { asAccountId } from '@unlisted/core';
import type {
  AccountId,
  AccountRepository,
  ServiceAccounts,
  SessionRepository,
} from '@unlisted/core';
import { FakeServiceAuthProvider, RecordingLogger, SERVICE } from '@unlisted/testing';
import { TransactionRollbackError } from 'drizzle-orm';
import pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { connectPostgres, preparePostgres, type PostgresAppDatabase } from '../postgres.js';
import { createSessionRepository } from '../sessions/index.js';
import { APP } from '../test-support.js';
import { processOn, signInAgo, storedAbout } from './asking-test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import { PASSWORD_ONLY, ann, entry, local, serviceAccountsOn, session } from './test-support.js';

/**
 * Opt-in, as `../postgres-server.test.ts` says. The in-process Postgres of the other tests has one
 * session, so nothing there ever happens at the same moment.
 */
const serverUrl = process.env['UNLISTED_TEST_POSTGRES_URL'];

interface App {
  readonly database: PostgresAppDatabase;
  readonly accounts: AccountRepository;
  readonly sessions: SessionRepository;
  readonly service: ServiceAccounts;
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
      service: serviceAccountsOn(
        createServiceAccountRepository(database, APP.clock),
        { adminGroup: 'admins', userGroup: 'users' },
        BOTH_WAYS,
      ),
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

const BOTH_WAYS = { password: true, service: SERVICE } as const;
/** Somebody who comes from the sign-in service, with the address of the account with this name. */
const fromService = (name: string, group: 'admins' | 'users') => ({
  ...new FakeServiceAuthProvider().person,
  subject: name,
  email: `${name}@example.org`,
  groups: [group],
});

const count = async ({ database }: App): Promise<number> =>
  database.db.$count(database.schema.session);

const after = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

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

    it('[oidc-matching] makes one account for somebody who comes from the service twice at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const who = fromService(round, 'users');
          const answers = await Promise.all(
            [one, two, one].map((app) => app.service.accountFor(who)),
          );
          expect(answers[0]).toMatchObject({ ok: true });
          expect(answers).toEqual([answers[0], answers[0], answers[0]]);
          const { db, schema } = one.database;
          expect(await db.$count(schema.account)).toBe(Number(round) + 1);
          expect(await db.$count(schema.auditEvent)).toBe(Number(round) + 1);
        }
      });
    });

    it('[oidc-matching] makes one account for an address that is new in two ways at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const email = `${round}@example.org`;
          const [answer, added] = await Promise.all([
            one.service.accountFor(fromService(round, 'users')),
            two.service.accountFor({ ...fromService(`${round}-other`, 'users'), email }),
          ]);
          expect([answer.ok, added.ok].toSorted()).toEqual([false, true]);
          expect([answer, added]).toContainEqual({ ok: false, reason: 'address-has-account' });
        }
      });
    });

    it('[first-start] adds one first admin, with the one-time code or from the service', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const before = { service: SERVICE, admins: [] };
          const [answer, added] = await Promise.all([
            one.service.accountFor(fromService(round, 'admins')),
            // The address counts there as well.
            two.accounts.addFirstAdmin(
              { ...named(round, 'admin'), email: `${round}@example.org` },
              entry(),
              before,
            ),
          ]);
          expect(added).toBe(answer.ok ? 'has-admin' : 'added');
          const { db, schema } = one.database;
          expect(await db.$count(schema.account)).toBe(Number(round) + 1);
          await db.execute(`update account set role = 'user'`);
        }
      });
    });

    it('[oidc-matching] keeps an admin when the group and another admin take the right at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          const other = `${round}-other`;
          const first = await one.service.accountFor(fromService(round, 'admins'));
          await one.accounts.addLocal(named(other, 'admin'), entry());
          const [answer, changed] = await Promise.all([
            one.service.accountFor(fromService(round, 'users')),
            two.accounts.disable(idOf(other), BOTH_WAYS, entry()),
          ]);
          expect(answer).toEqual(first);
          const admins = await one.database.db.execute(
            `select id from account where role = 'admin' and status = 'active'`,
          );
          const left = changed === 'changed' && first.ok ? first.accountId : idOf(other);
          expect((admins as pg.QueryResult).rows).toEqual([{ id: left }]);
          await one.database.db.execute(`update account set role = 'user'`);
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

    it('[service-sessions] asks the service once about a session that both use at the same moment', async () => {
      await withProcesses(isolation, async (one, two) => {
        const [here, there] = [processOn(one.database), processOn(two.database)];
        await one.service.accountFor(fromService('other', 'admins'));
        for (const round of rounds.slice(0, 20)) {
          // With the older one nobody gets in without an answer, so all wait for it.
          const needsAnswer = Number(round) % 2 === 0;
          await signInAgo(one.database, round, (needsAnswer ? 120 : 20) * 60_000);
          const group = Number(round) % 4 < 2 ? 'users' : 'admins';
          const all = await Promise.all(
            [here, there, here, there].map((each) => each.use(round, [group])),
          );
          expect(all.flatMap(({ asked }) => asked)).toEqual([round]);
          expect(all.flatMap(({ problems }) => problems)).toEqual([]);
          const role = group === 'users' ? 'user' : 'admin';
          if (needsAnswer) expect(all.map((each) => each.role)).toEqual(all.map(() => role));
          const isStored = { token: `${round}-next`, isAnswered: true };
          // One that did not have to wait can be ahead of the answer.
          await vi.waitFor(async () => {
            expect(await storedAbout(one.database, round)).toEqual(isStored);
          });
          expect(await there.use(round, [group])).toEqual({ role, asked: [], problems: [] });
        }
      });
    });

    it('[sessions] leaves 20 sessions after many sign-ins from two processes at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        await one.accounts.addLocal(local(ann), entry());
        for (const round of rounds.slice(0, 10)) {
          const added = await Promise.all(
            Array.from({ length: 30 }, (_, index) =>
              (index % 2 === 0 ? one : two).sessions.add(
                session(`${round}-${String(index)}`, ann),
                entry(),
                'hash-of-ann',
              ),
            ),
          );
          expect(added).toEqual(Array.from({ length: 30 }, () => true));
          expect(await count(one)).toBe(20);
        }
      });
    });
  },
);

// Every connection of the app is at this level. At a stricter one, a single statement fails when it had to
// wait for another one.
describe.skipIf(serverUrl === undefined)('real Postgres server', { timeout: 60_000 }, () => {
  it('[sessions] lets people sign in while sessions end in every other way', async () => {
    await withProcesses('read committed', async (one, two) => {
      await one.accounts.addLocal(local(ann), entry());
      for (const round of rounds) {
        // More than an account can have, so that a sign-in ends many. They stand in the table in another
        // order than that of their last use, and some of them are over.
        await one.database.db.execute(`
          insert into session (token_hash, account_id, method, started_at, last_seen_at)
          select '${round}-old-' || n, '${ann}', 'local', timestamptz '2026-12-29T00:00:00Z',
            timestamptz '2026-12-28T00:00:00Z' + ((n * 7919) % 2000) * interval '1 second'
          from generate_series(1, 2000) as n
        `);
        const over = new Date('2026-12-28T00:10:00Z');
        const add = (app: App, name: string): Promise<boolean> =>
          app.sessions.add(session(`${round}-${name}`, ann), entry());
        const [first, , second] = await Promise.all([
          add(one, 'a'),
          two.sessions.removeOlder({ startedBefore: new Date(0), seenBefore: over }),
          add(two, 'b'),
          one.sessions.removeAll(ann),
          two.sessions.removeOlder({ startedBefore: new Date(0), seenBefore: over }),
          two.sessions.touch(`${round}-old-1`),
        ]);
        expect([first, second]).toEqual([true, true]);
        expect(await count(one)).toBeLessThanOrEqual(20);
      }
    });
  });

  it('[service-sessions] leaves no session when it ends while an answer comes', async () => {
    await withProcesses('read committed', async (one, two) => {
      const here = processOn(one.database);
      await one.service.accountFor(fromService('other', 'admins'));
      for (const round of rounds) {
        await signInAgo(one.database, round, 120 * 60_000);
        const session = await two.sessions.find(round);
        if (session === undefined) throw new Error('There is no session');
        const using = here.use(round, ['users']);
        await after(18 + (Number(round) % 8));
        const ways = { password: true, service: SERVICE };
        await [
          () => two.sessions.remove(round),
          () => two.sessions.removeAll(session.accountId),
          () => two.accounts.disable(session.accountId, ways, entry()),
        ][Number(round) % 3]?.();
        expect((await using).problems).toEqual([]);
        expect(await count(one)).toBe(0);
      }
    });
  });

  // Both could otherwise wait for a sign-in that waits for them. Postgres would then stop one of the two.
  it.each(['signs out everywhere', 'is in no group any more'])(
    '[sessions] ends all sessions of somebody who %s only when it has its turn with a sign-in',
    async (why) => {
      await withProcesses('read committed', async (one, two) => {
        const who = fromService('ann', 'users');
        const first = await one.service.accountFor(who);
        if (!first.ok) throw new Error('refused');
        const id = first.accountId;
        for (const name of ['a', 'b']) await one.sessions.add(session(name, id), entry());
        let ending: Promise<unknown> | undefined;
        await two.database.db.transaction(async (tx) => {
          // What a sign-in holds while it goes on.
          await tx.execute(`select id from account where id = '${id}' for no key update`);
          await tx.execute(
            `insert into session select 'c', account_id, method, started_at, last_seen_at
              from session where token_hash = 'a'`,
          );
          ending =
            why === 'signs out everywhere'
              ? one.sessions.removeAll(id)
              : one.service.accountFor({ ...who, groups: [] });
          await after(300);
          expect(await count(two)).toBe(2);
        });
        await ending;
        expect(await count(two)).toBe(0);
      });
    },
  );

  it('[sessions] deletes what is over without waiting for a sign-in', async () => {
    await withProcesses('read committed', async (one, two) => {
      await one.accounts.addLocal(local(ann), entry());
      for (const name of ['a', 'b', 'c']) await one.sessions.add(session(name, ann), entry());
      const all = { startedBefore: APP.clock.now(), seenBefore: new Date(0) };
      await two.database.db
        .transaction(async (tx) => {
          await tx.execute(`delete from session where token_hash = 'b'`);
          const deleting = one.sessions.removeOlder(all);
          expect(await Promise.race([deleting, after(10_000)])).toBe(2);
          tx.rollback();
        })
        .catch((error: unknown) => {
          if (!(error instanceof TransactionRollbackError)) throw error;
        });
      expect(await one.sessions.removeOlder(all)).toBe(1);
    });
  });
});
