import { fork } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeServiceAuthProvider, SERVICE } from '@unlisted/testing';
import { describe, expect, it } from 'vitest';
import { createSessionRepository } from '../sessions/index.js';
import { openSqlite } from '../sqlite.js';
import { APP, withTempFolder } from '../test-support.js';
import { createAccountRepository, createServiceAccountRepository } from './index.js';
import {
  ann,
  entry,
  firstPassword,
  local,
  passwordChange,
  serviceAccountsOn,
} from './test-support.js';

const ROUNDS = 60;

/** The same on a real Postgres server is in `postgres-server.test.ts`. */
describe('two processes on one SQLite file', { timeout: 60_000 }, () => {
  it('[own-password] take one of two changes at once, and leave one session', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ ...APP, path });
      const accounts = createAccountRepository(database, APP.clock);
      const sessions = createSessionRepository(database, APP.clock);
      await accounts.addLocal(local(ann), entry());
      const child = fork(
        fileURLToPath(new URL('./password-in-own-process.ts', import.meta.url)),
        [path],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        for (let round = 0; round < ROUNDS; round += 1) {
          // A short one each time, so that nothing grows.
          const old = `hash-${String(round)}`;
          await accounts.setPassword(ann, old, entry());
          const answered = once(child, 'message');
          child.send(old);
          const until = performance.now() + (round % 12) / 4;
          while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
          const here = await accounts.changePassword(passwordChange(old, `${old}-here`));
          const [there] = (await answered) as [unknown];
          expect(there).toBe(!here);
          const winner = here ? 'here' : 'there';
          expect(await accounts.findLogin('ann@example.org')).toMatchObject({
            passwordHash: `${old}-${winner}`,
          });
          expect(await database.db.$count(database.schema.session)).toBe(1);
          expect(await sessions.find(`${old}-${winner}`)).toMatchObject({ accountId: ann });
        }
      } finally {
        child.kill();
        await database.close();
      }
    });
  });

  it('[own-password] give an account one first password, and leave one session', async () => {
    await withTempFolder(async (folder) => {
      const path = join(folder, 'unlisted.db');
      const database = await openSqlite({ ...APP, path });
      const repository = createServiceAccountRepository(database, APP.clock);
      const ways = { password: true, service: SERVICE } as const;
      const came = await serviceAccountsOn(repository, {}, ways).accountFor(
        new FakeServiceAuthProvider().person,
      );
      if (!came.ok) throw new Error(came.reason);
      const child = fork(
        fileURLToPath(new URL('./password-in-own-process.ts', import.meta.url)),
        [path, came.accountId],
        { execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] },
      );
      try {
        expect(await once(child, 'message')).toEqual(['ready', undefined]);
        const { db, schema } = database;
        for (let round = 0; round < ROUNDS; round += 1) {
          const name = `hash-${String(round)}`;
          const answered = once(child, 'message');
          child.send(name);
          const until = performance.now() + (round % 12) / 4;
          while (performance.now() < until) await new Promise((resolve) => setImmediate(resolve));
          const here = await repository.addFirstPassword(
            firstPassword(came.accountId, 'person-7', `${name}-here`),
          );
          const [there] = (await answered) as [unknown];
          expect([here, there].sort()).toEqual(['added', 'has-password']);
          const winner = `${name}-${here === 'added' ? 'here' : 'there'}`;
          const [login] = await db.select().from(schema.localLogin);
          expect(login).toMatchObject({ passwordHash: winner });
          expect((await db.select().from(schema.session)).map((each) => each.tokenHash)).toEqual([
            winner,
          ]);
          // So that the next round begins without one.
          await db.delete(schema.localLogin);
        }
      } finally {
        child.kill();
        await database.close();
      }
    });
  });
});
