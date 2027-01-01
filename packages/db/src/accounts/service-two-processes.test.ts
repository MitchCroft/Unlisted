import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { asAccountId, type AccountId, type ServiceAccountResult } from '@unlisted/core';
import { FakeServiceAuthProvider, SERVICE } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { openSqlite, type SqliteAppDatabase } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import { entry, local, serviceAccountsOn } from './test-support.js';

const ROUNDS = 60;
const { person } = new FakeServiceAuthProvider();

/** Each round, somebody comes to both processes, one of them a little later each time. */
async function withBoth(
  here: (database: SqliteAppDatabase, name: string) => Promise<unknown>,
  check: (
    database: SqliteAppDatabase,
    answers: { readonly here: unknown; readonly there: ServiceAccountResult },
    round: number,
  ) => Promise<void>,
): Promise<void> {
  await withTempFolder(async (folder) => {
    const path = join(folder, 'unlisted.db');
    const database = await openSqlite({ ...APP, path });
    const child = fork(
      fileURLToPath(new URL('./service-in-own-process.ts', import.meta.url)),
      [path],
      { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
    );
    try {
      expect(await once(child, 'message')).toEqual(['ready', undefined]);
      for (let round = 0; round < ROUNDS; round += 1) {
        const name = `person-${String(round)}`;
        const answered = once(child, 'message') as Promise<[ServiceAccountResult]>;
        child.send(name);
        const until = performance.now() + (round % 12) / 4;
        while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
        const mine = await here(database, name);
        const [there] = await answered;
        await check(database, { here: mine, there }, round);
      }
    } finally {
      child.kill();
      await database.close();
    }
  });
}

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('[oidc-matching] make one account for somebody who comes to both at once', async () => {
    await withBoth(
      (database, name) =>
        serviceAccountsOn(
          createServiceAccountRepository(database, APP.clock),
          { adminGroup: 'unlisted-admins' },
          { password: true, service: SERVICE },
        ).accountFor({
          ...person,
          ...{ subject: name, email: `${name}@example.org`, groups: ['unlisted-admins'] },
        }),
      async ({ db, schema }, { here, there }, round) => {
        expect(there.ok).toBe(true);
        expect(here).toEqual(there);
        expect(await db.$count(schema.account)).toBe(round + 1);
        expect(await db.$count(schema.auditEvent)).toBe(round + 1);
      },
    );
  });

  it('[local-accounts] make one account for an address that an admin adds while its owner comes', async () => {
    await withBoth(
      (database, name) =>
        createAccountRepository(database, APP.clock).addLocal(
          local(asAccountId(randomUUID()), { loginName: `${name}@example.org` }),
          entry(),
        ),
      async ({ db, schema }, { here, there }, round) => {
        expect([here, there]).toEqual(
          there.ok
            ? ['address-has-account', there]
            : ['added', { ok: false, reason: 'address-has-account' }],
        );
        expect(await db.$count(schema.account)).toBe(round + 1);
      },
    );
  });

  it('[account-link] give somebody one account, a new one or the one that they connect at the same moment', async () => {
    let mine: AccountId | undefined;
    await withBoth(
      async (database, name) => {
        const accountId = asAccountId(randomUUID());
        mine = accountId;
        const added = local(accountId, {
          email: `a-${name}@example.org`,
          loginName: `a-${name}@example.org`,
        });
        await createAccountRepository(database, APP.clock).addLocal(added, entry());
        return serviceAccountsOn(
          createServiceAccountRepository(database, APP.clock),
          { adminGroup: 'unlisted-admins' },
          { password: true, service: SERVICE },
        ).connect(
          {
            ...person,
            ...{ subject: name, email: `${name}@example.org`, groups: ['unlisted-admins'] },
          },
          { accountId, passwordHash: added.passwordHash },
          { withoutAdminRight: false },
        );
      },
      async ({ db, schema }, { here, there }, round) => {
        // Whoever comes second finds what the first one did.
        const isConnected = there.ok && there.accountId === mine;
        expect(there.ok).toBe(true);
        expect(here).toEqual(
          isConnected ? { ok: true } : { ok: false, reason: 'person-has-account' },
        );
        expect(await db.$count(schema.identity)).toBe(round + 1);
      },
    );
  });

  it('[first-start] add one first admin, with the one-time code or from the service', async () => {
    await withBoth(
      (database, name) =>
        createAccountRepository(database, APP.clock).addFirstAdmin(
          local(asAccountId(name), {
            role: 'admin',
            email: `${name}@example.org`,
            loginName: `${name}@example.org`,
          }),
          entry(),
          { service: SERVICE, admins: [] },
        ),
      async ({ db, schema }, { here, there }, round) => {
        expect(here).toBe(there.ok ? 'has-admin' : 'added');
        expect(await db.$count(schema.account)).toBe(round + 1);
        // So that the next round begins without an admin.
        await db.update(schema.account).set({ role: 'user' });
      },
    );
  });
});
