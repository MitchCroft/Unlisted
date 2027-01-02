import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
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
import { PAIRS, oneIsLeft, takeAdminAway, twoAdmins, twoProcesses } from './admins-test-support.js';
import { processOn, signInAgo, storedAbout } from './asking-test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import {
  PASSWORD_ONLY,
  ann,
  ben,
  entry,
  firstPassword,
  local,
  passwordChange,
  serviceAccountsOn,
  session,
} from './test-support.js';
import { claimedWhileSwitchedOff } from './waiting-jobs-test-support.js';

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
  run: (one: App, two: App, url: string) => Promise<void>,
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
      await run(one, two, url.href);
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

    it('[admin-role] leaves one admin when two disable or demote each other, or themselves, at once', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const id of [ann, ben]) {
          await one.accounts.addLocal(local(id, { role: 'admin' }), entry());
        }
        for (const round of rounds.slice(0, 10)) {
          for (const pair of PAIRS) {
            await twoAdmins(one.database);
            const [here, there] = Number(round) % 2 === 0 ? [one, two] : [two, one];
            const answers = await Promise.all([
              takeAdminAway(here.accounts, pair[0]),
              takeAdminAway(there.accounts, pair[1]),
            ]);
            await oneIsLeft(one.database, pair, answers);
          }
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

    it('[local-accounts] makes one account for an address that an admin adds while its owner comes', async () => {
      await withProcesses(isolation, async (one, two) => {
        for (const round of rounds) {
          // A little later each time, so that each of the two is the first one now and then.
          const wait = (Number(round) % 8) / 2;
          const [answer, added] = await Promise.all([
            one.service.accountFor(fromService(round, 'users')),
            after(wait).then(() => two.accounts.addLocal(named(round), entry())),
          ]);
          expect([answer, added]).toEqual(
            answer.ok
              ? [answer, 'address-has-account']
              : [{ ok: false, reason: 'address-has-account' }, 'added'],
          );
          const { db, schema } = one.database;
          expect(await db.$count(schema.account)).toBe(Number(round) + 1);
        }
      });
    });

    it('[local-accounts] does not overlook an account from the service that is being made', async () => {
      await withProcesses(isolation, async (one, two) => {
        const id = randomUUID();
        let adding: Promise<unknown> | undefined;
        await one.database.db.transaction(async (tx) => {
          await tx.execute('lock table account in share row exclusive mode');
          await tx.execute(
            `insert into account values ('${id}', 'Ann Example', 'Ann@Example.org', 'user', 'active', now(), now())`,
          );
          adding = two.accounts.addLocal(local(ann), entry());
          await after(300);
        });
        expect(await adding).toBe('address-has-account');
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

    describe('[account-link] two at the same moment', () => {
      /** An account with the password that `named` gives all of them. */
      const withAccount = async (app: App, name: string) => {
        // As the app makes them, because the audit trail takes no other id.
        const added = { ...named(name), id: asAccountId(randomUUID()) };
        await app.accounts.addLocal(added, entry());
        return { accountId: added.id, passwordHash: added.passwordHash };
      };
      const NO_RIGHT = { withoutAdminRight: true };
      const identities = async ({ database: { db, schema } }: App): Promise<number> =>
        db.$count(schema.identity);

      it('connect once', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const account = await withAccount(one, round);
            const answers = await Promise.all(
              [one, two, one].map((app) =>
                app.service.connect(fromService(round, 'users'), account, NO_RIGHT),
              ),
            );
            expect(answers).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
            expect(await identities(one)).toBe(Number(round) + 1);
          }
          const { db, schema } = one.database;
          // Two entries for each: one for the account, and one for connecting it.
          expect(await db.$count(schema.auditEvent)).toBe(2 * rounds.length);
        });
      });

      it('never connect one person with two accounts, or one account with two people', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const [first, second] = [
              await withAccount(one, `${round}-a`),
              await withAccount(one, `${round}-b`),
            ];
            const who = fromService(round, 'users');
            const ofTwo = await Promise.all([
              one.service.connect(who, first, NO_RIGHT),
              two.service.connect(who, second, NO_RIGHT),
            ]);
            expect(ofTwo.filter(({ ok }) => ok)).toHaveLength(1);
            expect(ofTwo).toContainEqual({ ok: false, reason: 'person-has-account' });
            const free = ofTwo[0].ok ? second : first;
            const withTwo = await Promise.all([
              one.service.connect(fromService(`${round}-x`, 'users'), free, NO_RIGHT),
              two.service.connect(fromService(`${round}-y`, 'users'), free, NO_RIGHT),
            ]);
            expect(withTwo.filter(({ ok }) => ok)).toHaveLength(1);
            expect(withTwo).toContainEqual({ ok: false, reason: 'account-has-service' });
            expect(await identities(one)).toBe(2 * (Number(round) + 1));
          }
        });
      });

      it('give somebody one account who connects it and comes from the service', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const account = await withAccount(one, `${round}-a`);
            const who = fromService(round, 'users');
            const [connected, came] = await Promise.all([
              one.service.connect(who, account, NO_RIGHT),
              two.service.accountFor(who),
            ]);
            if (!came.ok) throw new Error(came.reason);
            expect(connected).toEqual(
              came.accountId === account.accountId
                ? { ok: true }
                : { ok: false, reason: 'person-has-account' },
            );
            expect(await identities(one)).toBe(Number(round) + 1);
          }
        });
      });

      it('take nothing with a password that is replaced', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const account = await withAccount(one, round);
            const [answer] = await Promise.all([
              one.service.connect(fromService(round, 'users'), account, NO_RIGHT),
              two.accounts.setPassword(account.accountId, 'hash-of-another', entry()),
            ]);
            // It came first, or it was not its password any more.
            expect(answer).toEqual(
              (await identities(two)) === 1 ? { ok: true } : { ok: false, reason: 'not-proven' },
            );
            await one.database.db.execute('delete from identity');
          }
        });
      });

      it('leave no session from the service at an account that is disconnected', async () => {
        await withProcesses(isolation, async (one, two) => {
          const account = await withAccount(one, 'ann');
          const who = fromService('ann', 'users');
          for (const round of rounds) {
            await one.service.connect(who, account, NO_RIGHT);
            const [came, disconnected] = await Promise.all([
              two.service.accountFor(who, (accountId) => ({
                session: { tokenHash: round, accountId, method: 'service' },
                entry: entry(),
                over: undefined,
              })),
              one.service.disconnect(account),
            ]);
            expect(disconnected).toBe('disconnected');
            expect(came.ok || came.reason).toBeOneOf([true, 'was-disconnected']);
            expect(await count(one)).toBe(0);
          }
        });
      });

      it('[service-sessions] leave no session while an answer about it comes', async () => {
        await withProcesses(isolation, async (one, two) => {
          const account = await withAccount(one, 'ann');
          const who = fromService('ann', 'users');
          for (const round of rounds) {
            await one.service.connect(who, account, {
              ...NO_RIGHT,
              sessionOf: (accountId) => ({
                session: {
                  ...{ tokenHash: round, accountId, method: 'service' },
                  ...{ refreshToken: 'sealed', answerAgeMs: 1000 },
                },
                entry: entry(),
                over: undefined,
              }),
            });
            const read = await two.sessions.find(round);
            const question = read && (await two.sessions.beginQuestion(read));
            if (question === undefined) throw new Error('There is no session');
            const answer = { ...question, accountId: account.accountId, refreshToken: 'next' };
            const [, disconnected] = await Promise.all([
              two.service.follow(who, answer),
              one.service.disconnect(account),
            ]);
            expect(disconnected).toBe('disconnected');
            expect(await count(one)).toBe(0);
          }
        });
      });

      it('keep an admin when one is connected and the other one loses the right', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const [a, b] = [`${round}-a`, `${round}-b`];
            const account = await withAccount(one, a);
            await one.accounts.setRole(account.accountId, 'admin', BOTH_WAYS, entry());
            await one.accounts.addLocal(named(b, 'admin'), entry());
            await Promise.all([
              one.service.connect(fromService(round, 'users'), account, NO_RIGHT),
              two.accounts.disable(idOf(b), BOTH_WAYS, entry()),
            ]);
            const admins = await one.database.db.execute(
              `select id from account where role = 'admin' and status = 'active'`,
            );
            expect((admins as pg.QueryResult).rows).toHaveLength(1);
            await one.database.db.execute(`update account set role = 'user'`);
          }
        });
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

    it('[own-password] takes one of two changes at once, and leaves one session', async () => {
      await withProcesses(isolation, async (one, two) => {
        await one.accounts.addLocal(local(ann), entry());
        let hash = 'hash-of-ann';
        for (const round of rounds) {
          // Both have looked at the same password before.
          const change = (app: App, name: string) =>
            app.accounts.changePassword(passwordChange(hash, `${round}-${name}`));
          const both = await Promise.all([change(one, 'one'), change(two, 'two')]);
          expect([...both].sort()).toEqual([false, true]);
          hash = `${round}-${both[0] ? 'one' : 'two'}`;
          expect(await two.accounts.findLogin('ann@example.org')).toMatchObject({
            passwordHash: hash,
          });
          expect(await count(two)).toBe(1);
          expect(await two.sessions.find(hash)).toMatchObject({ accountId: ann });
        }
      });
    });

    it('[own-password] leaves no session of a sign-in with the old one, and no old password', async () => {
      await withProcesses(isolation, async (one, two) => {
        await one.accounts.addLocal(local(ann), entry());
        for (const round of rounds) {
          const hash = `hash-${round}`;
          await one.accounts.setPassword(ann, hash, entry());
          const [changed] = await Promise.all([
            one.accounts.changePassword(passwordChange(hash, `${round}-new`)),
            ...['a', 'b', 'c'].map((each) =>
              two.sessions.add(session(`${round}-${each}`, ann), entry(), hash),
            ),
          ]);
          expect(changed).toBe(true);
          expect(await count(two)).toBe(1);
          expect(await two.sessions.find(`${round}-new`)).toMatchObject({ accountId: ann });
          // Somebody sets another one at the same moment: what they set is there in the end.
          const [again] = await Promise.all([
            one.accounts.changePassword(passwordChange(`${round}-new`, `${round}-newer`)),
            two.accounts.setPassword(ann, `${round}-set`, entry()),
          ]);
          expect(typeof again).toBe('boolean');
          expect(await one.accounts.findLogin('ann@example.org')).toMatchObject({
            passwordHash: `${round}-set`,
          });
          expect(await count(two)).toBe(0);
        }
      });
    });

    describe('[own-password] a first password', () => {
      /** Somebody whose account the service made, with the name that they have there. */
      const withServiceAccount = async (app: App, name: string) => {
        const came = await app.service.accountFor(fromService(name, 'users'));
        if (!came.ok) throw new Error(came.reason);
        return came.accountId;
      };
      const add = (app: App, accountId: AccountId, subject: string, hash: string) =>
        createServiceAccountRepository(app.database, APP.clock).addFirstPassword(
          firstPassword(accountId, subject, hash),
        );

      it('is given once, and leaves one session', async () => {
        await withProcesses(isolation, async (one, two) => {
          for (const round of rounds) {
            const account = await withServiceAccount(one, round);
            await one.sessions.add(
              { ...session(`${round}-s`, account), method: 'service' },
              entry(),
            );
            const both = await Promise.all([
              add(one, account, round, `${round}-one`),
              add(two, account, round, `${round}-two`),
            ]);
            expect([...both].sort()).toEqual(['added', 'has-password']);
            const winner = `${round}-${both[0] === 'added' ? 'one' : 'two'}`;
            expect(await two.accounts.findLogin(`${round}@example.org`)).toEqual({
              ...{ accountId: account, passwordHash: winner },
            });
            expect(await count(two)).toBe(1);
            expect(await two.sessions.find(winner)).toMatchObject({ accountId: account });
            await one.database.db.execute('delete from session');
          }
        });
      });

      it('leaves no session of an account that somebody disables at the same moment', async () => {
        await withProcesses(isolation, async (one, two) => {
          // Somebody else is an admin all the time.
          await one.accounts.addLocal(named('admin', 'admin'), entry());
          for (const round of rounds) {
            const account = await withServiceAccount(one, round);
            const [added, disabled] = await Promise.all([
              add(one, account, round, `${round}-new`),
              two.accounts.disable(account, BOTH_WAYS, entry()),
            ]);
            expect(disabled).toBe('changed');
            const login = await one.accounts.findLogin(`${round}@example.org`);
            expect(added).toBe(login === undefined ? 'not-theirs' : 'added');
            expect(await count(one)).toBe(0);
          }
        });
      });

      it('leaves no session from before of somebody who comes in at the same moment', async () => {
        await withProcesses(isolation, async (one, two) => {
          const account = await withServiceAccount(one, 'ann');
          for (const round of rounds) {
            await one.sessions.add(
              { ...session(`${round}-s`, account), method: 'service' },
              entry(),
            );
            const [added, came] = await Promise.all([
              add(one, account, 'ann', `${round}-new`),
              two.service.accountFor(fromService('ann', 'users'), (accountId) => ({
                session: { tokenHash: `${round}-t`, accountId, method: 'service' },
                entry: entry(),
                over: undefined,
              })),
            ]);
            expect([added, came.ok]).toEqual(['added', true]);
            expect(await two.sessions.find(`${round}-new`)).toMatchObject({ method: 'local' });
            expect(await two.sessions.find(`${round}-s`)).toBeUndefined();
            await one.database.db.execute('delete from session');
            await one.database.db.execute('delete from local_login');
          }
        });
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
  it('[admin-role] leaves one admin when the other one is in a process of its own', async () => {
    await withProcesses('read committed', async ({ database }, _two, url) => {
      await twoProcesses(
        database,
        fork(fileURLToPath(new URL('./admins-in-own-process.ts', import.meta.url)), [url], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        }),
      );
    });
  });

  it('[admin-role] either runs a job or ends it, when its account is switched off as it is taken up', async () => {
    expect.hasAssertions();
    await withProcesses('read committed', async ({ database }, _two, url) => {
      await claimedWhileSwitchedOff(
        database,
        fork(fileURLToPath(new URL('./claim-in-own-process.ts', import.meta.url)), [url], {
          execArgv: ['--import', 'tsx'],
          stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
        }),
      );
    });
  });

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

  it('[oidc-sign-out] says which of many sessions go on, whichever process has ended them', async () => {
    await withProcesses('read committed', async (one, two) => {
      await one.accounts.addLocal(local(ann), entry());
      for (const name of ['a', 'b']) await one.sessions.add(session(name, ann), entry());
      const many = Array.from({ length: 2_000 }, (_, number) => `made-up-${String(number)}`);
      const over = { startedBefore: new Date(0), seenBefore: new Date(0), ways: BOTH_WAYS };
      const goOn = () => one.sessions.whichGoOn(['a', ...many, 'b'], over);
      expect(await goOn()).toEqual(new Set(['a', 'b']));
      await two.sessions.remove('a');
      expect(await goOn()).toEqual(new Set(['b']));
      await two.accounts.disable(ann, BOTH_WAYS, entry());
      expect(await goOn()).toEqual(new Set());
    });
  });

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
